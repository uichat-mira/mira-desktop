import { Readable } from "node:stream";
import * as realSdk from "@larksuiteoapi/node-sdk";
import { createChannelManager, type ChannelInstance, type InboundMessage } from "@ui-chat-mira/pi-channel";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";
import { feishuAdapter, type FeishuAdapterOptions } from "./channel-adapter.js";
import { createBoundedHttpInstance, type LarkSdk, type LoadLarkSdk } from "./sdk.js";

const APP_ID = "cli_0123456789abcdef";
const APP_ID_2 = "cli_fedcba9876543210";
const BOT_OPEN_ID = "ou_botopen123";
const ALICE = "ou_alice001";
const BOB = "ou_bob002";
const SECRET = "appsecret-very-sensitive-do-not-leak-12345";

type ClientConfig = {
  appId: string; appSecret: string; domain: number; httpInstance: unknown; logger: Record<string, unknown>;
};

class FakeClient {
  static instances: FakeClient[] = [];
  config: ClientConfig;
  request = vi.fn(async (_opts: Record<string, unknown>): Promise<unknown> => ({
    code: 0, bot: { open_id: BOT_OPEN_ID },
  }));
  replyImpl: ((opts: Record<string, unknown>) => Promise<unknown>) | undefined;
  createImpl: ((opts: Record<string, unknown>) => Promise<unknown>) | undefined;
  replySeq = 0;
  im = {
    message: {
      reply: vi.fn(async (opts: Record<string, unknown>) => {
        if (this.replyImpl) return this.replyImpl(opts);
        this.replySeq += 1;
        return { code: 0, msg: "success", data: { message_id: "om_receipt_" + this.replySeq, chat_id: "oc_room1" } };
      }),
      create: vi.fn(async (opts: Record<string, unknown>) => {
        if (this.createImpl) return this.createImpl(opts);
        this.replySeq += 1;
        return { code: 0, msg: "success", data: { message_id: "om_receipt_" + this.replySeq, chat_id: "oc_room1" } };
      }),
    },
    image: {
      create: vi.fn(async (_opts: Record<string, unknown>) => ({ image_key: "img_uploaded_1" })),
    },
    file: {
      create: vi.fn(async (_opts: Record<string, unknown>) => ({ file_key: "file_uploaded_1" })),
    },
    messageResource: {
      get: vi.fn(async (_opts: Record<string, unknown>) => ({
        getReadableStream: () => Readable.from([Buffer.from("bytes")]), headers: {},
      })),
    },
  };
  constructor(config: ClientConfig) {
    this.config = config;
    FakeClient.instances.push(this);
  }
}

class FakeWsClient {
  static instances: FakeWsClient[] = [];
  opts: Record<string, unknown>;
  dispatcher?: { invoke(data: unknown, params?: { needCheck?: boolean }): Promise<unknown> };
  state = "connected";
  closeCalls: Array<{ force?: boolean } | undefined> = [];
  started = false;
  constructor(opts: Record<string, unknown>) {
    this.opts = opts;
    FakeWsClient.instances.push(this);
  }
  async start(params: { eventDispatcher: { invoke(data: unknown, p?: { needCheck?: boolean }): Promise<unknown> } }) {
    this.dispatcher = params.eventDispatcher as FakeWsClient["dispatcher"];
    this.started = true;
    if (this.autoReady !== false) {
      queueMicrotask(() => {
        if (!this.closeCalls.length) (this.opts.onReady as (() => void) | undefined)?.();
      });
    }
  }
  autoReady?: boolean;
  close(params?: { force?: boolean }) {
    this.closeCalls.push(params);
    this.state = "closed";
  }
  getConnectionStatus() {
    return { state: this.state };
  }
  emitReady() {
    (this.opts.onReady as (() => void) | undefined)?.();
  }
  fail(error: unknown) {
    (this.opts.onError as ((e: unknown) => void) | undefined)?.(error);
  }
  async invoke(eventType: string, event: Record<string, unknown>, header: Record<string, unknown> = {}) {
    if (!this.dispatcher) throw new Error("dispatcher not attached");
    return this.dispatcher.invoke({
      schema: "2.0",
      header: { event_id: "ev_" + Math.random().toString(36).slice(2), event_type: eventType, app_id: APP_ID, ...header },
      event,
    }, { needCheck: false });
  }
}

type HarnessOptions = {
  adapter?: Partial<FeishuAdapterOptions>;
  onMessage?: (scope: { instanceId: string }, message: InboundMessage, signal: AbortSignal) => Promise<void>;
  credential?: () => Promise<string>;
  appId?: string;
  clientClass?: unknown;
  wsClass?: unknown;
};

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  FakeClient.instances = [];
  FakeWsClient.instances = [];
});

function flush() {
  return new Promise<void>(resolve => setImmediate(resolve));
}

async function harness(opts: HarnessOptions = {}) {
  FakeClient.instances = [];
  FakeWsClient.instances = [];
  const loadSdk = vi.fn<LoadLarkSdk>(async () => ({
    ...realSdk,
    Client: opts.clientClass ?? FakeClient,
    WSClient: opts.wsClass ?? FakeWsClient,
  } as unknown as LarkSdk));
  const adapterOptions: Partial<FeishuAdapterOptions> = {
    loadSdk, statusPollMs: 60_000, connectTimeoutMs: 2000, ...(opts.adapter ?? {}),
  };
  const reports: Array<string | null> = [];
  const adapter = feishuAdapter(() => ({
    ...(adapterOptions as FeishuAdapterOptions),
    report: (code) => {
      reports.push(code);
      adapterOptions.report?.(code);
    },
  }));
  const received: InboundMessage[] = [];
  const scopes: string[] = [];
  const manager = createChannelManager({
    loadAdapter: async () => adapter,
    getCredential: opts.credential ?? (async () => SECRET),
    readState: async () => undefined,
    writeState: async () => {},
    onMessage: async (scope, message, signal) => {
      scopes.push(scope.instanceId);
      received.push(message);
      if (opts.onMessage) await opts.onMessage(scope, message, signal);
    },
  });
  const instance: ChannelInstance = {
    accountId: "1", channel: "feishu", instanceId: opts.appId ?? APP_ID,
    enabled: true, credentialRef: "cap-1", botId: opts.appId ?? APP_ID,
  };
  cleanups.push(() => manager.close());
  const lastWs = () => FakeWsClient.instances.at(-1)!;
  const lastClient = () => FakeClient.instances.at(-1)!;
  const start = async (inst: ChannelInstance = instance) => {
    const status = await manager.start(inst);
    return status;
  };
  return { manager, instance, start, loadSdk, received, scopes, reports, adapterOptions, lastWs, lastClient };
}

