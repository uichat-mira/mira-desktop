import type {
  AdapterContext, ChannelConnection, ChannelHost, ChannelInstance, ChannelScope,
  ChannelStatus, DeliveryResult, FailureReason, OutboundMessage, TypingIndicatorOptions, TypingIndicatorRequest,
} from "./types.js";

function backoff(signal: AbortSignal, delay: number) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, { once: true });
  });
}

export function createSession(host: ChannelHost, config: ChannelInstance) {
  const { accountId, channel, instanceId, credentialRef } = config;
  const scope: ChannelScope = Object.freeze({ accountId, channel, instanceId });
  const instance = Object.freeze({ ...config });
  const lifetime = new AbortController();
  const first = Promise.withResolvers<void>();
  let status: ChannelStatus = "connecting";
  let failure: FailureReason | undefined;
  let connection: ChannelConnection | undefined;
  let stopping: Promise<void> | undefined;
  let delay = 1_000;

  // Each attempt owns its callbacks. An old listener cannot affect its successor.
  async function attempt() {
    const attemptEnd = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, attemptEnd.signal]);
    const fail = (cause: FailureReason) => {
      if (signal.aborted) return;
      failure = cause;
      status = cause === "network" ? "reconnecting" : "failed";
      attemptEnd.abort();
    };
    const scoped = async <T>(operation: () => Promise<T>) => {
      signal.throwIfAborted();
      const value = await operation();
      signal.throwIfAborted();
      return value;
    };
    const context: AdapterContext = {
      instance,
      signal,
      disconnect: (reason = "network") => fail(reason),
      getCredential: () => scoped(() => host.getCredential(scope, credentialRef, signal)),
      readState: (key) => scoped(() => host.readState(scope, key, signal)),
      writeState: (key, value) => scoped(() => host.writeState(scope, key, value, signal)),
      receive: (message) => scoped(() => host.onMessage(scope, message, signal)),
    };
    let stage: FailureReason = "load_failed";
    try {
      const adapter = await host.loadAdapter(channel);
      signal.throwIfAborted();
      stage = "connect_failed";
      connection = await adapter.connect(context);
      if (!signal.aborted) {
        delay = 1_000;
        status = "connected";
        failure = undefined;
        const ended = new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        host.onConnected?.(scope,signal);
        first.resolve();
        await ended;
      }
    } catch {
      // Only an explicit network disconnect is retryable. Never forward raw SDK errors.
      fail(stage);
    }
  }

  async function release() {
    try {
      await connection?.close();
      connection = undefined;
    } catch {
      // Keep the handle for an explicit stop retry. Never open a second listener.
      status = "failed";
      failure = "close_failed";
    }
  }

  async function run() {
    while (!lifetime.signal.aborted) {
      await attempt();
      await release();
      if (lifetime.signal.aborted || failure !== "network") break;
      first.resolve();
      await backoff(lifetime.signal, delay);
      delay = Math.min(delay * 2, 30_000);
    }
    first.resolve();
  }

  const done = Promise.resolve().then(run);
  return {
    instance,
    ready: first.promise,
    get status() { return status; },
    get failure() { return failure; },
    stop() {
      if (stopping) return stopping;
      const retryCleanup = failure === "close_failed";
      status = "stopping";
      stopping = done.then(async () => {
        if (retryCleanup) await release();
        if (connection) {
          stopping = undefined;
          throw new Error("Channel cleanup failed");
        }
      });
      lifetime.abort();
      return stopping;
    },
    async send(message: OutboundMessage): Promise<DeliveryResult> {
      if (status !== "connected" || !connection) {
        return { status: "failed", code: "not_connected", retryable: false };
      }
      try {
        if (message.isCurrent && !message.isCurrent())
          return {status:"failed",code:"revoked",retryable:false};
        return await connection.send(message);
      } catch {
        return { status: "unknown", code: "no_receipt" };
      }
    },
    async typing(request: TypingIndicatorRequest, active: boolean, options?: TypingIndicatorOptions): Promise<void> {
      if (!connection?.typing) return;
      if (active && (status !== "connected" || lifetime.signal.aborted)) return;
      try {
        await connection.typing(request, active, options);
      } catch {
        // Typing indicators are best-effort and must never affect delivery.
      }
    },
  };
}
