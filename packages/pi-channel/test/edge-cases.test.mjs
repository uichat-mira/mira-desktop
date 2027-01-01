import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createChannelManager } from "@ui-chat-mira/pi-channel";

const config = {
  accountId: "account", channel: "wecom", instanceId: "bot", credentialRef: "secret-ref", enabled: true,
};
const target = { kind: "group", chatId: "group-7", topicId: "thread-3" };
const outbound = { deliveryId: "task-1", target, text: "hello" };
const connection = {
  async close() {},
  async send() { return { status: "accepted", receiptId: "receipt" }; },
};

test("logout during loading never opens a listener, even after the loader resolves", async () => {
  let opens = 0;
  const loading = Promise.withResolvers();
  const manager = createChannelManager({ loadAdapter: () => loading.promise });
  const start = manager.start(config);
  await setImmediate();
  const logout = manager.logout(config.accountId);
  loading.resolve({ async connect() { opens++; return connection; } });
  await Promise.all([start, logout]);
  assert.equal(opens, 0);
  assert.equal(manager.status(config), "stopped");
});

test("a late connection is closed once before the scope can be reused", async () => {
  const deferred = Promise.withResolvers();
  let closes = 0;
  let context;
  const manager = createChannelManager({
    async loadAdapter() {
      return { connect(ctx) { context = ctx; return deferred.promise; } };
    },
  });
  const pending = manager.start(config);
  await setImmediate();
  await assert.rejects(manager.start({ ...config, credentialRef: "different" }), /Stop/);
  const stopping = Promise.all([manager.stop(config), manager.stop(config)]);
  assert.equal(context.signal.aborted, true);
  await assert.rejects(manager.start(config), /Stop/);
  deferred.resolve({ ...connection, async close() { closes++; } });
  await Promise.all([pending, stopping]);
  assert.equal(closes, 1);
  assert.equal(manager.status(config), "stopped");
});

test("retries back off after failed handshakes, lost authorization stops retries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  const manager = createChannelManager({
    async loadAdapter() {
      return {
        async connect(ctx) {
          attempts++;
          ctx.disconnect(attempts === 3 ? "unauthorized" : "network");
          throw new Error("private sdk detail");
        },
      };
    },
  });
  t.after(() => manager.close());
  await manager.start(config);
  assert.equal(manager.status(config), "reconnecting");
  assert.equal(manager.failure(config), "network");
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(attempts, 2);
  t.mock.timers.tick(1999);
  await setImmediate();
  assert.equal(attempts, 2);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(manager.status(config), "failed");
  assert.equal(manager.failure(config), "unauthorized");
  t.mock.timers.tick(90000);
  await setImmediate();
  assert.equal(attempts, 3);
});

test("an SDK load error is reported without leaking credentials", async () => {
  const manager = createChannelManager({
    async loadAdapter() { throw new Error("private sdk detail"); },
  });
  assert.equal(await manager.start(config), "failed");
  assert.equal(manager.status(config), "failed");
  assert.equal(manager.failure(config), "load_failed");
  await manager.close();
});

test("delivery keeps the target and receipt, ambiguous sends are never replayed", async (t) => {
  const calls = [];
  let live;
  const manager = createChannelManager({
    async loadAdapter() {
      return {
        async connect(ctx) {
          live = ctx;
          return {
            ...connection,
            async send(message) {
              calls.push(message);
              if (calls.length === 1) return connection.send(message);
              if (calls.length === 2) return { status: "failed", code: "refused", retryable: false };
              throw new Error("lost response");
            },
          };
        },
      };
    },
  });
  t.after(() => manager.close());
  await manager.start(config);
  assert.equal((await manager.send({ ...config, accountId: "foreign" }, outbound)).code, "not_connected");
  assert.deepEqual(await manager.send(config, outbound), { status: "accepted", receiptId: "receipt" });
  assert.deepEqual(calls[0], outbound);
  assert.deepEqual(await manager.send(config, { ...outbound, deliveryId: "2" }),
    { status: "failed", code: "refused", retryable: false });
  assert.equal((await manager.send(config, { ...outbound, deliveryId: "3" })).status, "unknown");
  live.disconnect();
  assert.equal((await manager.send(config, outbound)).code, "not_connected");
  await manager.close();
  assert.equal(calls.length, 3);
});

test("a failed close is visible and does not prevent other instances from stopping", async () => {
  let released = 0;
  const manager = createChannelManager({
    async loadAdapter(channel) {
      return {
        async connect() {
          return {
            ...connection,
            async close() {
              if (channel === "wecom" && !released) throw new Error("busy");
              released++;
            },
          };
        },
      };
    },
  });
  const other = { ...config, channel: "weixin" };
  await manager.start(config);
  await manager.start(other);
  await assert.rejects(manager.close(), AggregateError);
  assert.equal(manager.status(config), "failed");
  assert.equal(manager.failure(config), "close_failed");
  assert.equal(manager.status(other), "stopped");
  assert.equal(released, 1);
  await manager.close();
  assert.equal(released, 2);
  assert.equal(manager.status(config), "stopped");
});

test("two live pollers release timers and listeners on disable, logout and shutdown", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const ticks = [];
  const listeners = new Set();
  const manager = createChannelManager({
    async loadAdapter() {
      return {
        async connect(ctx) {
          listeners.add(ctx);
          const poll = setInterval(() => ticks.push(ctx.instance.instanceId), 100);
          ctx.signal.addEventListener("abort", () => clearInterval(poll), { once: true });
          return { ...connection, async close() { listeners.delete(ctx); } };
        },
      };
    },
  });
  const second = { ...config, instanceId: "second" };
  await manager.start(config);
  await manager.start(config);
  await manager.start(second);
  assert.equal(listeners.size, 2);
  t.mock.timers.tick(100);
  assert.deepEqual(ticks.sort(), ["bot", "second"]);
  await manager.start({ ...config, enabled: false });
  assert.equal(listeners.size, 1);
  t.mock.timers.tick(100);
  assert.deepEqual(ticks, ["bot", "second", "second"]);
  await manager.logout(config.accountId);
  assert.equal(listeners.size, 0);
  await manager.start(config);
  await manager.close();
  t.mock.timers.tick(1000);
  assert.equal(listeners.size, 0);
  assert.equal(ticks.length, 3);
});
