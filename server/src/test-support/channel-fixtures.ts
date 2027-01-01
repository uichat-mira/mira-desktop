import { EventEmitter } from "node:events";
import * as realLarkSdk from "@larksuiteoapi/node-sdk";
import { vi } from "vitest";
import {
  createChannelManager, type ChannelInstance, type ChannelScope, type InboundMessage,
} from "@ui-chat-mira/pi-channel";
import type { WSClient } from "@wecom/aibot-node-sdk";
import { createFakeQqServer, waitForValue } from "@/test-support/fake-qq-server.js";
import { createQqInstanceState, qqAdapter } from "@/integrations/qq/channel-adapter.js";
import { feishuAdapter } from "@/integrations/feishu/channel-adapter.js";
import { wecomAdapter } from "@/integrations/wecom/channel-adapter.js";
import { weixinAdapter } from "@/integrations/weixin/channel-adapter.js";
import type { LarkSdk } from "@/integrations/feishu/sdk.js";

/**
 * Shared per-channel fixtures for presentation and typing probes. Each factory
 * returns a started manager plus platform-specific spies and a cleanup hook, so
 * every probe sees the same wiring and only differs in what it asserts.
 */

export async function qqFixture(options: { appId?: string; secret?: string } = {}) {
  const appId = options.appId ?? "qq-fixture-app";
  const secret = options.secret ?? "qq-fixture-secret";
  const server = await createFakeQqServer();
  server.addApp(appId, secret);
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
  expectStarted(await manager.start(instance));
  const app = () => server.apps.get(appId)!;
  return {
    manager, scope, instance, server, state, received, appId, secret,
    sends: () => app().sends,
    typings: () => app().typings,
    app: () => app(),
    post: (id: string, userId: string, content: string) => {
      server.dispatch(appId, "C2C_MESSAGE_CREATE", server.c2cMessage(appId, { id, userId, content }));
    },
    /** Resolves after the adapter recorded one inbound message. */
    waitForInbound: (count = 1) => waitForValue(() => received.length >= count, { label: "qq inbound" }),
    cleanup: () => server.close(),
  };
}

export async function feishuFixture() {
  const APP_ID = "cli_0123456789abcdef";
  const BOT_OPEN_ID = "ou_bottyping";
  const ALICE = "ou_fs_alice";
  const instances: any[] = [];
  let reactionSeq = 0;
  class FakeClient {
    config: unknown;
    replyMock = vi.fn(async () => ({ code: 0, data: { message_id: "om_sent_1" } }));
    createMsgMock = vi.fn(async () => ({ code: 0, data: { message_id: "om_sent_c" } }));
    updateMock = vi.fn(async () => ({ code: 0, data: { message_id: "om_sent_1" } }));
    reactionCreate = vi.fn(async () => ({ code: 0, data: { reaction_id: "reaction-" + (++reactionSeq) } }));
    reactionDelete = vi.fn(async () => ({ code: 0 }));
    im: Record<string, any>;
    constructor(config: unknown) {
      this.config = config;
      instances.push(this);
      this.im = {
        message: { reply: this.replyMock, create: this.createMsgMock, patch: this.updateMock },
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
  expectStarted(await manager.start(instance));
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
  return { manager, scope, instance, post, instances, received, client: () => instances[0], cleanup: () => manager.close() };
}

export async function wecomFixture(options: { typingRefreshMs?: number; typingMaxStreamMs?: number } = {}) {
  const receipt = { headers: { req_id: "ack-1" }, errcode: 0 };
  const streamCalls: Array<{ frame: any; streamId: string; content: string; finish: boolean }> = [];
  const sent: Array<{ kind: string; chatId?: string; body: Record<string, unknown> }> = [];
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
      } else {
        sent.push({ kind: "reply", body });
      }
      return receipt;
    }),
    sendMessage: vi.fn(async (chatId: string, body: Record<string, unknown>) => {
      sent.push({ kind: "send", chatId, body });
      return receipt;
    }),
    replyMedia: vi.fn(async () => receipt),
    uploadMedia: vi.fn(async () => ({ media_id: "media-1" })),
  });
  const received: InboundMessage[] = [];
  let releaseReceive: (() => void) | undefined;
  const reports: Array<string | null> = [];
  const adapter = wecomAdapter(() => ({
    client: async () => socket as unknown as WSClient, mentionName: "bot", replyMode: "stream",
    authenticated() {}, report(code) { reports.push(code); },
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
      // Mirror the real WeCom host: ctx.receive stays open until the answer is sent.
      return new Promise<void>(resolve => { releaseReceive = resolve; });
    },
  });
  expectStarted(await manager.start(instance));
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
  return {
    manager, scope, instance, socket, streamCalls, sent, post, reports,
    release: () => releaseReceive?.(),
    cleanup: async () => { releaseReceive?.(); await manager.close(); },
  };
}

