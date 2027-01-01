import { EventEmitter } from "node:events";
import { createChannelManager, type ChannelHost } from "@ui-chat-mira/pi-channel";
import type { WSClient } from "@wecom/aibot-node-sdk";
import { expect, it, vi } from "vitest";
import { wecomAdapter } from "./channel-adapter";

const bot = { accountId: "1", channel: "wecom", instanceId: "bot", enabled: true, botId: "bot", credentialRef: "ref" } as const;
const target = { kind: "group", chatId: "room" } as const;
const file = { name: "fixture.txt", mediaType: "text/plain", bytes: Buffer.from("test") };
const receipt = { headers: { req_id: "receipt" }, errcode: 0 };

function fixture(onMessage: ChannelHost["onMessage"]) {
  const socket = Object.assign(new EventEmitter(), {
    connect: vi.fn(), disconnect: vi.fn(),
    uploadMedia: vi.fn(async () => ({ media_id: "file-1" })),
    replyMedia: vi.fn(async () => receipt), sendMediaMessage: vi.fn(async () => receipt),
  });
  const report = vi.fn();
  const adapter = wecomAdapter(() => ({
    client: async () => socket as unknown as WSClient, mentionName: "", replyMode: "stream",
    authenticated() {}, report,
  }));
  const manager = createChannelManager({
    loadAdapter: async () => adapter, getCredential: async () => "local-test",
    readState: async () => undefined, writeState: async () => {}, onMessage,
  });
  const post = () => socket.emit("message", {
    headers: { req_id: "original" },
    body: {
      msgid: "event", aibotid: "bot", from: { userid: "sender" }, chatid: "room", chattype: "group",
      msgtype: "mixed", mixed: { msg_item: [{ msgtype: "text", text: { content: "@bot hello" } }] },
    },
  });
  return { manager, socket, post, report };
}

it("never admits events on transport open and cancels an unfinished authentication on stop", async () => {
  const received = vi.fn();
  const { manager, socket, post } = fixture(received);
  const start = manager.start(bot);
  await vi.waitFor(() => expect(socket.connect).toHaveBeenCalledOnce());
  socket.emit("connected");
  post();
  expect(manager.status(bot)).toBe("connecting");
  await manager.stop(bot);
  await start;
  socket.emit("authenticated");
  post();
  expect(received).not.toHaveBeenCalled();
  expect(socket.disconnect).toHaveBeenCalledOnce();
  expect(manager.status(bot)).toBe("stopped");
});

it("sends media only to the original callback and rejects different or expired targets before upload", async () => {
  const hold = Promise.withResolvers<void>();
  const received = vi.fn(() => hold.promise);
  const { manager, socket, post } = fixture(received);
  socket.connect.mockImplementation(() => socket.emit("authenticated"));
  await manager.start(bot);
  try {
    post();
    post();
    expect(received).toHaveBeenCalledOnce();
    expect(received).toHaveBeenCalledWith(expect.anything(),
      { eventId: "event", senderId: "sender", text: "hello", target, mentioned: true }, expect.any(AbortSignal));
    const message = { deliveryId: "test", replyTo: "event", target, attachments: [file] } as const;
    const rejected = { status: "failed", code: "reply_target_mismatch" };
    expect(await manager.send(bot, { ...message, target: { ...target, chatId: "other" } })).toMatchObject(rejected);
    expect(socket.uploadMedia).not.toHaveBeenCalled();
    expect(await manager.send(bot, message)).toMatchObject({ status: "accepted" });
    expect(socket.replyMedia).toHaveBeenCalledWith({ headers: { req_id: "original" } }, "file", "file-1");
    expect(socket.sendMediaMessage).not.toHaveBeenCalled();
    hold.resolve();
    await new Promise(resolve => setImmediate(resolve));
    expect(await manager.send(bot, message)).toMatchObject(rejected);
    expect(socket.uploadMedia).toHaveBeenCalledOnce();
  } finally {
    hold.resolve();
    await manager.close();
  }
});

it("does not send the uploaded file when its connection was stopped during upload", async () => {
  const { manager, socket, report } = fixture(async () => {});
  const upload = Promise.withResolvers<{ media_id: string }>();
  socket.connect.mockImplementation(() => socket.emit("authenticated"));
  socket.uploadMedia.mockReturnValue(upload.promise);
  await manager.start(bot);
  const sent = manager.send(bot, { deliveryId: "upload", target, attachments: [file] });
  expect(socket.uploadMedia).toHaveBeenCalledOnce();
  await manager.stop(bot);
  upload.resolve({ media_id: "too-late" });
  expect(await sent).toMatchObject({ status: "failed", code: "disconnected" });
  expect(socket.sendMediaMessage).not.toHaveBeenCalled();
  expect(socket.replyMedia).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
