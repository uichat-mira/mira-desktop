import type { ChannelScope } from "@ui-chat-mira/pi-channel";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { badRequest, forbidden, notFound, routeHandler } from "@/utils/route-errors.js";
import { success } from "@/utils/index.js";
import { localOwner } from "../pi-channel/routes.js";
import { ownerNavigation } from "../pi-channel/bindings.js";
import { inboundEvent } from "../pi-channel/inbox.js";
import { scans } from "./login.js";
import { restoreDeliveries } from "../pi-channel/delivery";
import * as store from "./store.js";

const qrInput = z.object({ replaceBotId: z.string().min(1).optional() }).strict();
const pollInput = z.object({ sessionId: z.string().uuid(), verifyCode: z.string().optional() }).strict();
const scope = (owner: number, bot: string) => ({
  accountId: String(owner), channel: "weixin" as const, instanceId: bot,
});

export function installWeixin(app: FastifyInstance, request: typeof fetch = globalThis.fetch) {
  store.initializeWeixin();
  const accounts = app.piChannels;
  const qr = scans(request);
  type Session = { id: store.Identity; ready: boolean; error: string | null };
  const running = new Map<number, Map<string, Session>>();
  function active(key: ChannelScope) {
    const session = running.get(Number(key.accountId))?.get(key.instanceId);
    if (!session) throw Error("Weixin is stopped");
    return session;
  }
  function selected(owner: number, bot: string) {
    const id = store.identity(owner, bot);
    if (!id) throw notFound("Weixin instance not found");
    return id;
  }
  function status(owner: number, id: store.Identity) {
    const current = running.get(owner)?.get(id.bot);
    const host = accounts.get(owner);
    const key = scope(owner, id.bot);
    const state = host?.status(key) ?? "stopped";
    return {
      status: id.expired ? "expired" : state === "failed" ? "error" :
        state === "connected" && !current?.ready ? "connecting" : state,
      botId: id.bot, peerId: id.peer, threadId: store.binding(owner, id)?.threadId ?? null,
      lastError: id.expired ? "login_expired" : current?.error ?? host?.failure(key) ?? null,
    };
  }
  async function stop(owner: number, bot: string) {
    const sessions = running.get(owner);
    const current = sessions?.get(bot);
    if (!sessions || !current) return;
    await accounts.get(owner)?.stop(scope(owner, bot));
    if (sessions.get(bot) === current) sessions.delete(bot);
  }
  async function unlink(owner: number, bot: string) {
    qr.cancelFor(owner, bot);
    store.unlink(owner, bot);
    await stop(owner, bot);
  }
  async function start(owner: number, bot: string) {
    const key = scope(owner, bot);
    const host = accounts.forUser(owner);
    if (host.status(key) === "failed") await stop(owner, bot);
    const id = selected(owner, bot);
    if (id.expired) throw badRequest("Scan to sign in to Weixin");
    if (!ownerNavigation(owner,store.address(id))) throw badRequest("Bind a thread before starting Weixin");
    const sessions = running.get(owner) ?? new Map<string, Session>();
    running.set(owner, sessions);
    if (!sessions.has(bot)) sessions.set(bot, { id, ready: false, error: null });
    await host.start({ ...key, enabled: true, credentialRef: id.generation, botId: bot });
  }

  accounts.register("weixin", {
    validateBinding(owner, target) {
      const id = store.identity(owner, target.instanceId);
      if (!id || id.expired || target.kind !== "direct" ||
          target.topicId || id.peer !== target.senderId || id.peer !== target.chatId) {
        throw forbidden("Select the confirmed Weixin peer");
      }
    },
    unlink,
    logout(owner) { qr.cancelFor(owner); running.delete(owner); },
    close() { qr.close(); },
    canSend(key) {
      const owner = Number(key.accountId);
      const session = running.get(owner)?.get(key.instanceId);
      return !!session?.ready && store.hasContext(owner,session.id);
    },
    replyFailed(key) {
      const current = running.get(Number(key.accountId))?.get(key.instanceId);
      if (current) current.error = "reply_failed";
    },
    async loadAdapter() {
      const { weixinAdapter } = await import("./channel-adapter.js");
      return weixinAdapter(ctx => {
        const owner = Number(ctx.instance.accountId);
        const current = active(ctx.instance);
        current.ready = false;
        const { id } = current;
        const event = (eventId: string) => inboundEvent(owner, ctx.instance, eventId);
        return {
          request, peer: id.peer, origin: id.origin,
          binding: () => store.binding(owner, id)?.id,
          navigation: () => ownerNavigation(owner,store.address(id))?.id,
          recorded: eventId => !!event(eventId).read(),
          ignore: eventId => { event(eventId).record(undefined, "ignored"); },
          expire: () => store.expire(owner, id),
          ready() { current.ready = true; current.error = null; restoreDeliveries(ctx.instance); },
          report(code) { current.error = code; },
        };
      });
    },
    async getCredential(key, ref) {
      const owner = Number(key.accountId);
      const { id } = active(key);
      if (ref !== id.generation) throw Error("Weixin login changed");
      const token = store.read(owner, id, "credential");
      if (!token) throw Error("Weixin login expired");
      return token;
    },
    async readState(key, name) {
      const owner = Number(key.accountId);
      return store.read(owner, active(key).id, name);
    },
    async writeState(key, name, value) {
      const owner = Number(key.accountId);
      const id = active(key).id;
      const firstContext = name === "context" && value && !store.hasContext(owner,id);
      store.write(owner, id, name, value);
      if (firstContext) restoreDeliveries(key);
    },
  });

  const base = "/integrations/weixin";
  app.post(base + "/qr", routeHandler("Weixin QR failed", async req => {
    const owner = localOwner(req);
    const args = qrInput.safeParse(req.body ?? {});
    if (!args.success) throw badRequest("Invalid Weixin QR target");
    const bot = args.data.replaceBotId;
    return success(await qr.create(owner, bot ? selected(owner, bot) : undefined));
  }));
  type Scan = { Params: { sessionId: string } };
  app.delete<Scan>(base + "/qr/:sessionId", routeHandler<Scan>("Weixin QR cancellation failed", async req => {
    return success({ cancelled: qr.revoke(localOwner(req), req.params.sessionId) });
  }));
  app.post(base + "/qr/poll", routeHandler("Weixin scan failed", async req => {
    const owner = localOwner(req);
    const args = pollInput.safeParse(req.body);
    if (!args.success) throw badRequest("Invalid Weixin scan");
    return success(await qr.poll(owner, args.data.sessionId, args.data.verifyCode,
      async (bot, peer, origin, token, replace) => {
        // Never stop a healthy listener for a rejected login. After the commit,
        // abort the selected old listener before yielding to another request.
        store.saveLogin(owner, bot, peer, origin, token, replace);
        if (replace) await stop(owner, replace.bot);
      }));
  }));

  const instances = base + "/instances";
  const path = instances + "/:botId";
  type Instance = { Params: { botId: string } };
  app.get(instances, routeHandler("List Weixin instances failed", async req => {
    const owner = localOwner(req);
    return success(store.identities(owner).map(id => status(owner, id)));
  }));
  app.get<Instance>(path, routeHandler<Instance>("Weixin status failed", async req => {
    const owner = localOwner(req);
    return success(status(owner, selected(owner, req.params.botId)));
  }));
  app.post<Instance>(path + "/start", routeHandler<Instance>("Weixin start failed", async req => {
    const owner = localOwner(req);
    await start(owner, req.params.botId);
    return success(status(owner, selected(owner, req.params.botId)));
  }));
  app.post<Instance>(path + "/stop", routeHandler<Instance>("Weixin stop failed", async req => {
    const owner = localOwner(req);
    await stop(owner, req.params.botId);
    return success(status(owner, selected(owner, req.params.botId)));
  }));
  app.delete<Instance>(path, routeHandler<Instance>("Weixin unlink failed", async req => {
    const owner = localOwner(req);
    const id = selected(owner, req.params.botId);
    await unlink(owner, id.bot);
    return success({ status: "unbound" });
  }));
}
