import { installOffice } from "../wecom-office/routes";
import type { localOfficeCli } from "../wecom-office/cli";
import { installFeishuOffice } from "../feishu-office/routes";
import type { localOfficeCli as localFeishuOfficeCli, startDeviceLogin as startFeishuDeviceLogin } from "../feishu-office/cli";
import { installDeliveryTools } from "./delivery-tools";
import { connectDelivery, deliverReturn, queueReturn } from "./delivery";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { z } from "zod";
import { installPresets } from "./preset-routes";
import type { ChannelHost, ChannelScope, TypingIndicatorRequest } from "@ui-chat-mira/pi-channel";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { createPiChannelHost, type ChannelResult } from "./host.js";
import { channelReplyText, originalReply } from "./reply.js";
import { success } from "@/utils/index.js";
import { badRequest, forbidden, unauthorized, routeHandler } from "@/utils/route-errors.js";
import { bindingSchema, bindThread, initializeChannelTables, listBindings, setRemoteApproval, unbindThread } from "./bindings.js";

export function localOwner(request: FastifyRequest) {
  if (!request.authUser) throw unauthorized("Sign in on the desktop");
  if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Channel settings require the desktop");
  return request.authUser.id;
}

// Short, honest line for a visible loading placeholder that is being closed
// without a replacement reply. Never claims success or keeps "typing" alive.
function typingClosingText(result: ChannelResult) {
  switch (result.runStatus) {
    case "cancelled": return "任务已停止。";
    case "failed":
    case "blocked": return "任务未完成，请回桌面查看。";
    case "waiting_approval": return "这一步需要你回桌面确认。";
    case "waiting_user": return "正在等你补充信息。";
    default: return "本轮已结束。";
  }
}

type AccountHost = ReturnType<typeof createPiChannelHost>;
type Driver = Omit<ChannelHost, "onMessage"> & {
  logout?(userId: number): void;
  close?(): void;
  validateBinding?(userId: number, target: ReturnType<typeof bindingSchema.parse>): void;
  unlink?(userId: number, instanceId: string): Promise<void>;
  canSend?(scope: ChannelScope): boolean;
  replyFailed?(scope: ChannelScope): void;
};