function textMessage(overrides: Record<string, unknown> = {}, text = "hello", senderId = ALICE) {
  return {
    message_id: "om_" + Math.random().toString(36).slice(2),
    chat_id: "oc_p2p_room",
    chat_type: "p2p",
    message_type: "text",
    content: JSON.stringify({ text }),
    sender: { sender_type: "user", sender_id: { open_id: senderId, user_id: "u1", union_id: "on_u1" } },
    ...overrides,
  };
}

function unwrapMessage(data: Record<string, unknown>) {
  return { sender: data.sender, message: data.message ?? data };
}

describe("feishu adapter connection and lifecycle", () => {
  it("never loads SDK when instance is disabled or appId invalid, and cleans stop", async () => {
    const h = await harness();
    const loadAdapter = vi.spyOn(h.manager, "status");
    expect(await h.manager.start({ ...h.instance, enabled: false })).toBe("stopped");
    expect(h.loadSdk).not.toHaveBeenCalled();
    loadAdapter.mockRestore();

    const bad = { ...h.instance, instanceId: "not-cli", botId: "not-cli" };
    expect(await h.start(bad)).toBe("failed");
    expect(h.manager.failure(bad)).toBe("configuration");
    expect(h.loadSdk).not.toHaveBeenCalled();
  });

  it("uses the official Client for token, probe and reply and refreshes auth on secret rotation", async () => {
    const appId = "cli_aabbccddeeff1122";
    let secret = "first-test-key";
    const tokens: string[] = [];
    const calls: [string, string][] = [];
    const http = {
      post: async (url: string, data: { app_secret: string }) => {
        expect(url).toContain("/auth/v3/tenant_access_token/internal");
        tokens.push(data.app_secret);
        return { code: 0, tenant_access_token: "token-" + tokens.length, expire: 7200 };
      },
      request: async ({ url, headers }: { url: string; headers: { Authorization: string } }) => {
        const path = new URL(url).pathname;
        calls.push([path, headers.Authorization]);
        if (path === "/open-apis/bot/v3/info") return { code: 0, bot: { open_id: BOT_OPEN_ID } };
        return { code: 0, data: { message_id: "om_sent" } };
      },
    };
    const h = await harness({
      appId, credential: async () => secret,
      adapter: { loadSdk: async () => ({
        ...realSdk, defaultHttpInstance: http, WSClient: FakeWsClient,
      } as unknown as LarkSdk) },
    });
    expect(await h.start()).toBe("connected");
    await h.lastWs().invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_origin" })), { app_id: appId });
    await vi.waitFor(() => expect(h.received).toHaveLength(1));
    const result = await h.manager.send(h.instance, {
      deliveryId: "real-sdk", replyTo: "om_origin", target: h.received[0].target, text: "ok",
    });
    expect(result).toMatchObject({ status: "accepted", receiptId: "om_sent" });
    await h.manager.stop(h.instance);
    secret = "next-test-key";
    expect(await h.start()).toBe("connected");
    expect(tokens).toEqual(["first-test-key", "next-test-key"]);
    expect(calls).toEqual([
      ["/open-apis/bot/v3/info", "Bearer token-1"],
      ["/open-apis/im/v1/messages/om_origin/reply", "Bearer token-1"],
      ["/open-apis/bot/v3/info", "Bearer token-2"],
    ]);
  });

  it("passes safe options to Client, EventDispatcher and WSClient and closes once", async () => {
    const h = await harness();
    expect(await h.start()).toBe("connected");
    const client = h.lastClient();
    const ws = h.lastWs();
    expect(client.config.appId).toBe(APP_ID);
    expect(client.config.appSecret).toBe(SECRET);
    expect(client.config.domain).toBe(realSdk.Domain.Feishu);
    expect(ws.opts.autoReconnect).toBe(false);
    expect(ws.opts.domain).toBe(realSdk.Domain.Feishu);
    expect(ws.opts.loggerLevel).toBe(realSdk.LoggerLevel.error);
    expect(ws.opts.appSecret).toBe(SECRET);
    expect(ws.closeCalls).toHaveLength(0);
    await h.manager.stop(h.instance);
    expect(ws.closeCalls).toEqual([{ force: true }]);
    expect(h.manager.status(h.instance)).toBe("stopped");
  });

  it("probes the platform bot identity on connection", async () => {
    const probe = await harness();
    const status = await probe.start();
    expect(status).toBe("connected");
    expect(FakeClient.instances[0].request).toHaveBeenCalledWith(
      expect.objectContaining({ method: "GET", url: "/open-apis/bot/v3/info" }),
    );
  });

  it("maps probe errors and invalid bot identity to unauthorized / forbidden / network", async () => {
    const cases: Array<{ probe?: unknown; throwProbe?: unknown; expected: "unauthorized" | "forbidden" | "network" }> = [
      { probe: { code: 10014, msg: "bad secret " + SECRET }, expected: "unauthorized" },
      { probe: { code: 514 }, expected: "unauthorized" },
      { probe: { code: 230027, msg: SECRET }, expected: "forbidden" },
      { probe: { code: 1000040350 }, expected: "forbidden" },
      { probe: { code: 0, bot: { open_id: "invalid" } }, expected: "network" },
      { throwProbe: { response: { status: 401, data: { msg: SECRET } } }, expected: "unauthorized" },
      { throwProbe: { response: { status: 403, data: { msg: SECRET } } }, expected: "forbidden" },
      { throwProbe: Object.assign(new Error("timeout " + SECRET), { code: "ECONNABORTED" }), expected: "network" },
    ];
    for (const item of cases) {
      const CustomClient = class extends FakeClient {
        constructor(config: ClientConfig) {
          super(config);
          if (item.throwProbe !== undefined) this.request.mockRejectedValue(item.throwProbe);
          else this.request.mockResolvedValue(item.probe);
        }
      };
      const report = vi.fn();
      const h = await harness({ clientClass: CustomClient, adapter: { report } });
      const result = await h.start();
      expect(["failed", "reconnecting"]).toContain(result);
      expect(h.manager.failure(h.instance)).toBe(item.expected);
      expect(h.manager.status(h.instance)).toBe(item.expected === "network" ? "reconnecting" : "failed");
      expect(JSON.stringify(h.manager.failure(h.instance))).not.toContain(SECRET);
      expect(JSON.stringify(report.mock.calls)).not.toContain(SECRET);
      expect(JSON.stringify(h.reports)).not.toContain(SECRET);
      await h.manager.stop(h.instance);
    }
  });

  it("classifies WS handshake errors without exposing secret and retries network via manager", async () => {
    const cases: Array<{ message: string; expected: string }> = [
      { message: `pullConnectConfig failed: code=514, msg=invalid ${SECRET}`, expected: "unauthorized" },
      { message: `pullConnectConfig failed: code=99991663, msg=${SECRET}`, expected: "unauthorized" },
      { message: "pullConnectConfig failed: code=230027, msg=forbidden", expected: "forbidden" },
      { message: `WebSocket connect failed and autoReconnect is disabled ${SECRET}`, expected: "network" },
    ];
    for (const item of cases) {
      const SpyWs = class extends FakeWsClient {
        constructor(opts: Record<string, unknown>) {
          super(opts);
          this.autoReady = false;
        }
        override async start(params: { eventDispatcher: never }) {
          await super.start(params);
          queueMicrotask(() => this.fail(new Error(item.message)));
        }
      };
      const h = await harness({ wsClass: SpyWs });
      await h.start();
      expect(h.manager.failure(h.instance)).toBe(item.expected);
      expect(h.manager.status(h.instance)).toBe(item.expected === "network" ? "reconnecting" : "failed");
      expect(h.lastWs().closeCalls.length).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(h.manager.failure(h.instance))).not.toContain(SECRET);
      await h.manager.stop(h.instance);
      expect(h.manager.status(h.instance)).toBe("stopped");
    }
  });

  it("reports configuration failure without loading SDK when credential cannot be read", async () => {
    const h = await harness({ credential: async () => { throw new Error("secret store " + SECRET); } });
    expect(await h.start()).toBe("failed");
    expect(h.manager.failure(h.instance)).toBe("configuration");
    expect(h.loadSdk).not.toHaveBeenCalled();
  });

  it("polls connection state when SDK autoReconnect is off and hands recovery to host", async () => {
    const h = await harness({ adapter: { statusPollMs: 20 } });
    expect(await h.start()).toBe("connected");
    const ws = h.lastWs();
    ws.state = "reconnecting";
    await vi.waitFor(() => expect(h.manager.status(h.instance)).toBe("reconnecting"));
    expect(ws.closeCalls.length).toBeGreaterThanOrEqual(1);
    await h.manager.stop(h.instance);
    expect(h.manager.status(h.instance)).toBe("stopped");
  });

  it("isolates two appIds and invalidates callbacks after stop", async () => {
    const received: string[] = [];
    const loadSdk: LoadLarkSdk = async () => ({ ...realSdk, Client: FakeClient, WSClient: FakeWsClient } as unknown as LarkSdk);
    const adapter = feishuAdapter(() => ({ loadSdk, statusPollMs: 60_000 }));
    const manager = createChannelManager({
      loadAdapter: async () => adapter,
      getCredential: async () => SECRET,
      readState: async () => undefined,
      writeState: async () => {},
      onMessage: async (scope, m) => { received.push(scope.instanceId + ":" + m.eventId); },
    });
    cleanups.push(() => manager.close());
    const inst1 = { ...baseInstance(), instanceId: APP_ID, botId: APP_ID };
    const inst2 = { ...baseInstance(), instanceId: APP_ID_2, botId: APP_ID_2 };
    await manager.start(inst1);
    await manager.start(inst2);
    expect(FakeWsClient.instances).toHaveLength(2);
    const [ws1, ws2] = FakeWsClient.instances;
    const wsFor1 = FakeWsClient.instances.find(w => w.opts.appId === APP_ID)!;
    const wsFor2 = FakeWsClient.instances.find(w => w.opts.appId === APP_ID_2)!;
    expect(ws1).not.toBe(ws2);

    await wsFor1.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_a1" })));
    await wsFor2.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_b1" })), { app_id: APP_ID_2 });
    await vi.waitFor(() => expect(received.sort()).toEqual([APP_ID + ":om_a1", APP_ID_2 + ":om_b1"].sort()));

    await manager.stop(inst1);
    expect(wsFor1.closeCalls.length).toBe(1);
    await wsFor1.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_a2" })));
    await wsFor2.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_b2" })), { app_id: APP_ID_2 });
    await flush();
    expect(received.sort()).toEqual([APP_ID + ":om_a1", APP_ID_2 + ":om_b1", APP_ID_2 + ":om_b2"].sort());
  });
});

