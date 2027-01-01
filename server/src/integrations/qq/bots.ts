import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ChannelScope } from "@ui-chat-mira/pi-channel";
import { integrationCapabilitiesRepository as capabilities } from "@/db/repositories/integration-capabilities.repository.js";
import { integrationInstancesRepository as instances } from "@/db/repositories/integration-instances.repository.js";
import { badRequest, forbidden, notFound } from "@/utils/route-errors.js";
import {
  createQqInstanceState, qqAdapter, type LoadQqSdk, type QqInstanceState,
} from "./channel-adapter.js";

type Account = NonNullable<ReturnType<FastifyInstance["piChannels"]["get"]>>;
type BotEntry = {
  owner: number;
  scope: ChannelScope;
  host: Account;
  error: string | null;
  kv: Map<string, string>;
  state: QqInstanceState;
};

const value = (raw: unknown) => typeof raw === "string" ? raw.trim() : "";

export function qqBotSettings(id: string) {
  const capability = capabilities.getById(id);
  if (capability?.provider !== "qq" || capability.type !== "qq.bot") {
    throw notFound("QQ bot not found");
  }
  const instance = instances.getById(capability.instanceId);
  const { config } = capability;
  return {
    appId: value(config.appId),
    appSecret: value(config.appSecret),
    enabled: capability.enabled && instance?.provider === "qq" && !!instance.enabled,
  };
}

export function qqBotOwner(request: FastifyRequest) {
  if (!request.authUser || request.remoteDevice || request.cloudRemoteCaller) {
    throw forbidden("QQ bot controls require the local account");
  }
  return request.authUser.id;
}

function validAppId(value: string) {
  return !!value && value.length <= 64 && !/\s/.test(value);
}

function validAppSecret(value: string) {
  return !!value && value.length <= 512 && !/\s/.test(value);
}

function createBots(app: FastifyInstance, loadSdk?: LoadQqSdk) {
  const entries = new Map<string, BotEntry>();
  const accounts = app.piChannels;

  function live(entry: BotEntry) {
    return accounts.get(entry.owner) === entry.host && entry.host.status(entry.scope) !== "stopped";
  }

  function forScope(scope: ChannelScope) {
    if (scope.channel !== "qq") throw new Error("QQ instance is no longer active");
    const entry = [...entries.values()].find(item => item.scope.accountId === scope.accountId &&
      item.scope.channel === scope.channel && item.scope.instanceId === scope.instanceId && live(item));
    if (!entry) throw new Error("QQ instance is no longer active");
    return entry;
  }

  function status(owner: number, id: string) {
    const config = qqBotSettings(id);
    const item = entries.get(id);
    const entry = item?.owner === owner ? item : undefined;
    const isLive = !!entry && live(entry);
    const state = isLive ? entry!.host.status(entry!.scope) :
      entry || !config.enabled ? "stopped" : "idle";
    const failure = isLive ? entry!.host.failure(entry!.scope) : undefined;
    return {
      enabled: config.enabled && !!config.appId && !!config.appSecret,
      status: state === "failed" ? "error" : state === "stopping" ? "stopped" : state,
      botId: config.appId,
      hasSecret: !!config.appSecret,
      lastError: failure ?? entry?.error ?? entry?.state.lastError ?? null,
      lastConnectedAt: entry?.state.lastConnectedAt ?? null,
    };
  }

  async function start(owner: number, id: string) {
    if (!id) throw badRequest("QQ bot is not configured");
    const config = qqBotSettings(id);
    if (!config.enabled) throw badRequest("QQ instance or bot is disabled");
    if (!validAppId(config.appId)) throw badRequest("QQ App ID is required and must not contain whitespace");
    if (!validAppSecret(config.appSecret)) throw badRequest("QQ App Secret is required and must not contain whitespace");

    for (const [key, other] of entries) {
      if (other.scope.instanceId !== config.appId) continue;
      if (!live(other)) {
        entries.delete(key);
      } else if (key !== id || other.owner !== owner) {
        throw forbidden("QQ App ID is already active in another account or capability");
      }
    }

    let entry = entries.get(id);
    if (entry && entry.host.status(entry.scope) === "failed") await entry.host.stop(entry.scope);
    if (!entry || !live(entry)) {
      entry = {
        owner,
        host: accounts.forUser(owner),
        error: null,
        kv: new Map(),
        state: createQqInstanceState(),
        scope: { channel: "qq", instanceId: config.appId, accountId: String(owner) },
      };
      entries.set(id, entry);
    }
    try {
      await entry.host.start({ ...entry.scope, enabled: true, botId: config.appId, credentialRef: id });
    } catch (error) {
      entry.error = "connect_failed";
      throw error;
    }
    return status(owner, id);
  }

  async function stop(owner: number, id: string) {
    const entry = id ? entries.get(id) : undefined;
    if (entry) {
      if (owner !== entry.owner && live(entry)) throw forbidden("QQ bot belongs to another account");
      if (accounts.get(entry.owner) === entry.host && entry.host.status(entry.scope) !== "stopped") {
        await entry.host.stop(entry.scope);
      }
      entry.error = null;
      // Stopping revokes reply anchors for this instance. A later start gets a
      // fresh state object so old authorizations/targets cannot be reused.
      entry.state = createQqInstanceState();
    }
    return status(owner, id);
  }

  async function invalidate(_owner: number, id: string) {
    const entry = entries.get(id);
    entries.delete(id);
    if (entry) {
      if (accounts.get(entry.owner) === entry.host && entry.host.status(entry.scope) !== "stopped") {
        await entry.host.stop(entry.scope);
      }
      entry.error = null;
    }
  }

  accounts.register("qq", {
    async loadAdapter(channel) {
      if (channel !== "qq") throw new Error("Unsupported channel");
      return qqAdapter({
        resolveState: (ctx) => forScope(ctx.instance).state,
        loadSdk,
      });
    },
    async getCredential(scope, ref) {
      const config = qqBotSettings(ref);
      if (scope.channel !== "qq" || !config.enabled || config.appId !== scope.instanceId || !config.appSecret) {
        throw new Error("QQ configuration changed");
      }
      forScope(scope);
      return config.appSecret;
    },
    async readState(scope, key) {
      return forScope(scope).kv.get(key);
    },
    async writeState(scope, key, data) {
      const entry = forScope(scope);
      if (data === null) entry.kv.delete(key);
      else entry.kv.set(key, data);
    },
    logout(userId) {
      for (const [key, entry] of entries) if (entry.owner === userId) entries.delete(key);
    },
    close() {
      entries.clear();
    },
  });

  return { start, stop, status, invalidate };
}

declare module "fastify" {
  interface FastifyInstance {
    qqBots: ReturnType<typeof createBots>;
  }
}

export function installQqBots(app: FastifyInstance, loadSdk?: LoadQqSdk) {
  app.decorate("qqBots", createBots(app, loadSdk));
}