function channelAccounts(invalidateOffice:(robot:string)=>void, invalidateFeishuOffice:(grant:string)=>Promise<void>) {
  const accounts = new Map<number, AccountHost>();
  const drivers = new Map<ChannelScope["channel"], Driver>();
  let closed = false;
  function driver(channel: ChannelScope["channel"]) {
    const result = drivers.get(channel);
    if (!result) throw badRequest("Channel is not installed");
    return result;
  }
  async function logout(userId: number) {
    for (const entry of drivers.values()) entry.logout?.(userId);
    const host = accounts.get(userId);
    if (!host) return;
    await host.close();
    if (accounts.get(userId) === host) accounts.delete(userId);
  }
  function attach(...args: Parameters<typeof createPiChannelHost>) {
    const [userId] = args;
    if (closed || accounts.has(userId)) throw new Error("Channel host closed or already attached");
    const host = createPiChannelHost(...args);
    accounts.set(userId, host);
    return host;
  }
  function forUser(userId: number): AccountHost {
    const current = accounts.get(userId);
    if (current) return current;
    const host: AccountHost = attach(userId, {
      queueReturn,
      onConnected(scope,signal) {
        connectDelivery(scope,{
          signal, send:message => host.send(scope,message),
          ready:() => !signal.aborted && host.status(scope)==="connected" &&
            (driver(scope.channel).canSend?.(scope) ?? true),
        });
      },
      loadAdapter: channel => driver(channel).loadAdapter(channel),
      getCredential: (scope, ref, signal) => driver(scope.channel).getCredential(scope, ref, signal),
      readState: (scope, key, signal) => driver(scope.channel).readState(scope, key, signal),
      writeState: (scope, key, value, signal) => driver(scope.channel).writeState(scope, key, value, signal),
    }, async (scope, message, result, guard) => {
      // Only admitted runs show typing. Adapter send() consumes (replaces or
      // clears) the indicator right before sending its own reply; the finally
      // stop covers failures, cancellations, approval prompts and early exits.
      const trackedRunId = result.runId && !result.replayed &&
        (result.outcome === "submitted" || (result.outcome === "recovered" && !message.action))
        ? result.runId : undefined;
      const typingRequest: TypingIndicatorRequest | undefined = trackedRunId ? {
        runId: trackedRunId, target: message.target,
        ...(message.eventId ? { replyTo: message.eventId } : {}),
      } : undefined;
      // A visible placeholder must never survive as "typing" when this turn
      // ends without a replacement reply (failure, cancel, approval, revoked).
      let delivered = false;
      const reply = async () => {
        try {
          if (typingRequest && guard.current()) void host.typing(scope, typingRequest, true);
          const response = message.action && result.outcome === "recovered" && !result.replayed
            ? "已接回原任务，发送 /进度 查看状态。"
            : await channelReplyText(userId, result, guard);
          if (!response || !guard.current()) return;
          if (result.runId && (result.outcome === "submitted" || (result.outcome === "recovered" && !message.action)) &&
              agentRunRepository.get(result.runId)?.status === "completed" &&
              await deliverReturn(result.runId,result.outcome === "submitted" ? message.eventId : undefined)) {
            delivered = true;
            return;
          }
          const {text,menu} = typeof response === "string" ? {text:response,menu:result.interaction?.menu} : response;
          await host.send(scope, {...originalReply(message, text),menu});
          delivered = true;
        } finally {
          if (typingRequest) {
            await host.typing(scope, typingRequest, false,
              delivered ? undefined : { closingText: typingClosingText(result) }).catch(() => undefined);
          }
        }
      };
      // A long poll must remain available for /stop while the admitted run is active.
      // WeCom keeps its original SDK reply frame only for the lifetime of receive().
      if (scope.channel === "weixin" && (result.outcome === "submitted" || result.outcome === "recovered")) {
        void reply().catch(() => {
          if (!guard.signal.aborted) driver(scope.channel).replyFailed?.(scope);
        });
      } else await reply();
    });
    return host;
  }
  return {
    get(userId: number) { return accounts.get(userId); },
    register(channel: ChannelScope["channel"], entry: Driver) {
      if (closed || drivers.has(channel)) throw Error("Channel host closed or already registered");
      drivers.set(channel, entry);
    },
    bind(userId: number, input: unknown) {
      const parsed = bindingSchema.safeParse(input);
      if (!parsed.success) throw badRequest("Invalid channel binding");
      if (parsed.data.channel === "weixin") {
        const validate = driver("weixin").validateBinding;
        if (!validate) throw forbidden("Weixin identity unavailable");
        validate(userId, parsed.data);
      }
      const binding = bindThread(userId, parsed.data);
      accounts.get(userId)?.forgetPeer(binding);
      return binding;
    },
    async unbind(userId: number, id: string) {
      const target = listBindings(userId).find(binding => binding.id === id);
      if (target?.channel === "weixin") {
        const unlink = driver("weixin").unlink;
        if (!unlink) throw forbidden("Weixin identity unavailable");
        return unlink(userId, target.instanceId);
      }
      unbindThread(userId, id);
    },
    attach, forUser, logout, invalidateOffice, invalidateFeishuOffice,
    async close() {
      closed = true;
      for (const entry of drivers.values()) entry.close?.();
      await Promise.all([...accounts.keys()].map(logout));
    },
  };
}

declare module "fastify" {
  interface FastifyInstance {
    piChannels: ReturnType<typeof channelAccounts>;
  }
}

export function installPiChannels(
  app: FastifyInstance,
  cli?: typeof localOfficeCli,
  feishuCli?: typeof localFeishuOfficeCli,
  feishuLogin?: typeof startFeishuDeviceLogin,
  feishuCleanup?: (grant: string) => Promise<void>,
) {
  initializeChannelTables();
  installDeliveryTools();
  const invalidateOffice = installOffice(app, localOwner, cli);
  const feishuOffice = installFeishuOffice(app, localOwner, feishuCli, feishuLogin, feishuCleanup);
  installPresets(app, localOwner);
  app.decorate("piChannels", channelAccounts(invalidateOffice, feishuOffice.invalidate));
  app.addHook("onClose", async () => app.piChannels.close());
  app.get("/integrations/pi-channel/pending", routeHandler("List pending direct messages failed", async request =>
    success(app.piChannels.get(localOwner(request))?.pendingPeers() ?? [])));
  const path = "/integrations/pi-channel/bindings";
  app.get(path, routeHandler("List channel bindings failed", async request =>
    success(listBindings(localOwner(request)))));
  app.put(path, routeHandler("Bind channel failed", async request =>
    success(app.piChannels.bind(localOwner(request), request.body))));
  type BindingParams = { Params: { id: string } };
  app.put<BindingParams>(path + "/:id/remote-approval", routeHandler<BindingParams>("Update remote approval failed", async request => {
    const user = localOwner(request);
    const payload = z.object({enabled: z.boolean()}).strict().safeParse(request.body);
    if (!payload.success) throw badRequest("Expected a remote approval switch");
    return success(setRemoteApproval(user, request.params.id, payload.data.enabled));
  }));
  app.delete<BindingParams>(path + "/:id", routeHandler<BindingParams>("Unbind channel failed", async request => {
    await app.piChannels.unbind(localOwner(request), request.params.id);
    return success({ deleted: true });
  }));
}