function baseInstance(): ChannelInstance {
  return { accountId: "1", channel: "feishu", instanceId: APP_ID, enabled: true, credentialRef: "cap-1", botId: APP_ID };
}

describe("feishu inbound events", () => {
  it("preserves other mentions without confusing @_user_1 and @_user_10, and ignores self echoes", async () => {
    const h = await harness();
    expect(await h.start()).toBe("connected");
    const ws = h.lastWs();
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({}, "echo", BOT_OPEN_ID)));
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      chat_type: "group", chat_id: "oc_team",
      mentions: [
        { key: "@_user_1", id: { open_id: BOT_OPEN_ID } },
        { key: "@_user_10", id: { open_id: ALICE }, name: "Alice" },
      ],
    }, "@_user_1 请联系 @_user_10")));
    await flush();
    expect(h.received.map(m => m.text)).toEqual(["请联系 @Alice"]);
  });

  it("maps direct, group mention, topic, quote and filters non-mentions, bots and wrong app", async () => {
    const h = await harness();
    await h.start();
    const ws = h.lastWs();

    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_dm1" }, "  hello  ")));
    await vi.waitFor(() => expect(h.received).toHaveLength(1));
    expect(h.received[0]).toMatchObject({
      eventId: "om_dm1", senderId: ALICE, text: "hello", standaloneText: true,
      target: { kind: "direct", chatId: ALICE },
    });

    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_quote1", root_id: "om_root", parent_id: "om_parent",
    }, "quoted reply")));
    await vi.waitFor(() => expect(h.received).toHaveLength(2));
    expect(h.received[1].target.topicId).toBeUndefined();
    expect(h.received[1].standaloneText).toBe(false);

    // Group non-mention, mention of only another bot, self/app sender, wrong app_id.
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_g_no", chat_type: "group", chat_id: "oc_room1",
      mentions: [{ key: "@_user_9", id: { open_id: "ou_other_bot" } }],
    }, "@_user_9 hi")));
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_g_nomention", chat_type: "group", chat_id: "oc_room1",
    }, "no mention")));
    await ws.invoke("im.message.receive_v1", {
      sender: { sender_type: "app", sender_id: { open_id: ALICE } },
      message: { message_id: "om_self", chat_type: "p2p", chat_id: "oc_x", message_type: "text", content: JSON.stringify({ text: "self" }) },
    });
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_wrong_app",
    })), { app_id: APP_ID_2 });

    // Valid group mention in a topic thread, with another bot also mentioned.
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_g_ok", chat_type: "group", chat_id: "oc_room1", thread_id: "omt_topic1",
      mentions: [
        { key: "@_user_1", id: { open_id: BOT_OPEN_ID } },
        { key: "@_user_2", id: { open_id: "ou_other_bot" } },
      ],
    }, "@_user_1 你好 @_user_2")));
    await vi.waitFor(() => expect(h.received).toHaveLength(3));
    expect(h.received[2]).toMatchObject({
      eventId: "om_g_ok", senderId: ALICE, text: "你好 @_user_2", mentioned: true, standaloneText: true,
      target: { kind: "group", chatId: "oc_room1", topicId: "omt_topic1" },
    });

    // Quote reply inside a thread keeps thread_id topic and is not standalone.
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_t_quote", chat_type: "group", chat_id: "oc_room1", thread_id: "omt_topic1",
      root_id: "om_g_ok", parent_id: "om_g_ok",
      mentions: [{ key: "@_user_1", id: { open_id: BOT_OPEN_ID } }],
    }, "@_user_1 继续")));
    await vi.waitFor(() => expect(h.received).toHaveLength(4));
    expect(h.received[3]).toMatchObject({
      target: { kind: "group", chatId: "oc_room1", topicId: "omt_topic1" }, text: "继续", standaloneText: false,
    });

    // Unsupported types and empty stripped text.
    for (const [msgType, content] of [
      ["post", JSON.stringify({ title: "t", content: [] })],
      ["sticker", JSON.stringify({ file_key: "stk" })],
      ["text", JSON.stringify({ text: "@_user_1" })],
    ]) {
      await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
        chat_type: "group", chat_id: "oc_room1", message_type: msgType, content,
        mentions: [{ key: "@_user_1", id: { open_id: BOT_OPEN_ID } }],
      })));
    }
    await flush();
    expect(h.received).toHaveLength(4);

    // Redelivery of same message_id with a different header event_id still runs once.
    const redeliver = textMessage({ message_id: "om_dup", content: JSON.stringify({ text: "first" }) });
    await ws.invoke("im.message.receive_v1", unwrapMessage(redeliver), { event_id: "ev_first" });
    await vi.waitFor(() => expect(h.received).toHaveLength(5));
    await ws.invoke("im.message.receive_v1", unwrapMessage(redeliver), { event_id: "ev_second" });
    await flush();
    expect(h.received).toHaveLength(5);
  });
});

