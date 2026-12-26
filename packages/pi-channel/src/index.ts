import type {
  ChannelHost, ChannelInstance, ChannelScope, ChannelStatus, DeliveryResult, OutboundMessage, TypingIndicatorRequest,
  TypingIndicatorOptions,
} from "./types.js";
import { createSession } from "./session.js";

export type * from "./types.js";

const keyOf = ({ accountId, channel, instanceId }: ChannelScope) =>
  JSON.stringify([accountId, channel, instanceId]);

export function createChannelManager(host: ChannelHost) {
  const sessions = new Map<string, ReturnType<typeof createSession>>();
  let closed = false;

  async function stop(scope: ChannelScope) {
    const key = keyOf(scope);
    const session = sessions.get(key);
    if (!session) return;
    await session.stop();
    if (sessions.get(key) === session) sessions.delete(key);
  }

  async function stopAll(accountId?: string) {
    const targets = [...sessions.values()].filter(
      ({ instance }) => accountId === undefined || instance.accountId === accountId,
    );
    const results = await Promise.allSettled(targets.map(({ instance }) => stop(instance)));
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length) throw new AggregateError(failures.map((error) => error.reason), "Channel cleanup failed");
  }

  return {
    async start(config: ChannelInstance): Promise<ChannelStatus> {
      if (closed) throw new Error("Channel manager is closed");
      if (!config.enabled) {
        await stop(config);
        return "stopped";
      }
      const key = keyOf(config);
      let session = sessions.get(key);
      if (!session) {
        session = createSession(host, config);
        sessions.set(key, session);
      } else if (
        session.status === "stopping" ||
        session.instance.credentialRef !== config.credentialRef ||
        session.instance.botId !== config.botId
      ) {
        throw new Error("Stop the current channel before restarting or reconfiguring");
      }
      await session.ready;
      return session.status;
    },
    status(scope: ChannelScope) {
      return sessions.get(keyOf(scope))?.status ?? "stopped";
    },
    failure(scope: ChannelScope) {
      return sessions.get(keyOf(scope))?.failure;
    },
    async send(scope: ChannelScope, message: OutboundMessage): Promise<DeliveryResult> {
      const session = sessions.get(keyOf(scope));
      if (!session) return { status: "failed", code: "not_connected", retryable: false };
      return session.send(message);
    },
    async typing(scope: ChannelScope, request: TypingIndicatorRequest, active: boolean,
      options?: TypingIndicatorOptions): Promise<void> {
      await sessions.get(keyOf(scope))?.typing(request, active, options);
    },
    stop,
    logout(accountId: string) { return stopAll(accountId); },
    close() {
      closed = true;
      return stopAll();
    },
  };
}

export type ChannelManager = ReturnType<typeof createChannelManager>;
