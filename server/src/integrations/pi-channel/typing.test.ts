import { EventEmitter } from "node:events";
import * as realLarkSdk from "@larksuiteoapi/node-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createChannelManager, type ChannelInstance, type ChannelScope, type InboundMessage,
} from "@ui-chat-mira/pi-channel";
import type { WSClient } from "@wecom/aibot-node-sdk";
import { createFakeQqServer, waitForValue } from "@/test-support/fake-qq-server.js";
import { createQqInstanceState, qqAdapter } from "../qq/channel-adapter.js";
import { feishuAdapter } from "../feishu/channel-adapter.js";
import { wecomAdapter } from "../wecom/channel-adapter.js";
import { weixinAdapter } from "../weixin/channel-adapter.js";
import type { LarkSdk } from "../feishu/sdk.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe("channel typing indicators (best-effort, per-channel native mechanics)", () => {
  it("QQ: C2C sendTyping msg_type=6 during run, no fake answer in sends, groups skipped, failures isolated", async () => {
    const appId = "qq-typing-app";
    const secret = "qq-typing-secret";
    const server = await createFakeQqServer();
    server.addApp(appId, secret);
    cleanups.push(() => server.close());

    const state = createQqInstanceState();
    const received: InboundMessage[] = [];
    const instance: ChannelInstance = {
      accountId: "7", channel: "qq", instanceId: appId, botId: appId, enabled: true, credentialRef: "r",
    };
    const scope: ChannelScope = { accountId: "7", channel: "qq", instanceId: appId };
    const manager = createChannelManager({
      loadAdapter: async () => qqAdapter({ state, baseUrl: server.baseUrl, tokenBaseUrl: server.baseUrl }),
      getCredential: async () => secret,
      readState: async () => undefined, writeState: async () => {},
      onMessage: async (_s, message) => { received.push(message); },
    });
    cleanups.push(() => manager.close());
    expect(await manager.start(instance)).toBe("connected");

    server.dispatch(appId, "C2C_MESSAGE_CREATE", server.c2cMessage(appId, {
      id: "qq-msg-typing-1", userId: "openid-typing-1", content: "写个总结",
    }));
    await waitForValue(() => received.length === 1, { label: "qq inbound" });
    const inbound = received[0];
    const app = server.apps.get(appId)!;
    expect(app.typings).toHaveLength(0);

    await manager.typing(scope, { runId: "run-q1", target: inbound.target, replyTo: inbound.eventId }, true);
    await waitForValue(() => app.typings.length === 1, { label: "qq typing recorded" });
    expect(app.typings[0]).toMatchObject({
      scope: "c2c", targetId: "openid-typing-1",
      body: { msg_type: 6, msg_id: "qq-msg-typing-1", input_notify: { input_type: 1, input_second: 45 } },
    });
    // Typing never appears in chat message history / sends, and never answers by itself.
    expect(app.sends).toHaveLength(0);

    // A repeated start for the same run is idempotent (no duplicate parallel loops).
    await manager.typing(scope, { runId: "run-q1", target: inbound.target, replyTo: inbound.eventId }, true);
    await waitForValue(() => app.typings.length === 1, { label: "qq typing recorded" });

    // Groups are not given fake typing (QQ official group API has no input_notify).
    await manager.typing(scope, { runId: "run-qg", target: { kind: "group", chatId: "group-openid-1" } }, true);
    expect(app.typings).toHaveLength(1);

    // Typing endpoint failure does not throw or prevent the final answer.
    app.failNextTyping = true;
    await manager.typing(scope, { runId: "run-q-fail", target: inbound.target, replyTo: inbound.eventId }, true);
    await new Promise(resolve => setTimeout(resolve, 60));

    const result = await manager.send(scope, {
      deliveryId: "d-q1", replyTo: inbound.eventId, target: inbound.target, text: "最终答复正文",
    });
    expect(result.status).toBe("accepted");
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0].body).toMatchObject({ msg_type: 0, content: "最终答复正文", msg_id: "qq-msg-typing-1" });

    const typingsBeforeStop = app.typings.length;
    await manager.typing(scope, { runId: "run-q1", target: inbound.target, replyTo: inbound.eventId }, false);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(app.typings).toHaveLength(typingsBeforeStop);
    expect(app.sends).toHaveLength(1);
  });

  async function feishuFixture() {
    const APP_ID = "cli_0123456789abcdef";
    const BOT_OPEN_ID = "ou_bottyping";
    const ALICE = "ou_fs_alice";
    const instances: any[] = [];
    let reactionSeq = 0;
    class FakeClient {
      config: unknown;
      replyMock = vi.fn(async () => ({ code: 0, data: { message_id: "om_sent_1" } }));
      createMsgMock = vi.fn(async () => ({ code: 0, data: { message_id: "om_sent_c" } }));
      reactionCreate = vi.fn(async () => ({ code: 0, data: { reaction_id: "reaction-" + (++reactionSeq) } }));
      reactionDelete = vi.fn(async () => ({ code: 0 }));
      im: Record<string, any>;
      constructor(config: unknown) {
        this.config = config;
        instances.push(this);
        this.im = {
          message: { reply: this.replyMock, create: this.createMsgMock },
          messageResource: { get: vi.fn() },
          image: { create: vi.fn(async () => ({ image_key: "img-1" })) },
          file: { create: vi.fn(async () => ({ file_key: "file-1" })) },
          messageReaction: { create: this.reactionCreate, delete: this.reactionDelete },
        };
      }
      request = vi.fn(async () => ({ code: 0, bot: { open_id: BOT_OPEN_ID } }));
    }
    const wsClients: any[] = [];
    class FakeWsClient {
      opts: any; dispatcher?: { invoke(data: unknown, params?: unknown): Promise<unknown> };
      constructor(opts: any) { this.opts = opts; wsClients.push(this); }
      async start(params: { eventDispatcher: { invoke(data: unknown, params?: unknown): Promise<unknown> } }) {
        this.dispatcher = params.eventDispatcher;
        queueMicrotask(() => this.opts.onReady?.());
      }
      close() {}
      getConnectionStatus() { return { state: "connected" }; }
      async invokeMessage(message: Record<string, unknown>) {
        await this.dispatcher?.invoke({
          schema: "2.0",
          header: { event_id: "ev_" + Math.random(), event_type: "im.message.receive_v1", app_id: APP_ID },
          event: { sender: message.sender, message },
        }, { needCheck: false });
      }
    }
    const adapter = feishuAdapter(() => ({
      loadSdk: async () => ({ ...realLarkSdk, Client: FakeClient, WSClient: FakeWsClient } as unknown as LarkSdk),
      statusPollMs: 60_000, connectTimeoutMs: 2000,
    }));
    const received: InboundMessage[] = [];
    const instance: ChannelInstance = {
      accountId: "1", channel: "feishu", instanceId: APP_ID, botId: APP_ID, enabled: true, credentialRef: "c",
    };
    const scope: ChannelScope = { accountId: "1", channel: "feishu", instanceId: APP_ID };
    const manager = createChannelManager({
      loadAdapter: async () => adapter, getCredential: async () => "feishu-secret",
      readState: async () => undefined, writeState: async () => {},
      onMessage: async (_s, message) => { received.push(message); },
    });
    cleanups.push(() => manager.close());
    expect(await manager.start(instance)).toBe("connected");
    const post = async (messageId: string, chatType = "p2p", chatId = "oc_room1") => {
      const m = {
        message_id: messageId, chat_id: chatId, chat_type: chatType, message_type: "text",
        content: JSON.stringify({ text: chatType === "group" ? "@bot 看看" : "看看" }),
        ...(chatType === "group" ? { mentions: [{ key: "@_user_1", id: { open_id: BOT_OPEN_ID }, name: "bot" }] } : {}),
        sender: { sender_type: "user", sender_id: { open_id: ALICE } },
      };
      const before = received.length;
      await wsClients.at(-1)!.invokeMessage(m);
      await waitForValue(() => received.length > before, { label: "feishu inbound " + messageId });
      return received.at(-1)!;
    };
    return { manager, scope, post, instances, received };
  }

  it("Feishu: Typing reaction on original message removed before final reply (DM and group), best-effort on failure", async () => {
    const h = await feishuFixture();
    const client = h.instances[0];
    const dm = await h.post("om_fs_typing_1", "p2p", "oc_p2p_1");

    await h.manager.typing(h.scope, { runId: "fs-r1", target: dm.target, replyTo: dm.eventId }, true);
    expect(client.reactionCreate).toHaveBeenCalledTimes(1);
    expect(client.reactionCreate.mock.calls[0][0]).toEqual({
      path: { message_id: "om_fs_typing_1" },
      data: { reaction_type: { emoji_type: "Typing" } },
    });
    expect(client.replyMock).not.toHaveBeenCalled();
    expect(client.createMsgMock).not.toHaveBeenCalled();

    const sent = await h.manager.send(h.scope, {
      deliveryId: "fs-d1", replyTo: dm.eventId, target: dm.target, text: "飞书最终答复",
    });
    expect(sent.status).toBe("accepted");
    expect(client.reactionDelete).toHaveBeenCalledTimes(1);
    expect(client.reactionDelete.mock.calls[0][0]).toEqual({
      path: { message_id: "om_fs_typing_1", reaction_id: "reaction-1" },
    });
    const answerCall = Math.max(...client.replyMock.mock.invocationCallOrder, ...client.createMsgMock.mock.invocationCallOrder);
    expect(client.reactionDelete.mock.invocationCallOrder[0]).toBeLessThan(answerCall);

    // Group @ also works.
    const groupMsg = await h.post("om_fs_typing_g", "group", "oc_group_1");
    await h.manager.typing(h.scope, { runId: "fs-rg", target: groupMsg.target, replyTo: groupMsg.eventId }, true);
    expect(client.reactionCreate).toHaveBeenCalledTimes(2);
    await h.manager.send(h.scope, {
      deliveryId: "fs-dg", replyTo: groupMsg.eventId, target: groupMsg.target, text: "群答复",
    });
    expect(client.reactionDelete).toHaveBeenCalledTimes(2);

    // Reaction permission/network failure never blocks the answer.
    client.reactionCreate.mockRejectedValueOnce(new Error("99991672 missing scope"));
    await h.manager.typing(h.scope, { runId: "fs-rf", target: dm.target, replyTo: dm.eventId }, true);
    const fallback = await h.manager.send(h.scope, {
      deliveryId: "fs-df", replyTo: dm.eventId, target: dm.target, text: "仍正常答复",
    });
    expect(fallback.status).toBe("accepted");
  });

  it("Feishu: stop racing ahead of create() cleans up the late reaction", async () => {
    const h = await feishuFixture();
    const client = h.instances[0];
    const dm = await h.post("om_fs_race_1", "p2p", "oc_p2p_1");

    const deferred = Promise.withResolvers<{ code: number; data: { reaction_id: string } }>();
    client.reactionCreate.mockImplementationOnce(() => deferred.promise);
    const req = { runId: "fs-race", target: dm.target, replyTo: dm.eventId };
    const startP = h.manager.typing(h.scope, req, true);
    await vi.waitFor(() => expect(client.reactionCreate).toHaveBeenCalledTimes(1));

    await h.manager.typing(h.scope, req, false);
    deferred.resolve({ code: 0, data: { reaction_id: "late-reaction-9" } });
    await startP;
    await vi.waitFor(() => expect(client.reactionDelete).toHaveBeenCalledWith({
      path: { message_id: "om_fs_race_1", reaction_id: "late-reaction-9" },
    }));
  });

  async function wecomFixture(options: { typingRefreshMs?: number; typingMaxStreamMs?: number } = {}) {
    const receipt = { headers: { req_id: "ack-1" }, errcode: 0 };
    const streamCalls: Array<{ frame: any; streamId: string; content: string; finish: boolean }> = [];
    const socket = Object.assign(new EventEmitter(), {
      connect: vi.fn(() => socket.emit("authenticated")),
      disconnect: vi.fn(),
      replyStream: vi.fn(async (frame: any, streamId: string, content: string, finish: boolean) => {
        streamCalls.push({ frame, streamId, content, finish });
        return receipt;
      }),
      reply: vi.fn(async (frame: any, body: any) => {
        const stream = body?.stream;
        if (stream && typeof stream.id === "string") {
          streamCalls.push({
            frame, streamId: stream.id,
            content: typeof stream.content === "string" ? stream.content : "",
            finish: stream.finish === true,
          });
        }
        return receipt;
      }),
      sendMessage: vi.fn(async () => receipt),
      replyMedia: vi.fn(async () => receipt),
      uploadMedia: vi.fn(async () => ({ media_id: "media-1" })),
    });
    const received: InboundMessage[] = [];
    let releaseReceive: (() => void) | undefined;
    const adapter = wecomAdapter(() => ({
      client: async () => socket as unknown as WSClient, mentionName: "bot", replyMode: "stream",
      authenticated() {}, report() {},
      ...options,
    }));
    const instance: ChannelInstance = {
      accountId: "1", channel: "wecom", instanceId: "bot-wc", botId: "bot-wc", enabled: true, credentialRef: "c",
    };
    const scope: ChannelScope = { accountId: "1", channel: "wecom", instanceId: "bot-wc" };
    const manager = createChannelManager({
      loadAdapter: async () => adapter, getCredential: async () => "wecom-secret",
      readState: async () => undefined, writeState: async () => {},
      onMessage: (_s, message) => {
        received.push(message);
        // Mirror the real WeCom host: ctx.receive stays open until answer is sent.
        return new Promise<void>(resolve => { releaseReceive = resolve; });
      },
    });
    cleanups.push(async () => {
      releaseReceive?.();
      await manager.close();
    });
    expect(await manager.start(instance)).toBe("connected");
    const post = async (msgid: string, group = false) => {
      const reqId = "req-" + msgid;
      const before = received.length;
      socket.emit("message", {
        headers: { req_id: reqId },
        body: {
          msgid, aibotid: "bot-wc", from: { userid: "user-wc-1" },
          chattype: group ? "group" : "single", chatid: group ? "room-wc-1" : undefined,
          msgtype: "text", text: { content: group ? "@bot 在吗" : "在吗" },
        },
      });
      await waitForValue(() => received.length > before, { label: "wecom inbound " + msgid });
      return { message: received.at(-1)!, reqId };
    };
    return { manager, scope, socket, streamCalls, post, release: () => releaseReceive?.() };
  }

  it("WeCom: stream placeholder uses original req_id, final text updates the SAME stream.id in place", async () => {
    const h = await wecomFixture();
    const { message, reqId } = await h.post("wc-msg-1");
    await h.manager.typing(h.scope, {
      runId: "wc-run-1", target: message.target, replyTo: message.eventId,
    }, true);
    expect(h.streamCalls).toHaveLength(1);
    expect(h.streamCalls[0]).toMatchObject({
      frame: { headers: { req_id: reqId } }, content: "正在输入…", finish: false,
    });
    const streamId = h.streamCalls[0].streamId;
    expect(streamId.startsWith("stream_")).toBe(true);

    const sent = await h.manager.send(h.scope, {
      deliveryId: "wc-d1", replyTo: message.eventId, target: message.target, text: "企业微信最终答案",
    });
    expect(sent.status).toBe("accepted");
    expect(h.streamCalls).toHaveLength(2);
    expect(h.streamCalls[1]).toEqual({
      frame: { headers: { req_id: reqId } }, streamId, content: "企业微信最终答案", finish: true,
    });
    // No separate second bubble message.
    expect(h.socket.sendMessage).not.toHaveBeenCalled();
    await h.manager.typing(h.scope, { runId: "wc-run-1", target: message.target, replyTo: message.eventId }, false);
    expect(h.streamCalls).toHaveLength(2);
    h.release();
  });

  it("WeCom: non-text handoff closes placeholder stream without an extra text bubble, and long stream auto-finishes before 10m", async () => {
    const h = await wecomFixture({ typingRefreshMs: 25, typingMaxStreamMs: 75 });
    const { message } = await h.post("wc-msg-timeout", true);
    await h.manager.typing(h.scope, { runId: "wc-run-t", target: message.target, replyTo: message.eventId }, true);
    // Keepalive refresh sends finish=false on same stream.id, then auto finish before platform's 10m.
    await vi.waitFor(() => expect(h.streamCalls.some(c => c.finish === true)).toBe(true), { timeout: 1500 });
    const finishCall = h.streamCalls.find(c => c.finish)!;
    expect(finishCall.streamId).toBe(h.streamCalls[0].streamId);
    expect(finishCall.content).toContain("任务仍在运行");
    const countAtFinish = h.streamCalls.length;
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(h.streamCalls).toHaveLength(countAtFinish);

    // Non-text handoff (menu card) closes placeholder stream via empty-content finish + card only.
    const second = await h.post("wc-msg-menu");
    await h.manager.typing(h.scope, { runId: "wc-run-m", target: second.message.target, replyTo: second.message.eventId }, true);
    const placeholderId = h.streamCalls.at(-1)!.streamId;
    const menuMessage = {
      deliveryId: "wc-menu", replyTo: second.message.eventId, target: second.message.target, text: "审批",
      menu: { id: "menu-1", title: "审批", detail: "确认", buttons: [{ label: "批准", key: "k1" }] },
    };
    // deliver menu requires reply context — send returns accepted via replyTemplateCard or fallback.
    await h.manager.send(h.scope, menuMessage as any);
    const placeholderFrames = h.streamCalls.filter(c => c.streamId === placeholderId);
    const closedViaStream = placeholderFrames.at(-1)?.finish === true;
    const closedViaEmptyReply = h.socket.reply.mock.calls.some(
      ([, body]: any[]) => body?.msgtype === "stream" && body.stream?.id === placeholderId &&
        body.stream?.finish === true && body.stream?.content === undefined,
    );
    expect(closedViaStream || closedViaEmptyReply).toBe(true);
    h.release();
  });

  it("WeCom: closes a still-open placeholder with an honest line instead of leaving 「正在输入…」", async () => {
    const h = await wecomFixture();
    const first = await h.post("wc-residue-1");
    await h.manager.typing(h.scope, { runId: "wc-res-1", target: first.message.target, replyTo: first.message.eventId }, true);
    const placeholderId = h.streamCalls.at(-1)!.streamId;
    // Cancellation: the route passes the real outcome as closing text.
    await h.manager.typing(h.scope, { runId: "wc-res-1", target: first.message.target, replyTo: first.message.eventId },
      false, { closingText: "任务已停止。" });
    const cancelled = h.streamCalls.filter(call => call.streamId === placeholderId).at(-1)!;
    expect(cancelled.finish).toBe(true);
    expect(cancelled.content).toBe("任务已停止。");
    expect(cancelled.content).not.toContain("正在输入");

    // No explicit closing text: still never leaves the loading placeholder behind.
    const second = await h.post("wc-residue-2");
    await h.manager.typing(h.scope, { runId: "wc-res-2", target: second.message.target, replyTo: second.message.eventId }, true);
    const secondId = h.streamCalls.at(-1)!.streamId;
    await h.manager.typing(h.scope, { runId: "wc-res-2", target: second.message.target, replyTo: second.message.eventId }, false);
    const idle = h.streamCalls.filter(call => call.streamId === secondId).at(-1)!;
    expect(idle.finish).toBe(true);
    expect(idle.content).toBe("本轮已结束。");
    h.release();
  });

  async function weixinFixture(opts: { onTypingFetch?: (body: Record<string, unknown>) => Promise<void> } = {}) {
    const peer = "wx-peer-typing-1";
    const kv = new Map<string, string>();
    const events: Array<{ kind: string; status?: number; order: number }> = [];
    let order = 0;
    let updateBuf = "cursor-0";
    const pendingMessages: Record<string, unknown>[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      if (url.pathname === "/ilink/bot/getupdates") {
        const msgs = pendingMessages.splice(0);
        if (!msgs.length) await new Promise(resolve => setTimeout(resolve, 20));
        updateBuf = "cursor-" + (++order);
        return new Response(JSON.stringify({ ret: 0, msgs, get_updates_buf: updateBuf, longpolling_timeout_ms: 1000 }), { status: 200 });
      }
      if (url.pathname === "/ilink/bot/getconfig") {
        events.push({ kind: "getconfig", order: ++order });
        return new Response(JSON.stringify({ ret: 0, typing_ticket: "wx-ticket-1" }), { status: 200 });
      }
      if (url.pathname === "/ilink/bot/sendtyping") {
        const status = body.status as number;
        events.push({ kind: "typing", status, order: ++order });
        if (opts.onTypingFetch) await opts.onTypingFetch(body);
        return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
      }
      if (url.pathname === "/ilink/bot/sendmessage") {
        events.push({ kind: "message", order: ++order });
        return new Response(JSON.stringify({ ret: 0, message_id: "wx-msg-out-" + order }), { status: 200 });
      }
      throw new Error("unexpected url " + url);
    };
    const recordedEvents = new Set<string>();
    const adapter = weixinAdapter(() => ({
      request: fakeFetch, peer, origin: "https://ilinkai.weixin.qq.com",
      binding: () => "binding-wx-1",
      recorded: eventId => recordedEvents.has(eventId), ignore() {}, expire() {}, ready() {}, report() {},
    }));
    const received: InboundMessage[] = [];
    const instance: ChannelInstance = {
      accountId: "3", channel: "weixin", instanceId: "wx-bot-1", botId: "wx-bot-1", enabled: true, credentialRef: "c",
    };
    const scope: ChannelScope = { accountId: "3", channel: "weixin", instanceId: "wx-bot-1" };
    const manager = createChannelManager({
      loadAdapter: async () => adapter, getCredential: async () => "wx-bot-token",
      readState: async (k) => kv.get(k), writeState: async (k, v) => { if (v === null) kv.delete(k); else kv.set(k, v); },
      onMessage: async (_s, message) => { received.push(message); recordedEvents.add(message.eventId); },
    });
    cleanups.push(() => manager.close());
    expect(await manager.start(instance)).toBe("connected");
    const post = async (messageId: string) => {
      const before = received.length;
      pendingMessages.push({
        from_user_id: peer, to_user_id: "wx-bot-1", message_type: 1, message_id: messageId,
        context_token: "wx-context-token-1",
        item_list: [{ type: 1, text_item: { text: "微信你好" } }],
      });
      await waitForValue(() => received.length > before, { label: "weixin inbound " + messageId });
      return received.at(-1)!;
    };
    return { manager, scope, post, events, kv };
  }

  it("WeChat: getconfig ticket + status 1 typing, status 2 cancel strictly before final sendmessage", async () => {
    const h = await weixinFixture();
    const msg = await h.post("wx-msg-typing-1");
    await h.manager.typing(h.scope, { runId: "wx-r1", target: msg.target, replyTo: msg.eventId }, true);
    expect(h.events.some(e => e.kind === "getconfig")).toBe(true);
    expect(h.events.filter(e => e.kind === "typing")).toEqual([
      expect.objectContaining({ status: 1 }),
    ]);

    const sent = await h.manager.send(h.scope, {
      deliveryId: "wx-d1", replyTo: msg.eventId, target: msg.target, text: "微信最终答案",
    });
    expect(sent.status).toBe("accepted");
    const kinds = h.events.map(e => e.kind === "typing" ? "typing:" + e.status : e.kind);
    expect(kinds.indexOf("typing:2")).toBeGreaterThan(kinds.indexOf("typing:1"));
    expect(kinds.indexOf("message")).toBeGreaterThan(kinds.indexOf("typing:2"));
  });

  it("WeChat: cancel never overtakes an in-flight status 1 sendtyping on the wire", async () => {
    let releaseFirst!: () => void;
    let firstStarted = false;
    const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
    const h = await weixinFixture({
      onTypingFetch: async body => {
        if (body.status === 1 && !firstStarted) {
          firstStarted = true;
          await gate;
        }
      },
    });
    const msg = await h.post("wx-msg-race-1");
    const req = { runId: "wx-race", target: msg.target, replyTo: msg.eventId };
    const startP = h.manager.typing(h.scope, req, true);
    await vi.waitFor(() => expect(firstStarted).toBe(true));

    const stopP = h.manager.typing(h.scope, req, false);
    await new Promise(resolve => setTimeout(resolve, 40));
    // Status 2 must NOT have been dispatched while status 1 is still in flight.
    expect(h.events.filter(e => e.kind === "typing").map(e => e.status)).toEqual([1]);

    releaseFirst();
    await Promise.all([startP, stopP]);
    expect(h.events.filter(e => e.kind === "typing").map(e => e.status)).toEqual([1, 2]);
  });
});