describe("feishu inbound attachments", () => {
  async function getAttachment(msgType: "image" | "file", content: Record<string, unknown>) {
    const h = await harness();
    await h.start();
    const ws = h.lastWs();
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_type: msgType, content: JSON.stringify(content),
    })));
    await vi.waitFor(() => expect(h.received).toHaveLength(1));
    const client = h.lastClient();
    expect(client.im.messageResource.get).not.toHaveBeenCalled();
    const att = h.received[0].attachments?.[0];
    expect(att).toBeDefined();
    return { att: att!, client, h };
  }

  function streamResponse(chunks: Buffer[], headers: Record<string, string> = {}) {
    const stream = Readable.from(chunks);
    return { getReadableStream: () => stream, headers, stream };
  }

  it("downloads image lazily and validates format with sharp", async () => {
    const png = await sharp({ create: { width: 3, height: 2, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
    const { att, client } = await getAttachment("image", { image_key: "img_k1" });
    client.im.messageResource.get.mockResolvedValueOnce(streamResponse([png], { "content-type": "image/png" }) as never);
    const result = await att.download(new AbortController().signal);
    expect(client.im.messageResource.get).toHaveBeenCalledTimes(1);
    expect(client.im.messageResource.get).toHaveBeenCalledWith({
      params: { type: "image" }, path: { message_id: expect.any(String), file_key: "img_k1" },
    });
    expect(result).not.toBe("attachment_failed");
    expect(result).toMatchObject({ name: "image.png", mediaType: "image/png" });
    if (typeof result !== "string") expect(Buffer.from(result.bytes).equals(png)).toBe(true);

    client.im.messageResource.get.mockResolvedValueOnce(streamResponse([Buffer.from("not an image")]) as never);
    expect(await att.download(new AbortController().signal)).toBe("attachment_failed");
  });

  it("sanitizes file names and falls back to content-disposition or file.bin", async () => {
    const { att, client } = await getAttachment("file", { file_key: "file_k1", file_name: "../../evil.pdf" });
    client.im.messageResource.get.mockResolvedValueOnce(streamResponse([Buffer.from("pdf-body")], {
      "content-type": "application/pdf", "content-disposition": 'attachment; filename="report final.pdf"',
    }) as never);
    const named = await att.download(new AbortController().signal);
    expect(named).toMatchObject({ name: "report final.pdf", mediaType: "application/pdf" });

    client.im.messageResource.get.mockResolvedValueOnce(streamResponse([Buffer.from("pdf-body")], {
      "content-disposition": 'attachment; filename="fallback.pdf"',
    }) as never);
    expect(await att.download(new AbortController().signal)).toMatchObject({ name: "fallback.pdf" });

    client.im.messageResource.get.mockResolvedValueOnce(streamResponse([Buffer.from("raw")]) as never);
    expect(await att.download(new AbortController().signal)).toMatchObject({ name: "file.bin", mediaType: "application/octet-stream" });

    const clean = await getAttachment("file", { file_key: "file_k2", file_name: "数据表.xlsx" });
    clean.client.im.messageResource.get.mockResolvedValueOnce(streamResponse([Buffer.from("x")]) as never);
    expect(await clean.att.download(new AbortController().signal)).toMatchObject({
      name: "数据表.xlsx", mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  });

  it("enforces 8 MiB cap by content-length and by streamed bytes", async () => {
    const { att, client } = await getAttachment("file", { file_key: "big", file_name: "big.bin" });
    const over = streamResponse([Buffer.from("x")], { "content-length": String(MAX_CHAT_ATTACHMENT_BYTES + 1) });
    client.im.messageResource.get.mockResolvedValueOnce(over as never);
    expect(await att.download(new AbortController().signal)).toBe("attachment_too_large");
    expect(over.stream.destroyed).toBe(true);

    const chunk = Buffer.alloc(4 * 1024 * 1024 + 100, 7);
    const streamed = streamResponse([chunk, chunk, chunk]);
    client.im.messageResource.get.mockResolvedValueOnce(streamed as never);
    expect(await att.download(new AbortController().signal)).toBe("attachment_too_large");
  });

  it("classifies JSON error bodies, HTTP errors and transport failures safely", async () => {
    const { att, client } = await getAttachment("file", { file_key: "f1", file_name: "a.txt" });
    const jsonError = (code: number) => streamResponse([Buffer.from(JSON.stringify({ code, msg: "err " + SECRET }))], {
      "content-type": "application/json; charset=utf-8",
    });
    for (const [code, expected] of [
      [230027, "attachment_forbidden"],
      [99991672, "attachment_forbidden"],
      [230011, "attachment_expired"],
      [234043, "attachment_expired"],
      [99999, "attachment_failed"],
    ] as const) {
      client.im.messageResource.get.mockResolvedValueOnce(jsonError(code) as never);
      expect(await att.download(new AbortController().signal)).toBe(expected);
    }
    client.im.messageResource.get.mockResolvedValueOnce(streamResponse([Buffer.from("{broken")], {
      "content-type": "application/json",
    }) as never);
    expect(await att.download(new AbortController().signal)).toBe("attachment_failed");

    client.im.messageResource.get.mockRejectedValueOnce({ response: { status: 403, data: { msg: SECRET } } });
    expect(await att.download(new AbortController().signal)).toBe("attachment_forbidden");
    client.im.messageResource.get.mockRejectedValueOnce({ response: { status: 404, data: {} } });
    expect(await att.download(new AbortController().signal)).toBe("attachment_expired");
    client.im.messageResource.get.mockRejectedValueOnce(new Error("network down https://example.com/?token=" + SECRET));
    expect(await att.download(new AbortController().signal)).toBe("attachment_failed");
  });
});

describe("feishu outbound delivery", () => {
  async function connected() {
    const h = await harness();
    await h.start();
    return h;
  }

  async function seedDm(h: Awaited<ReturnType<typeof harness>>) {
    const ws = h.lastWs();
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_seed_out" }, "seed")));
    await vi.waitFor(() => expect(h.received.length).toBeGreaterThanOrEqual(1));
  }

  it("replies to original event and target with deterministic uuid, or creates on unknown replyTo", async () => {
    const h = await connected();
    const ws = h.lastWs();
    const client = h.lastClient();
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_in_1" }, "hi")));
    await vi.waitFor(() => expect(h.received).toHaveLength(1));

    const target = { kind: "direct", chatId: ALICE } as const;
    const r1 = await h.manager.send(h.instance, { deliveryId: "d-1", replyTo: "om_in_1", target, text: "answer" });
    expect(r1).toEqual({ status: "accepted", receiptId: "om_receipt_1" });
    const call1 = client.im.message.reply.mock.calls[0][0] as Record<string, unknown>;
    expect(call1.path).toEqual({ message_id: "om_in_1" });
    const data1 = call1.data as Record<string, unknown>;
    expect(data1.msg_type).toBe("text");
    expect(JSON.parse(String(data1.content))).toEqual({ text: "answer" });
    expect(String(data1.uuid)).toMatch(/^[0-9a-f]{32}$/);
    expect(data1).not.toHaveProperty("reply_in_thread");

    // Redeliver/retry same deliveryId -> identical uuid for platform idempotency.
    await h.manager.send(h.instance, { deliveryId: "d-1", replyTo: "om_in_1", target, text: "answer" });
    const call2 = client.im.message.reply.mock.calls[1][0] as { data: { uuid: string } };
    expect(call2.data.uuid).toBe(data1.uuid);

    // Unknown replyTo on non-topic target falls back to create.
    const r3 = await h.manager.send(h.instance, { deliveryId: "d-3", replyTo: "om_unknown", target, text: "direct" });
    expect(r3.status).toBe("accepted");
    const c3 = client.im.message.create.mock.calls[0][0] as { params: unknown; data: Record<string, unknown> };
    expect(c3.params).toEqual({ receive_id_type: "open_id" });
    expect(c3.data.receive_id).toBe(ALICE);

    // Group proactive create uses chat_id; replyTo matching prior receipt replies to that message.
    const groupTarget = { kind: "group", chatId: "oc_room1" } as const;
    await h.manager.send(h.instance, { deliveryId: "d-4", target: groupTarget, text: "to group" });
    const c4 = client.im.message.create.mock.calls[1][0] as { params: unknown; data: Record<string, unknown> };
    expect(c4.params).toEqual({ receive_id_type: "chat_id" });
    expect(c4.data.receive_id).toBe("oc_room1");

    // Cross-target replyTo rejected before any network call.
    const replyCount = client.im.message.reply.mock.calls.length;
    const createCount = client.im.message.create.mock.calls.length;
    const mismatch = await h.manager.send(h.instance, {
      deliveryId: "d-bad", replyTo: "om_in_1", target: groupTarget, text: "wrong",
    });
    expect(mismatch).toEqual({ status: "failed", code: "reply_target_mismatch", retryable: false });
    expect(client.im.message.reply.mock.calls.length).toBe(replyCount);
    expect(client.im.message.create.mock.calls.length).toBe(createCount);
  });

  it("sends native plain_text menu cards with bounded buttons and ignores duplicate text", async () => {
    const h = await connected();
    await seedDm(h);
    const client = h.lastClient();
    const target = { kind: "direct", chatId: ALICE } as const;
    const buttons = Array.from({ length: 12 }, (_, i) => ({ label: "按钮 " + i, key: "k" + i }));
    const res = await h.manager.send(h.instance, {
      deliveryId: "menu-1", replyTo: "om_seed_out", target, text: "1. 按钮 0 (duplicate text)",
      menu: { id: "menu-alpha", title: "选择操作", detail: "详情说明", buttons },
    });
    expect(res.status).toBe("accepted");
    const sent = client.im.message.reply.mock.calls[0][0] as { data: { msg_type: string; content: string } };
    expect(sent.data.msg_type).toBe("interactive");
    const card = JSON.parse(sent.data.content);
    expect(JSON.stringify(card)).not.toContain("duplicate text");
    const rows = card.elements.filter((el: { tag: string }) => el.tag === "action");
    expect(rows.map((r: { actions: unknown[] }) => r.actions.length)).toEqual([5, 5, 2]);
    const firstButton = rows[0].actions[0];
    expect(firstButton.tag).toBe("button");
    expect(firstButton.text).toEqual({ tag: "plain_text", content: "按钮 0" });
    expect(firstButton.value).toEqual({ menuId: "menu-alpha", key: "k0" });
    expect(JSON.stringify(card)).not.toContain("lark_md");

    expect(await h.manager.send(h.instance, {
      deliveryId: "m-empty", replyTo: "om_seed_out", target, menu: { id: "m", title: "t", detail: "", buttons: [] },
    })).toMatchObject({ status: "failed", code: "invalid_menu_size" });
    expect(await h.manager.send(h.instance, {
      deliveryId: "m-31", replyTo: "om_seed_out", target,
      menu: { id: "m", title: "t", detail: "", buttons: Array.from({ length: 31 }, (_, i) => ({ label: String(i), key: "k" + i })) },
    })).toMatchObject({ status: "failed", code: "invalid_menu_size" });
    expect(client.im.message.reply).toHaveBeenCalledTimes(1);
  });

  it("uploads images and files with mapped types and revalidates before message handoff", async () => {
    const h = await connected();
    await seedDm(h);
    const client = h.lastClient();
    const target = { kind: "direct", chatId: ALICE } as const;
    const bytes = new Uint8Array(Buffer.from("file-body"));

    const img = await h.manager.send(h.instance, {
      deliveryId: "img-1", replyTo: "om_seed_out", target, attachments: [{ name: "a.png", mediaType: "image/png", bytes }],
    });
    expect(img.status).toBe("accepted");
    expect(client.im.image.create).toHaveBeenCalledWith({ data: { image_type: "message", image: expect.any(Buffer) } });
    const imgMsg = client.im.message.reply.mock.calls[0][0] as { data: { msg_type: string; content: string } };
    expect(imgMsg.data.msg_type).toBe("image");
    expect(JSON.parse(imgMsg.data.content)).toEqual({ image_key: "img_uploaded_1" });

    for (const [name, type] of [["a.docx", "doc"], ["b.xlsx", "xls"], ["c.pdf", "pdf"], ["d.mp4", "mp4"], ["e.bin", "stream"]] as const) {
      client.im.message.reply.mockClear();
      const r = await h.manager.send(h.instance, {
        deliveryId: "f-" + name, replyTo: "om_seed_out", target,
        attachments: [{ name, mediaType: "application/octet-stream", bytes }],
      });
      expect(r.status).toBe("accepted");
      const upload = client.im.file.create.mock.calls.at(-1)![0] as { data: { file_type: string; file_name: string } };
      expect(upload.data.file_type).toBe(type);
      expect(upload.data.file_name).toBe(name);
      const sent = client.im.message.reply.mock.calls[0][0] as { data: { msg_type: string } };
      expect(sent.data.msg_type).toBe("file");
    }

    // Revoked DURING upload (after session's pre-send check) -> upload finishes, message not sent.
    client.im.file.create.mockClear();
    client.im.message.reply.mockClear();
    let current = true;
    client.im.file.create.mockImplementationOnce(async () => {
      current = false;
      return { file_key: "file_uploaded_revoked" };
    });
    const revoked = await h.manager.send(h.instance, {
      deliveryId: "f-revoked", replyTo: "om_seed_out", target, isCurrent: () => current,
      attachments: [{ name: "a.pdf", mediaType: "application/pdf", bytes }],
    });
    expect(revoked).toEqual({ status: "failed", code: "revoked", retryable: false });
    expect(client.im.file.create).toHaveBeenCalledOnce();
    expect(client.im.message.reply).not.toHaveBeenCalled();

    // Upload permission failure happens before any chat message.
    client.im.image.create.mockRejectedValueOnce({ response: { status: 403, data: { code: 230027 } } });
    expect(await h.manager.send(h.instance, {
      deliveryId: "img-denied", replyTo: "om_seed_out", target,
      attachments: [{ name: "a.png", mediaType: "image/png", bytes }],
    })).toMatchObject({ status: "failed", code: "forbidden", retryable: false });
    expect(client.im.message.reply).not.toHaveBeenCalled();

    client.im.image.create.mockResolvedValueOnce(null as never);
    expect(await h.manager.send(h.instance, {
      deliveryId: "img-null", replyTo: "om_seed_out", target,
      attachments: [{ name: "a.png", mediaType: "image/png", bytes }],
    })).toMatchObject({ status: "failed", code: "upload_failed" });
  });

  it("does not send an uploaded file after connection stop during upload", async () => {
    const h = await connected();
    const client = h.lastClient();
    const gate = Promise.withResolvers<{ image_key: string }>();
    client.im.image.create.mockReturnValueOnce(gate.promise as never);
    const target = { kind: "direct", chatId: ALICE } as const;
    const pending = h.manager.send(h.instance, {
      deliveryId: "stop-during-upload", target,
      attachments: [{ name: "a.png", mediaType: "image/png", bytes: new Uint8Array([1, 2]) }],
    });
    await flush();
    await h.manager.stop(h.instance);
    gate.resolve({ image_key: "late" });
    expect(await pending).toEqual({ status: "failed", code: "disconnected", retryable: false });
    expect(client.im.message.reply).not.toHaveBeenCalled();
  });

  it("classifies platform rejection, rate limit and unknown receipts strictly", async () => {
    const h = await connected();
    await seedDm(h);
    const client = h.lastClient();
    const target = { kind: "direct", chatId: ALICE } as const;
    const send = (id: string) => h.manager.send(h.instance, { deliveryId: id, replyTo: "om_seed_out", target, text: "hi" });

    const returns: Array<[unknown, unknown]> = [
      [{ code: 230020, msg: "rate limit" }, { status: "failed", code: "rate_limited", retryable: true }],
      [{ code: 99991400 }, { status: "failed", code: "rate_limited", retryable: true }],
      [{ code: 230002 }, { status: "failed", code: "forbidden", retryable: false }],
      [{ code: 230013 }, { status: "failed", code: "forbidden", retryable: false }],
      [{ code: 230999, msg: SECRET }, { status: "failed", code: "feishu_230999", retryable: false }],
      [{ code: 0, data: {} }, { status: "unknown", code: "no_receipt" }],
      [{ code: 0, data: { message_id: "" } }, { status: "unknown", code: "no_receipt" }],
    ];
    for (const [response, expected] of returns) {
      client.replyImpl = async () => response;
      expect(await send("r")).toEqual(expected);
    }

    const throws: Array<[unknown, unknown]> = [
      [{ response: { status: 429, data: {} } }, { status: "failed", code: "rate_limited", retryable: true }],
      [{ response: { status: 401, data: { msg: SECRET } } }, { status: "failed", code: "forbidden", retryable: false }],
      [{ response: { status: 403, data: {} } }, { status: "failed", code: "forbidden", retryable: false }],
      [{ response: { status: 400, data: {} } }, { status: "failed", code: "http_400", retryable: false }],
      [{ response: { status: 500, data: { code: 1 } } }, { status: "unknown", code: "no_receipt" }],
      [{ response: { status: 502, data: "Bad Gateway" } }, { status: "unknown", code: "no_receipt" }],
      [Object.assign(new Error("timeout " + SECRET), { code: "ECONNABORTED" }), { status: "unknown", code: "no_receipt" }],
      [new Error("socket hang up"), { status: "unknown", code: "no_receipt" }],
    ];
    for (const [thrown, expected] of throws) {
      client.replyImpl = async () => { throw thrown; };
      expect(await send("t")).toEqual(expected);
    }
    client.replyImpl = undefined;
  });

  it("replies in topic threads via anchor and refuses topic send without anchor or upload fallback", async () => {
    const h = await connected();
    const ws = h.lastWs();
    const client = h.lastClient();
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_topic_msg", chat_type: "group", chat_id: "oc_room1", thread_id: "omt_t1",
      mentions: [{ key: "@_user_1", id: { open_id: BOT_OPEN_ID } }],
    }, "@_user_1 话题开始")));
    await vi.waitFor(() => expect(h.received).toHaveLength(1));

    const topicTarget = { kind: "group", chatId: "oc_room1", topicId: "omt_t1" } as const;
    const sent = await h.manager.send(h.instance, { deliveryId: "t1", target: topicTarget, text: "topic reply" });
    expect(sent.status).toBe("accepted");
    const call = client.im.message.reply.mock.calls[0][0] as { path: unknown; data: Record<string, unknown> };
    expect(call.path).toEqual({ message_id: "om_topic_msg" });
    expect(call.data.reply_in_thread).toBe(true);

    // Next proactive topic send without replyTo uses latest topic receipt as anchor.
    const next = await h.manager.send(h.instance, { deliveryId: "t2", target: topicTarget, text: "again" });
    expect(next.status).toBe("accepted");
    const call2 = client.im.message.reply.mock.calls[1][0] as { path: unknown; data: Record<string, unknown> };
    expect(call2.path).toEqual({ message_id: sent.status === "accepted" ? sent.receiptId : "" });
    expect(call2.data.reply_in_thread).toBe(true);

    // Unknown topic must fail before upload or create, never fall back to group top-level.
    const unknownTopic = { kind: "group", chatId: "oc_room1", topicId: "omt_never_seen" } as const;
    const failedTopic = await h.manager.send(h.instance, {
      deliveryId: "t3", target: unknownTopic,
      attachments: [{ name: "a.png", mediaType: "image/png", bytes: new Uint8Array([1]) }],
    });
    expect(failedTopic).toEqual({ status: "failed", code: "topic_unavailable", retryable: false });
    expect(client.im.image.create).not.toHaveBeenCalled();
    expect(client.im.message.create).not.toHaveBeenCalled();
  });
});

