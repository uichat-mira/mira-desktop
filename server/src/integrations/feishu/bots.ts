import { createHash, randomUUID } from "node:crypto";
import { registerBotOffice } from "../feishu-office/bot-service.js";
import { botProfileId, revokeOfficeProfile } from "../feishu-office/cli.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ChannelScope } from "@ui-chat-mira/pi-channel";
import { integrationCapabilitiesRepository as capabilities } from "@/db/repositories/integration-capabilities.repository.js";
import { integrationInstancesRepository as instances } from "@/db/repositories/integration-instances.repository.js";
import { badRequest, forbidden, notFound } from "@/utils/route-errors.js";
import { feishuAdapter } from "./channel-adapter.js";
import { installFeishuHistoryTools } from "./history.js";
import { APP_ID_PATTERN, loadLarkSdk, type LoadLarkSdk } from "./sdk.js";

type Account = NonNullable<ReturnType<FastifyInstance["piChannels"]["get"]>>;
type BotEntry = {
  owner: number;
  scope: ChannelScope;
  host: Account;
  connection?: { signal: AbortSignal; fingerprint: string };
  /** Rotates on real credential change or re-activation, never on reconnect. */
  generation: string;
  error: string | null;
  state: Map<string, string>;
};

const value = (raw: unknown) => typeof raw === "string" ? raw.trim() : "";

export function feishuBotSettings(id: string) {
  const capability = capabilities.getById(id);
  if (capability?.provider !== "lark" || capability.type !== "lark.bot") {
    throw notFound("Feishu bot not found");
  }
  const instance = instances.getById(capability.instanceId);
  const { config } = capability;
  return {
    appId: value(config.appId),
    appSecret: value(config.appSecret),
    domain: config.domain === "lark" ? "lark" as const : "feishu" as const,
    enabled: capability.enabled && instance?.provider === "lark" && !!instance.enabled,
  };
}

export function feishuBotOwner(request: FastifyRequest) {
  if (!request.authUser || request.remoteDevice || request.cloudRemoteCaller) {
    throw forbidden("Feishu bot controls require the local account");
  }
  return request.authUser.id;
}

