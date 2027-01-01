import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { getSqlite } from "@/db";
import { integrationInstancesRepository, integrationCapabilitiesRepository } from "@/db/repositories";
import { hasActiveDurableChat } from "@/agent/durable-runtime/chat-transport";
import { setThreadModel } from "@/language-models/thread-model";
import { threadService } from "@/services/thread.service";
import { badRequest, forbidden, notFound } from "@/utils/route-errors";
import { routeHandler } from "@/utils/route-errors";
import { success } from "@/utils/index";
import { identity } from "../weixin/store";
import { addressSchema, listBindings, resolveBinding, type Binding } from "./bindings";
import { available, newChannelThread, options, readCurrent, readDefaults, saveDefaults, selection, type Instance } from "./presets";

const instance = addressSchema.pick({channel: true, instanceId: true});
const target = instance.extend({bindingId: z.string().min(1).optional()});
const create = addressSchema.extend({
  kind: z.literal("direct"), asOwner: z.boolean(), title: z.string().max(256),
});

function requireInstance(user: number, {channel, instanceId}: Instance) {
  if (channel === "weixin") {
    const wx = identity(user, instanceId);
    if (wx && !wx.expired) return;
  } else if (channel === "feishu") {
    if (integrationInstancesRepository.list("lark").some(i =>
      integrationCapabilitiesRepository.listByInstance(i.id).some(c =>
        c.type === "lark.bot" && String(c.config.appId ?? "").trim() === instanceId))) return;
  } else if (channel === "qq") {
    if (integrationInstancesRepository.list("qq").some(i =>
      integrationCapabilitiesRepository.listByInstance(i.id).some(c =>
        c.type === "qq.bot" && String(c.config.appId ?? "").trim() === instanceId))) return;
  } else if (integrationInstancesRepository.list("wecom").some(i =>
    integrationCapabilitiesRepository.listByInstance(i.id).some(c =>
      c.type === "wecom.smart_robot" && String(c.config.botId ?? "").trim() === instanceId))) return;
  throw notFound("Channel instance unavailable");
}

function ownerThread(user: number, scope: z.infer<typeof target>) {
  if (!scope.bindingId) return;
  const b = listBindings(user).find(b => b.id === scope.bindingId);
  if (!b || b.channel !== scope.channel || b.instanceId !== scope.instanceId ||
      b.audience !== "owner" || resolveBinding(user, b)?.id !== b.id) throw forbidden("Owner binding required");
  return b.threadId;
}

// Derive the instance from the live owner binding even for default changes.
export function ownerChannelSettings(user: number, receipt: Binding, mode: "current" | "defaults", value?: unknown) {
  const live = resolveBinding(user, receipt);
  if (!live || live.audience !== "owner" || live.id !== receipt.id || live.threadId !== receipt.threadId)
    throw forbidden("Owner binding required");
  const scope = { channel: live.channel, instanceId: live.instanceId,
    bindingId: mode === "current" ? live.id : undefined };
  if (value !== undefined) {
    const parsed = selection.safeParse(value);
    if (!parsed.success) throw badRequest("Invalid channel settings");
    changeSettings(user, scope, parsed.data);
  }
  return channelSettings(user, scope);
}

function channelSettings(user: number, scope: z.infer<typeof target>) {
  requireInstance(user, scope);
  const id = ownerThread(user, scope);
  const value = id ? readCurrent(id, threadService.getThreadSummaryById(id, user)!.workspaceId) : readDefaults(user, scope);
  return { ...options(user), value, available: available(user, value), busy: !!id && hasActiveDurableChat(id, user) };
}

function changeSettings(user: number, scope: z.infer<typeof target>, value: z.infer<typeof selection>) {
  return getSqlite().transaction(() => {
    requireInstance(user, scope);
    if (!available(user, value)) throw badRequest("Channel selection unavailable");
    const id = ownerThread(user, scope);
    if (!id) saveDefaults(user, scope, value);
    else {
      if (hasActiveDurableChat(id, user)) throw badRequest("Thread busy");
      threadService.updateThread(id, user, {workspaceId: value.workspaceId, modelName: value.model?.modelId ?? ""});
      setThreadModel(id, value.model);
    }
    return value;
  }).immediate();
}

export function installPresets(app: FastifyInstance, localOwner: (req: FastifyRequest) => number) {
  const path = "/integrations/pi-channel/settings";
  app.get(path, routeHandler("Read channel settings", async req => {
    const user = localOwner(req);
    const input = target.safeParse(req.query);
    if (!input.success) throw badRequest("Invalid settings target");
    return success(channelSettings(user, input.data));
  }));
  app.put(path, routeHandler("Change channel settings", async req => {
    const user = localOwner(req);
    const input = target.extend({value: selection}).safeParse(req.body);
    if (!input.success) throw badRequest("Invalid channel settings");
    return success(changeSettings(user, input.data, input.data.value));
  }));
  app.post("/integrations/pi-channel/threads", routeHandler("Create channel conversation", async req => {
    const user = localOwner(req);
    const input = create.safeParse(req.body);
    if (!input.success) throw badRequest("Invalid direct chat");
    const {title, ...address} = input.data;
    requireInstance(user, address);
    return success(getSqlite().transaction(() => {
      const thread = newChannelThread(user, address, address.channel === "weixin" || address.asOwner, title);
      return app.piChannels.bind(user, {...address, threadId: thread.id});
    }).immediate());
  }));
}
