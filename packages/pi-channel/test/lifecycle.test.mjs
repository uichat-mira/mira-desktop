import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createChannelManager } from "@ui-chat-mira/pi-channel";

const a = { accountId: "a", instanceId: "bot", channel: "weixin" };
const b = { ...a, accountId: "b" };
const config = (scope, enabled = true) => ({ ...scope, credentialRef: "ref", enabled });
const message = {
  eventId: "evt-1",
  senderId: "peer",
  target: { kind: "direct", chatId: "peer" },
  text: "你好",
};

function setup(t, overrides = {}) {
  const loads = [];
  const sessions = [];
  const state = new Map();
  const keyOf = ({ accountId, instanceId, channel }, key) =>
    JSON.stringify([accountId, instanceId, channel, key]);
  const manager = createChannelManager({
    async loadAdapter(channel) {
      loads.push(channel);
      return {
        async connect(ctx) {
          const session = { ctx, closes: 0 };
          sessions.push(session);
          return {
            async send() { return { status: "accepted" }; },
            async close() { session.closes++; },
          };
        },
      };
    },
    async readState(scope, key) { return state.get(keyOf(scope, key)); },
    async writeState(scope, key, value) { state.set(keyOf(scope, key), value); },
    async getCredential(scope, ref) { return scope.accountId + "/" + ref; },
    async onMessage() {},
    ...overrides,
  });
  t.after(() => manager.close());
  return { manager, loads, sessions };
}

test("disabled channels stay unloaded, concurrent starts and two accounts are isolated", async (t) => {
  const received = [];
  const { manager, loads, sessions } = setup(t, {
    async onMessage(scope, event) { received.push([scope, event]); },
  });
  await manager.start(config({ ...a, channel: "wecom" }, false));
  assert.deepEqual(loads, []);
  await Promise.all([manager.start(config(a)), manager.start(config(a))]);
  await manager.start(config(b));
  assert.equal(sessions.length, 2);
  assert.ok(loads.every((channel) => channel === "weixin"));
  const [first, second] = sessions;
  assert.equal(await first.ctx.getCredential(), "a/ref");
  assert.equal(await second.ctx.getCredential(), "b/ref");
  await first.ctx.writeState("cursor", "a1");
  await second.ctx.writeState("cursor", "b1");
  assert.equal(await first.ctx.readState("cursor"), "a1");
  assert.equal(await second.ctx.readState("cursor"), "b1");
  await manager.logout("a");
  assert.equal(first.closes, 1);
  assert.equal(first.ctx.signal.aborted, true);
  assert.equal(manager.status(a), "stopped");
  await assert.rejects(first.ctx.receive(message));
  await assert.rejects(first.ctx.getCredential());
  assert.equal(manager.status(b), "connected");
  assert.equal(second.ctx.signal.aborted, false);
  await second.ctx.receive(message);
  assert.deepEqual(received, [[b, message]]);
  await manager.start(config(b, false));
  assert.equal(second.closes, 1);
  assert.equal(second.ctx.signal.aborted, true);
  assert.equal(manager.status(b), "stopped");
  await manager.close();
  assert.deepEqual(sessions.map((s) => s.closes), [1, 1]);
});

test("receive awaits host persistence and propagates failure before a poller advances", async (t) => {
  const commit = Promise.withResolvers();
  const { manager, sessions } = setup(t, { onMessage: () => commit.promise });
  await manager.start(config(a));
  const { ctx } = sessions[0];
  await ctx.writeState("cursor", "previous");
  const poll = async () => {
    await ctx.receive(message);
    await ctx.writeState("cursor", "next");
  };
  const pending = poll();
  await setImmediate();
  assert.equal(await ctx.readState("cursor"), "previous");
  commit.reject(new Error("commit failed"));
  await assert.rejects(pending, /commit failed/);
  assert.equal(await ctx.readState("cursor"), "previous");
});

test("disconnect retires the old listener, reconnects once and preserves state", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { manager, sessions } = setup(t);
  await manager.start(config(a));
  const old = sessions[0];
  await old.ctx.writeState("cursor", "42");
  old.ctx.disconnect("network");
  old.ctx.disconnect("network");
  await setImmediate();
  assert.equal(manager.status(a), "reconnecting");
  assert.equal(old.closes, 1);
  assert.equal(old.ctx.signal.aborted, true);
  t.mock.timers.tick(999);
  await setImmediate();
  assert.equal(sessions.length, 1);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(sessions.length, 2);
  assert.equal(manager.status(a), "connected");
  await assert.rejects(old.ctx.writeState("cursor", "stale"));
  assert.equal(await sessions[1].ctx.readState("cursor"), "42");
  await assert.rejects(old.ctx.receive(message));
  old.ctx.disconnect("network");
  await setImmediate();
  assert.equal(manager.status(a), "connected");
  await manager.close();
  assert.equal(sessions[1].ctx.signal.aborted, true);
  assert.deepEqual(sessions.map((s) => s.closes), [1, 1]);
});

test("stop and host shutdown cancel outstanding reconnects", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { manager, sessions } = setup(t);
  await manager.start(config(a));
  await manager.start(config(b));
  sessions[0].ctx.disconnect("network");
  await setImmediate();
  await manager.stop(a);
  t.mock.timers.tick(60_000);
  await setImmediate();
  assert.equal(sessions.length, 2);
  assert.equal(manager.status(b), "connected");
  sessions[1].ctx.disconnect("network");
  await setImmediate();
  await manager.close();
  t.mock.timers.tick(60_000);
  await setImmediate();
  assert.deepEqual(sessions.map((s) => s.closes), [1, 1]);
  assert.equal(manager.status(a), "stopped");
  assert.equal(manager.status(b), "stopped");
  await assert.rejects(manager.start(config(a)), /closed/);
});