function createBots(app: FastifyInstance, loadSdk: LoadLarkSdk) {
  const entries = new Map<string, BotEntry>();
  const accounts = app.piChannels;

  function live(entry: BotEntry) {
    return accounts.get(entry.owner) === entry.host && entry.host.status(entry.scope) !== "stopped";
  }

  function forScope(scope: ChannelScope) {
    if (scope.channel !== "feishu") throw new Error("Feishu instance is no longer active");
    const entry = [...entries.values()].find(item => item.scope.accountId === scope.accountId &&
      item.scope.channel === scope.channel && item.scope.instanceId === scope.instanceId && live(item));
    if (!entry) throw new Error("Feishu instance is no longer active");
    return entry;
  }

  const fingerprint = (config: ReturnType<typeof feishuBotSettings>) =>
    createHash("sha256").update(JSON.stringify([config.appId, config.domain, config.appSecret])).digest("hex");
  const office = registerBotOffice((owner, appId) => {
    for (const [id, entry] of entries) {
      if (entry.owner !== owner || entry.scope.instanceId !== appId || !entry.connection ||
          !live(entry) || entry.host.status(entry.scope) !== "connected") continue;
      const config = feishuBotSettings(id);
      if (config.enabled && fingerprint(config) === entry.connection.fingerprint)
        return { id, signal: entry.connection.signal,
          binding: createHash("sha256").update(JSON.stringify([id, entry.generation, entry.connection.fingerprint])).digest("hex") };
    }
  });

  accounts.register("feishu", {
    async loadAdapter(channel) {
      if (channel !== "feishu") throw new Error("Unsupported channel");
      return feishuAdapter(ctx => {
        const entry = forScope(ctx.instance);
        const config = feishuBotSettings(ctx.instance.credentialRef);
        return {
          domain: config.domain,
          loadSdk,
          authenticated() {
            entry.error = null;
            entry.state.set("lastConnectedAt", new Date().toISOString());
          },
          report(code) { entry.error = code; },
        };
      });
    },
    async getCredential(scope, ref, signal) {
      const config = feishuBotSettings(ref);
      if (scope.channel !== "feishu" || !config.enabled || config.appId !== scope.instanceId || !config.appSecret) {
        throw new Error("Feishu configuration changed");
      }
      const entry = forScope(scope);
      const next = fingerprint(config);
      // A reconnect with the same credentials is not an identity change: the
      // generation stays, so the per-conversation binding is unchanged. Only a
      // real credential change rotates it.
      if (entry.connection && entry.connection.fingerprint !== next) entry.generation = randomUUID();
      entry.connection = { signal, fingerprint: next };
      return config.appSecret;
    },
    async readState(scope, key) { return forScope(scope).state.get(key); },
    async writeState(scope, key, data) {
      const state = forScope(scope).state;
      if (data === null) state.delete(key);
      else state.set(key, data);
    },
    logout(userId) {
      for (const [key, entry] of entries) if (entry.owner === userId) entries.delete(key);
    },
    close() { office.close(); entries.clear(); },
  });

  function status(owner: number, id: string) {
    const config = feishuBotSettings(id);
    const item = entries.get(id);
    const entry = item?.owner === owner ? item : undefined;
    const state = entry && live(entry) ? entry.host.status(entry.scope) : entry || !config.enabled ? "stopped" : "idle";
    const failure = entry && live(entry) ? entry.host.failure(entry.scope) : undefined;
    return {
      enabled: config.enabled && !!config.appId && !!config.appSecret,
      status: state === "failed" ? "error" : state === "stopping" ? "stopped" : state,
      botId: config.appId, hasSecret: !!config.appSecret,
      lastError: failure ?? entry?.error ?? null,
      lastConnectedAt: entry?.state.get("lastConnectedAt") ?? null,
    };
  }

  async function start(owner: number, id: string) {
    if (!id) throw badRequest("Feishu bot is not configured");
    const config = feishuBotSettings(id);
    if (!config.enabled) throw badRequest("Feishu instance or bot is disabled");
    if (!APP_ID_PATTERN.test(config.appId)) {
      throw badRequest("Feishu App ID must be cli_ followed by 16 hex characters");
    }
    if (!config.appSecret || config.appSecret.length > 256 || /\s/.test(config.appSecret)) {
      throw badRequest("Feishu App Secret is required and must not contain whitespace");
    }
    for (const [key, other] of entries) {
      if (other.scope.instanceId !== config.appId) continue;
      if (!live(other)) {
        entries.delete(key);
      } else if (key !== id || other.owner !== owner) {
        throw forbidden("Feishu App ID is already active in another account or capability");
      }
    }
    let entry = entries.get(id);
    if (entry && entry.host.status(entry.scope) === "failed") await entry.host.stop(entry.scope);
    if (!entry || !live(entry)) {
      entry = {
        owner, host: accounts.forUser(owner), error: null, state: new Map(), generation: randomUUID(),
        scope: { channel: "feishu", instanceId: config.appId, accountId: String(owner) },
      };
      entries.set(id, entry);
    }
    await entry.host.start({ ...entry.scope, enabled: true, botId: config.appId, credentialRef: id });
    return status(owner, id);
  }

  async function stop(owner: number, id: string) {
    const entry = id ? entries.get(id) : undefined;
    if (entry) {
      if (owner !== entry.owner && live(entry)) throw forbidden("Feishu bot belongs to another account");
      if (accounts.get(entry.owner) === entry.host && entry.host.status(entry.scope) !== "stopped") {
        await entry.host.stop(entry.scope);
      }
      entry.error = null;
    }
    return status(owner, id);
  }

  // Config changes, instance disable and capability deletion must never leave
  // an old socket or its callbacks alive, even across local accounts.
  async function invalidate(_owner: number, id: string) {
    // Revoke Feishu Office capabilities, DB grants and OAuth state before
    // awaiting socket teardown (or alongside it when no socket is running).
    const officeRevoke = accounts.invalidateFeishuOffice(id);
    const entry = entries.get(id);
    entries.delete(id);
    if (entry) {
      if (accounts.get(entry.owner) === entry.host && entry.host.status(entry.scope) !== "stopped") {
        await entry.host.stop(entry.scope);
      }
      entry.error = null;
    }
    await Promise.all([officeRevoke, revokeOfficeProfile(botProfileId(id))]);
  }

  return { start, stop, status, invalidate };
}

declare module "fastify" {
  interface FastifyInstance {
    feishuBots: ReturnType<typeof createBots>;
  }
}

export function installFeishuBots(app: FastifyInstance, loadSdk: LoadLarkSdk = loadLarkSdk) {
  installFeishuHistoryTools();
  app.decorate("feishuBots", createBots(app, loadSdk));
}
