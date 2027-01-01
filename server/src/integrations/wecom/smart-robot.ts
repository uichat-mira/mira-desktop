import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ChannelScope } from "@ui-chat-mira/pi-channel";
import { integrationCapabilitiesRepository as capabilities } from "@/db/repositories/integration-capabilities.repository.js";
import { integrationInstancesRepository as instances } from "@/db/repositories/integration-instances.repository.js";
import { badRequest, forbidden, notFound } from "@/utils/route-errors.js";
import { loadClient, wecomAdapter, type CreateClient } from "./channel-adapter.js";

type Account = NonNullable<ReturnType<FastifyInstance["piChannels"]["get"]>>;
type Robot = {
  owner: number;
  scope: ChannelScope;
  host: Account;
  error: string | null;
  state: Map<string, string>;
};

const value = (raw: unknown) => typeof raw === "string" ? raw.trim() : "";

export function defaultRobotId() {
  const instance = instances.getDefault("wecom");
  return instance && capabilities.listByInstance(instance.id).find(c => c.type === "wecom.smart_robot")?.id;
}

export function wecomRobotSettings(id: string) {
  const capability = capabilities.getById(id);
  if (capability?.provider !== "wecom" || capability.type !== "wecom.smart_robot") {
    throw notFound("WeCom smart robot not found");
  }
  const { config } = capability;
  return {
    botId: value(config.botId), secret: value(config.secret),
    mentionName: value(config.mentionName).replace(/^@/u, ""),
    replyMode: config.replyMode === "send" ? "send" as const : "stream" as const,
    enabled: capability.enabled && !!instances.getById(capability.instanceId)?.enabled,
  };
}

export function robotOwner(request: FastifyRequest) {
  if (!request.authUser || request.remoteDevice || request.cloudRemoteCaller) {
    throw forbidden("WeCom robot controls require the local account");
  }
  return request.authUser.id;
}

function createRobots(app: FastifyInstance, client: CreateClient) {
  const entries = new Map<string, Robot>();
  const accounts = app.piChannels;
  function live(entry: Robot) {
    return accounts.get(entry.owner) === entry.host && entry.host.status(entry.scope) !== "stopped";
  }
  function forScope(scope: ChannelScope) {
    const entry = [...entries.values()].find(item => item.scope.accountId === scope.accountId &&
      item.scope.instanceId === scope.instanceId && live(item));
    if (!entry) throw new Error("WeCom instance is no longer active");
    return entry;
  }

  accounts.register("wecom", {
    async loadAdapter(channel) {
      if (channel !== "wecom") throw new Error("Unsupported channel");
      return wecomAdapter(ctx => {
        const entry = forScope(ctx.instance);
        const config = wecomRobotSettings(ctx.instance.credentialRef);
        return {
          client, mentionName: config.mentionName, replyMode: config.replyMode,
          authenticated() {
            entry.error = null;
            entry.state.set("lastConnectedAt", new Date().toISOString());
          },
          report(code) { entry.error = code; },
        };
      });
    },
    async getCredential(scope, ref) {
      const config = wecomRobotSettings(ref);
      if (!config.enabled || config.botId !== scope.instanceId || !config.secret) {
        throw new Error("WeCom configuration changed");
      }
      return config.secret;
    },
    async readState(scope, key) { return forScope(scope).state.get(key); },
    async writeState(scope, key, data) {
      const state = forScope(scope).state;
      if (data === null) state.delete(key);
      else state.set(key, data);
    },
  });

  function status(owner: number, id = defaultRobotId()) {
    if (!id) return {
      enabled: false, status: "idle", botId: "", hasSecret: false, lastError: null, lastConnectedAt: null,
    };
    const config = wecomRobotSettings(id);
    const item = entries.get(id);
    const entry = item?.owner === owner ? item : undefined;
    const state = entry && live(entry) ? entry.host.status(entry.scope) : entry || !config.enabled ? "stopped" : "idle";
    const failure = entry && live(entry) ? entry.host.failure(entry.scope) : undefined;
    return {
      enabled: config.enabled && !!config.botId && !!config.secret,
      status: state === "failed" ? "error" : state === "stopping" ? "stopped" : state,
      botId: config.botId, hasSecret: !!config.secret,
      lastError: failure ?? entry?.error ?? null,
      lastConnectedAt: entry?.state.get("lastConnectedAt") ?? null,
    };
  }

  async function start(owner: number, id = defaultRobotId()) {
    if (!id) throw badRequest("WeCom smart robot is not configured");
    const config = wecomRobotSettings(id);
    if (!config.enabled) throw badRequest("WeCom instance or smart robot is disabled");
    if (!config.botId || !config.secret) throw badRequest("WeCom Bot ID and Secret are required");
    for (const [key, other] of entries) {
      if (key !== id && other.scope.instanceId !== config.botId) continue;
      if (!live(other)) {
        entries.delete(key);
      } else if (key !== id || other.owner !== owner) {
        throw forbidden("Robot already active in another account or capability");
      }
    }
    let entry = entries.get(id);
    if (entry && entry.host.status(entry.scope) === "failed") await entry.host.stop(entry.scope);
    if (!entry || !live(entry)) {
      entry = {
        owner, host: accounts.forUser(owner), error: null, state: new Map(),
        scope: { channel: "wecom", instanceId: config.botId, accountId: String(owner) },
      };
      entries.set(id, entry);
    }
    await entry.host.start({ ...entry.scope, enabled: true, botId: config.botId, credentialRef: id });
    return status(owner, id);
  }

  async function stop(owner: number, id = defaultRobotId()) {
    const entry = id && entries.get(id);
    if (entry && live(entry)) {
      if (owner !== entry.owner) throw forbidden("Robot belongs to another account");
      await entry.host.stop(entry.scope);
      entry.error = null;
    }
    return status(owner, id);
  }

  async function invalidate(owner: number, id: string) {
    if (entries.has(id)) {
      await stop(owner, id);
      entries.delete(id);
    }
    // The Office client can be active even when messaging was never started.
    app.piChannels.invalidateOffice(id);
  }

  return { start, stop, status, invalidate };
}

declare module "fastify" {
  interface FastifyInstance {
    wecomRobots: ReturnType<typeof createRobots>;
  }
}

export function installWecomRobots(app: FastifyInstance, client: CreateClient = loadClient) {
  app.decorate("wecomRobots", createRobots(app, client));
}