export async function weixinFixture(opts: {
  onTypingFetch?: (body: Record<string, unknown>) => Promise<void>;
  /** Long-poll window the fake platform honors while idle. Default keeps tests fast. */
  longPollMs?: number;
} = {}) {
  const peer = "wx-peer-typing-1";
  const kv = new Map<string, string>();
  const events: Array<{ kind: string; status?: number; order: number; body?: Record<string, unknown> }> = [];
  const sentItems: Array<{ text?: string; type: number; fileName?: string }> = [];
  let getupdatesCalls = 0;
  const reports: Array<string | null> = [];
  let order = 0;
  const pendingMessages: Record<string, unknown>[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/c2c/upload") {
      return new Response("", { status: 200, headers: { "x-encrypted-param": "encrypted-fixture" } });
    }
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    if (url.pathname === "/ilink/bot/getupdates") {
      getupdatesCalls += 1;
      const msgs = pendingMessages.splice(0);
      if (!msgs.length) await new Promise(resolve => setTimeout(resolve, opts.longPollMs ?? 20));
      order += 1;
      return new Response(JSON.stringify({ ret: 0, msgs, get_updates_buf: "cursor-" + order, longpolling_timeout_ms: 1000 }), { status: 200 });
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
    if (url.pathname === "/ilink/bot/getuploadurl") {
      return new Response(JSON.stringify({
        ret: 0,
        upload_full_url: "https://novac2c.cdn.weixin.qq.com/c2c/upload?encrypted_query_param=fixture",
      }), { status: 200 });
    }
    if (url.pathname === "/ilink/bot/sendmessage") {
      events.push({ kind: "message", order: ++order });
      const msg = body.msg as { item_list?: Array<{ type: number; text_item?: { text?: string }; file_item?: { file_name?: string } }> } | undefined;
      for (const item of msg?.item_list ?? []) {
        sentItems.push({ type: item.type, text: item.text_item?.text, fileName: item.file_item?.file_name });
      }
      return new Response(JSON.stringify({ ret: 0, message_id: "wx-msg-out-" + order }), { status: 200 });
    }
    throw new Error("unexpected url " + url);
  };
  const recordedEvents = new Set<string>();
  const adapter = weixinAdapter(() => ({
    request: fakeFetch, peer, origin: "https://ilinkai.weixin.qq.com",
    binding: () => "binding-wx-1",
    recorded: eventId => recordedEvents.has(eventId), ignore() {}, expire() {}, ready() {}, report(code) { reports.push(code); },
  }));
  const received: InboundMessage[] = [];
  const instance: ChannelInstance = {
    accountId: "3", channel: "weixin", instanceId: "wx-bot-1", botId: "wx-bot-1", enabled: true, credentialRef: "c",
  };
  const scope: ChannelScope = { accountId: "3", channel: "weixin", instanceId: "wx-bot-1" };
  const manager = createChannelManager({
    loadAdapter: async () => adapter, getCredential: async () => "wx-bot-token",
    readState: async (_scope, key) => kv.get(key),
    writeState: async (_scope, key, value) => { if (value === null) kv.delete(key); else kv.set(key, value); },
    onMessage: async (_s, message) => { received.push(message); recordedEvents.add(message.eventId); },
  });
  expectStarted(await manager.start(instance));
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
  return {
    manager, scope, instance, post, events, kv, peer, sentItems, reports, received,
    getupdatesCalls: () => getupdatesCalls,
    cleanup: () => manager.close(),
  };
}

function expectStarted(status: string) {
  if (status !== "connected") throw new Error("fixture channel did not connect: " + status);
}