describe("feishu card action callbacks", () => {
  it("acks immediately, resolves cached target/topic, and deduplicates by event id", async () => {
    const gate = Promise.withResolvers<void>();
    const received: InboundMessage[] = [];
    let finished = 0;
    let block = false;
    const loadSdk: LoadLarkSdk = async () => ({ ...realSdk, Client: FakeClient, WSClient: FakeWsClient } as unknown as LarkSdk);
    const adapter = feishuAdapter(() => ({ loadSdk, statusPollMs: 60_000 }));
    const manager = createChannelManager({
      loadAdapter: async () => adapter,
      getCredential: async () => SECRET,
      readState: async () => undefined,
      writeState: async () => {},
      onMessage: async (_scope, message) => {
        received.push(message);
        if (block) await gate.promise;
        finished += 1;
      },
    });
    cleanups.push(() => manager.close());
    const inst = baseInstance();
    await manager.start(inst);
    const ws = FakeWsClient.instances.at(-1)!;
    const client = FakeClient.instances.at(-1)!;

    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({
      message_id: "om_g_seed", chat_type: "group", chat_id: "oc_room1", thread_id: "omt_t1",
      mentions: [{ key: "@_user_1", id: { open_id: BOT_OPEN_ID } }],
    }, "@_user_1 menu")));
    await ws.invoke("im.message.receive_v1", unwrapMessage(textMessage({ message_id: "om_dm_seed" }, "menu")));
    await vi.waitFor(() => expect(received).toHaveLength(2));

    const groupMenu = await manager.send(inst, {
      deliveryId: "mg", replyTo: "om_g_seed", target: { kind: "group", chatId: "oc_room1", topicId: "omt_t1" },
      menu: { id: "menu-g", title: "群菜单", detail: "", buttons: [{ label: "任务", key: "task" }] },
    });
    const dmMenu = await manager.send(inst, {
      deliveryId: "md", replyTo: "om_dm_seed", target: { kind: "direct", chatId: ALICE },
      menu: { id: "menu-d", title: "私聊菜单", detail: "", buttons: [{ label: "任务", key: "task" }] },
    });
    expect(groupMenu.status).toBe("accepted");
    expect(dmMenu.status).toBe("accepted");
    const groupCardId = groupMenu.status === "accepted" ? groupMenu.receiptId! : "";
    const dmCardId = dmMenu.status === "accepted" ? dmMenu.receiptId! : "";

    const click = (openMessageId: string, openChatId: string, operator: string, eventId: string, menuId = "menu-g", key = "task") => ({
      schema: "2.0",
      header: { event_id: eventId, event_type: "card.action.trigger", app_id: APP_ID },
      event: {
        operator: { open_id: operator, name: "Tester" },
        action: { tag: "button", value: { menuId, key } },
        context: { open_message_id: openMessageId, open_chat_id: openChatId },
      },
    });

    for (const invalid of [
      click(groupCardId, "oc_wrong", BOB, "wrong_room"),
      click(dmCardId, "oc_p2p_room", BOB, "wrong_operator", "menu-d"),
    ]) {
      expect(await ws.dispatcher!.invoke(invalid, { needCheck: false })).toEqual({});
    }
    await flush();
    expect(received).toHaveLength(2);

    block = true;
    const startMs = Date.now();
    const ack = await ws.dispatcher!.invoke(click(groupCardId, "oc_room1", BOB, "card_ev_1"), { needCheck: false });
    const elapsed = Date.now() - startMs;
    expect(ack).toEqual({});
    expect(elapsed).toBeLessThan(50);
    await flush();
    expect(finished).toBe(2); // ctx.receive for the click is still blocked on gate

    gate.resolve();
    await vi.waitFor(() => expect(received).toHaveLength(3));
    await vi.waitFor(() => expect(finished).toBe(3));
    expect(received[2]).toMatchObject({
      senderId: BOB, mentioned: true, action: { menuId: "menu-g", key: "task" },
      target: { kind: "group", chatId: "oc_room1", topicId: "omt_t1" },
    });
    expect(received[2].eventId).toBe("card:card_ev_1");
    block = false;

    // Redelivered callback frame with same event_id ignored.
    await ws.dispatcher!.invoke(click(groupCardId, "oc_room1", BOB, "card_ev_1"), { needCheck: false });
    await flush();
    expect(received).toHaveLength(3);

    // Direct card click uses operator open_id as chatId.
    await ws.dispatcher!.invoke(click(dmCardId, "oc_p2p_room", ALICE, "card_ev_2", "menu-d"), { needCheck: false });
    await vi.waitFor(() => expect(received).toHaveLength(4));
    expect(received[3]).toMatchObject({
      senderId: ALICE, mentioned: false, action: { menuId: "menu-d", key: "task" },
      target: { kind: "direct", chatId: ALICE },
    });

    // Reply to the click goes under the clicked card message.
    const replyToClick = await manager.send(inst, {
      deliveryId: "reply-card", replyTo: received[2].eventId, target: received[2].target, text: "menu result",
    });
    expect(replyToClick.status).toBe("accepted");
    const replyArgs = client.im.message.reply.mock.calls.at(-1)![0] as { path: { message_id: string } };
    expect(replyArgs.path.message_id).toBe(groupCardId);

    // Malformed or unknown-chat clicks never reach ctx.receive.
    const before = received.length;
    const unknownChat = click("om_unknown_card", "oc_unknown_room", BOB, "card_ev_bad1");
    const badValue = click(groupCardId, "oc_room1", BOB, "card_ev_bad2");
    (badValue.event.action as Record<string, unknown>).value = { menuId: "" };
    const wrongTag = click(groupCardId, "oc_room1", BOB, "card_ev_bad3");
    (wrongTag.event.action as Record<string, unknown>).tag = "select_static";
    const noOperator = click(groupCardId, "oc_room1", BOB, "card_ev_bad4");
    delete (noOperator.event as Record<string, unknown>).operator;
    for (const frame of [unknownChat, badValue, wrongTag, noOperator]) {
      expect(await ws.dispatcher!.invoke(frame, { needCheck: false })).toEqual({});
    }
    await flush();
    expect(received).toHaveLength(before);
  });
});

describe("bounded http instance wrapper", () => {
  it("adds bounded timeout and signal without mutating shared SDK base instance", async () => {
    const calls: unknown[] = [];
    const base = {
      request: vi.fn(async (opts: unknown) => { calls.push(opts); return { ok: true }; }),
      get: vi.fn(async (...args: unknown[]) => { calls.push(args); return { ok: true }; }),
      post: vi.fn(async (...args: unknown[]) => { calls.push(args); return { ok: true }; }),
    };
    const bounded = createBoundedHttpInstance(base as never, 5000);
    await bounded.request({ url: "https://example.test", method: "POST", timeout: 60_000 });
    const reqArg = calls[0] as { timeout: number; signal: AbortSignal; url: string };
    expect(reqArg.timeout).toBe(5000);
    expect(reqArg.signal).toBeInstanceOf(AbortSignal);
    const external = new AbortController();
    await bounded.post("https://example.test", { a: 1 }, { signal: external.signal } as never);
    const postOpts = (calls[1] as unknown[])[2] as { signal: AbortSignal };
    expect(postOpts.signal).toBe(external.signal);
    expect("timeout" in base).toBe(false);
  });
});
