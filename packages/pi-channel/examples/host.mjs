import assert from "node:assert/strict";
import { createChannelManager } from "@ui-chat-mira/pi-channel";

// A local-only adapter. The host below uses the same public entry point as a consumer.
const inbox = [];
const outbox = [];
const state = new Map();
const stateKey = (scope, key) => JSON.stringify([scope.accountId, scope.channel, scope.instanceId, key]);
let inject;

const manager = createChannelManager({
  async loadAdapter(channel) {
    assert.equal(channel, "wecom");
    return {
      async connect(ctx) {
        assert.equal(await ctx.getCredential(), "local-example");
        inject = async (message) => {
          await ctx.receive(message);
          await ctx.writeState("cursor", message.eventId);
        };
        return {
          async send(message) {
            outbox.push(message);
            return { status: "accepted", receiptId: "local-1" };
          },
          async close() { inject = undefined; },
        };
      },
    };
  },
  async getCredential(_scope, ref) {
    assert.equal(ref, "example");
    return "local-example";
  },
  async readState(scope, key) { return state.get(stateKey(scope, key)); },
  async writeState(scope, key, value) {
    if (value === null) state.delete(stateKey(scope, key));
    else state.set(stateKey(scope, key), value);
  },
  async onMessage(scope, message) { inbox.push({ scope, message }); },
});

const instance = {
  accountId: "demo", instanceId: "bot", channel: "wecom", enabled: true, credentialRef: "example",
};
try {
  assert.equal(await manager.start(instance), "connected");
  const target = { kind: "direct", chatId: "peer" };
  const file = { name: "hello.txt", mediaType: "text/plain", bytes: new TextEncoder().encode("你好") };
  await inject({ eventId: "e1", senderId: "peer", target, text: "请回传", attachments: [file] });
  const [{ scope, message }] = inbox;
  assert.equal(state.get(stateKey(scope, "cursor")), "e1");
  const result = await manager.send(scope, {
    deliveryId: "d1", target: message.target, replyTo: message.eventId,
    text: "收到", attachments: message.attachments,
  });
  assert.deepEqual(outbox[0].attachments, [file]);
  assert.deepEqual(outbox[0].target, target);
  assert.equal(outbox[0].text, "收到");
  assert.deepEqual(result, { status: "accepted", receiptId: "local-1" });
  console.log("Local demo OK — 1 inbound, 1 reply, attachment preserved, receipt local-1");
} finally {
  await manager.close();
}
assert.equal(inject, undefined);
