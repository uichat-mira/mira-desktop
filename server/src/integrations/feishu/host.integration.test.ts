import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import * as realSdk from "@larksuiteoapi/node-sdk";
import type { ChannelScope } from "@ui-chat-mira/pi-channel";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agentRunStore, configureAgentRunPersistence } from "@/agent/run-store.js";
import { hasActiveDurableChat, readDurableChatRun } from "@/agent/durable-runtime/chat-transport.js";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { createLocalLoginAccessToken, getAuthUserFromRequest, initializeAuthDatabase } from "@/db/auth.db.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db.js";
import { initializeModelConfigDatabase } from "@/db/model-config.db.js";
import { initializeRoleDatabase } from "@/db/role.db.js";
import { initializeThreadDatabase } from "@/db/thread.db.js";
import { agentRunRepository } from "@/db/repositories/agent-run.repository.js";
import {
  integrationCapabilitiesRepository, integrationInstancesRepository, userRepository,
} from "@/db/repositories/index.js";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime.js";
import integrationsRoute from "@/routes/integrations/index.js";
import { wecomSettingsRepository } from "@/db/repositories/wecom-settings.repository.js";
import { threadService } from "@/services/thread.service.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { fixtureMainModel } from "@/test-support/language-model-fixture.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { initializeChannelTables, listBindings, resolveBinding } from "../pi-channel/bindings.js";
import { inboundEvent } from "../pi-channel/inbox.js";
import { installPiChannels } from "../pi-channel/routes.js";
import { installFeishuBots } from "./bots.js";
import { installWecomRobots } from "../wecom/smart-robot.js";
import type { LarkSdk, LoadLarkSdk } from "./sdk.js";

const testUploads = vi.hoisted(() => {
  const previous = process.env.UI_CHAT_ATTACHMENTS_DIR;
  const folder = process.cwd() + "/../.test-artifact/feishu/uploads-" + crypto.randomUUID();
  process.env.UI_CHAT_ATTACHMENTS_DIR = folder;
  return { previous, folder };
});

const root = createTimestampedTestArtifactPath("feishu", "host-integration");
const SECRET = "feishu-app-secret-super-sensitive-987654321";
const APP_LIFECYCLE = "cli_0123456789abcdef";
const APP_DM = "cli_1111222233334444";
const APP_GROUP = "cli_2222333344445555";
const APP_MENU = "cli_3333444455556666";
const APP_APPROVAL = "cli_4444555566667777";
const OWNER_OPEN = "ou_ownerfeishu001";
const ALICE = "ou_alicefeishu01";
const BOB = "ou_bobfeishu001";
const STRANGER = "ou_strangerfeishu1";

const botOpenIdFor = (appId: string) => "ou_bot_" + appId.slice(4);
const chatForOpenId = (openId: string) => "oc_p2p_" + openId.slice(3);
const inboundChats = new Map<string, string>();
const outboundChats = new Map<string, string>();

type SentRecord = {
  via: "reply" | "create";
  messageId: string;
  chatId: string;
  msgType: string;
  data: Record<string, unknown>;
  path?: { message_id: string };
  params?: Record<string, unknown>;
};

class FakeClient {
  static instances: FakeClient[] = [];
  static probeResponses = new Map<string, unknown>();
  config: { appId: string; appSecret: string; domain: number };
  sent: SentRecord[] = [];
  seq = 0;

  constructor(config: { appId: string; appSecret: string; domain: number }) {
    this.config = config;
    FakeClient.instances.push(this);
  }

  request = vi.fn(async (_opts: Record<string, unknown>): Promise<unknown> => {
    if (FakeClient.probeResponses.has(this.config.appId)) return FakeClient.probeResponses.get(this.config.appId);
    return { code: 0, bot: { open_id: botOpenIdFor(this.config.appId) } };
  });

  im = {
    message: {
      reply: vi.fn(async (opts: { path: { message_id: string }; data: Record<string, unknown> }) => {
        const anchor = opts.path.message_id;
        const chatId = inboundChats.get(anchor) ?? outboundChats.get(anchor) ?? "oc_fallback";
        const messageId = "om_out_" + this.config.appId.slice(-4) + "_" + (++this.seq);
        outboundChats.set(messageId, chatId);
        this.sent.push({ via: "reply", messageId, chatId, msgType: String(opts.data.msg_type), data: opts.data, path: opts.path });
        return { code: 0, msg: "success", data: { message_id: messageId, chat_id: chatId } };
      }),
      create: vi.fn(async (opts: { params: { receive_id_type: string }; data: Record<string, unknown> }) => {
        const receiveId = String(opts.data.receive_id);
        const chatId = opts.params.receive_id_type === "open_id" ? chatForOpenId(receiveId) : receiveId;
        const messageId = "om_out_" + this.config.appId.slice(-4) + "_" + (++this.seq);
        outboundChats.set(messageId, chatId);
        this.sent.push({ via: "create", messageId, chatId, msgType: String(opts.data.msg_type), data: opts.data, params: opts.params });
        return { code: 0, msg: "success", data: { message_id: messageId, chat_id: chatId } };
      }),
    },
    image: {
      create: vi.fn(async () => ({ image_key: "img_uploaded_key" })),
    },
    file: {
      create: vi.fn(async () => ({ file_key: "file_uploaded_key" })),
    },
    messageResource: {
      get: vi.fn(async (opts: { path: { message_id: string; file_key: string }; params: { type: string } }) => ({
        getReadableStream: () => Readable.from([Buffer.from("downloaded body for " + opts.path.file_key)]),
        headers: { "content-type": "text/plain" },
      })),
    },
  };
}

class FakeWsClient {
  static instances: FakeWsClient[] = [];
  opts: Record<string, unknown> & { appId: string };
  appId: string;
  dispatcher?: { invoke(data: unknown, params?: { needCheck?: boolean }): Promise<unknown> };
  state = "connected";
  closeCalls: Array<{ force?: boolean } | undefined> = [];

  constructor(opts: Record<string, unknown>) {
    this.opts = opts as FakeWsClient["opts"];
    this.appId = String(opts.appId);
    FakeWsClient.instances.push(this);
  }

  async start(params: { eventDispatcher: { invoke(data: unknown, p?: { needCheck?: boolean }): Promise<unknown> } }) {
    this.dispatcher = params.eventDispatcher as FakeWsClient["dispatcher"];
    queueMicrotask(() => {
      if (!this.closeCalls.length) (this.opts.onReady as (() => void) | undefined)?.();
    });
  }

  close(params?: { force?: boolean }) {
    this.closeCalls.push(params);
    this.state = "closed";
  }

  getConnectionStatus() {
    return { state: this.state };
  }

  async emit(eventType: string, event: Record<string, unknown>, headerExtra: Record<string, unknown> = {}) {
    if (!this.dispatcher) throw new Error("dispatcher not attached");
    return this.dispatcher.invoke({
      schema: "2.0",
      header: {
        event_id: "ev_" + crypto.randomUUID(), event_type: eventType, app_id: this.appId,
        create_time: String(Date.now()), tenant_key: "tenant_fixture", ...headerExtra,
      },
      event,
    }, { needCheck: false });
  }

  async emitMessage(input: {
    messageId: string; senderId: string; chatId?: string; chatType?: "p2p" | "group";
    text?: string; messageType?: "text" | "image" | "file"; content?: Record<string, unknown>;
    mentions?: Array<{ key: string; openId: string }>; threadId?: string; rootId?: string; parentId?: string;
    senderType?: string; appId?: string;
  }) {
    const chatType = input.chatType ?? "p2p";
    const chatId = input.chatId ?? (chatType === "p2p" ? chatForOpenId(input.senderId) : "oc_default_group");
    inboundChats.set(input.messageId, chatId);
    return this.emit("im.message.receive_v1", {
      sender: { sender_type: input.senderType ?? "user", sender_id: { open_id: input.senderId, user_id: "u_fixture", union_id: "on_fixture" } },
      message: {
        message_id: input.messageId,
        chat_id: chatId,
        chat_type: chatType,
        message_type: input.messageType ?? "text",
        content: JSON.stringify(input.content ?? { text: input.text ?? "" }),
        ...(input.threadId ? { thread_id: input.threadId } : {}),
        ...(input.rootId ? { root_id: input.rootId } : {}),
        ...(input.parentId ? { parent_id: input.parentId } : {}),
        ...(input.mentions ? {
          mentions: input.mentions.map(m => ({
            key: m.key, id: { open_id: m.openId, union_id: "on_m", user_id: "u_m" }, name: "Bot", tenant_key: "tenant_fixture",
          })),
        } : {}),
      },
    }, input.appId ? { app_id: input.appId } : {});
  }

  async click(input: { cardMessageId: string; chatId: string; operator: string; menuId: string; key: string; eventId: string }) {
    return this.emit("card.action.trigger", {
      operator: { open_id: input.operator, name: "Tester" },
      action: { tag: "button", value: { menuId: input.menuId, key: input.key } },
      context: { open_message_id: input.cardMessageId, open_chat_id: input.chatId },
    }, { event_id: input.eventId });
  }
}

const modelCalls: string[] = [];
const toolPlan: Array<{ name: string; args: Record<string, unknown> }> = [];
const model = http.createServer((req, res) => {
  let raw = "";
  req.on("data", chunk => raw += chunk);
  req.on("end", () => {
    const body = JSON.parse(raw);
    modelCalls.push(raw);
    const packet = (delta: unknown, finish_reason: string | null) => res.write("data: " + JSON.stringify({
      id: "local", object: "chat.completion.chunk", created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const next = toolPlan.shift();
    if (next) {
      packet({ role: "assistant", tool_calls: [{
        index: 0, id: "call-" + modelCalls.length, type: "function",
        function: { name: next.name, arguments: JSON.stringify(next.args) },
      }] }, null);
      packet({}, "tool_calls");
    } else {
      packet({ role: "assistant", content: "Local answer" }, null);
      packet({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
});

let userId: number;
let workspaceId: string;
let app: ReturnType<typeof Fastify>;
let ownerHeaders: Record<string, string>;
let secondUserHeaders: Record<string, string>;
let loadSdkMock: ReturnType<typeof vi.fn<LoadLarkSdk>>;

const scopeOf = (appId: string): ChannelScope => ({ channel: "feishu", instanceId: appId, accountId: String(userId) });
const inbox = (appId: string, eventId: string) => inboundEvent(userId, scopeOf(appId), eventId).read();
const clientOf = (appId: string) => FakeClient.instances.filter(c => c.config.appId === appId).at(-1)!;
const wsOf = (appId: string) => FakeWsClient.instances.filter(w => w.opts.appId === appId && !w.closeCalls.length).at(-1)!;
const settle = (ms = 80) => new Promise<void>(resolve => setTimeout(resolve, ms));
const history = (threadId: string) => threadService.getMessages(threadId, userId);
const mentionsBot = (appId: string, key = "@_user_1") => [{ key, openId: botOpenIdFor(appId) }];

async function waitInbox(appId: string, eventId: string, outcome?: string) {
  if (outcome) {
    await vi.waitFor(() => expect(inbox(appId, eventId)?.outcome).toBe(outcome), { timeout: 8000, interval: 20 });
  } else {
    await vi.waitFor(() => expect(inbox(appId, eventId)).toBeDefined(), { timeout: 8000, interval: 20 });
  }
  return inbox(appId, eventId)!;
}

async function waitSubmitted(appId: string, eventId: string) {
  const receipt = await waitInbox(appId, eventId, "submitted");
  expect(receipt.runId).toBeTruthy();
  await vi.waitFor(() => {
    expect(agentRunRepository.get(receipt.runId!)?.status).toBe("completed");
    expect(hasActiveDurableChat(receipt.threadId!, userId)).toBe(false);
  }, { timeout: 10000, interval: 25 });
  return receipt;
}

function textSends(client: FakeClient) {
  return client.sent.filter(s => s.msgType === "text").map(s => ({
    via: s.via, messageId: s.messageId, pathMessageId: s.path?.message_id, chatId: s.chatId,
    receiveId: s.data.receive_id as string | undefined, replyInThread: s.data.reply_in_thread as boolean | undefined,
    text: (JSON.parse(s.data.content as string) as { text: string }).text, uuid: s.data.uuid as string,
  }));
}

function cardOf(sent: SentRecord) {
  expect(sent.msgType).toBe("interactive");
  return JSON.parse(String(sent.data.content)) as {
    header: { title: { content: string } };
    elements: Array<{
      tag: string; text?: { content: string };
      actions?: Array<{ text: { content: string }; value: { menuId: string; key: string } }>;
    }>;
  };
}

const buttonsOf = (card: ReturnType<typeof cardOf>) =>
  card.elements.filter(e => e.tag === "action").flatMap(e => (e.actions ?? []).map(a => ({
    label: a.text.content, menuId: a.value.menuId, key: a.value.key,
  })));

const interactiveCards = (client: FakeClient) => client.sent.filter(s => s.msgType === "interactive");

async function createFeishuBot(appId: string, configExtra: Record<string, unknown> = {}) {
  const instanceRes = await app.inject({
    method: "POST", url: "/integrations/instances", headers: ownerHeaders,
    payload: { provider: "lark", name: "tenant-" + appId, enabled: true },
  });
  expect(instanceRes.statusCode).toBe(200);
  const instance = instanceRes.json().data.instance as { id: string };
  const capRes = await app.inject({
    method: "POST", url: "/integrations/capabilities", headers: ownerHeaders,
    payload: {
      instanceId: instance.id, provider: "lark", type: "lark.bot", name: "bot-" + appId, enabled: true,
      config: { appId, appSecret: SECRET, ...configExtra },
    },
  });
  expect(capRes.statusCode).toBe(200);
  const capability = capRes.json().data.capability as { id: string; knowledgeBaseId: string | null; config: Record<string, unknown> };
  return { instance, capability };
}

async function startBot(id: string) {
  const res = await app.inject({ method: "POST", url: `/integrations/capabilities/${id}/start`, headers: ownerHeaders });
  expect(res.statusCode).toBe(200);
  return res.json().data as {
    enabled: boolean; status: string; botId: string; hasSecret: boolean;
    lastError: string | null; lastConnectedAt: string | null;
  };
}

async function stopBot(id: string) {
  const res = await app.inject({ method: "POST", url: `/integrations/capabilities/${id}/stop`, headers: ownerHeaders });
  expect(res.statusCode).toBe(200);
  return res.json().data as { status: string };
}

beforeAll(async () => {
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("DATABASE_URL", "file:" + path.join(root, "feishu.sqlite"));
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", crypto.randomUUID());
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  initializeChannelTables();
  initializeHarnessRuntime();
  configureAgentRunPersistence({
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
    complete: agentRunRepository.complete.bind(agentRunRepository),
  });

  const owner = userRepository.create({ username: "feishu-owner", passwordHash: "hash", role: "user", isActive: true });
  const second = userRepository.create({ username: "feishu-second", passwordHash: "hash", role: "user", isActive: true });
  userId = owner.id;
  ownerHeaders = { authorization: "Bearer " + createLocalLoginAccessToken(owner) };
  secondUserHeaders = { authorization: "Bearer " + createLocalLoginAccessToken(second) };
  workspaceId = threadService.createChatWorkspace({ userId, name: "Feishu local workspace", rootPath: root }).id;

  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  fixtureMainModel(userId, "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1", "gpt-4o");

  app = Fastify();
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async request => {
    request.authUser = getAuthUserFromRequest(request) ?? undefined;
    if (request.headers["x-test-remote"] === "remoteDevice") Object.assign(request, { remoteDevice: {} });
    if (request.headers["x-test-remote"] === "cloudRemoteCaller") Object.assign(request, { cloudRemoteCaller: {} });
  });
  installPiChannels(app);
  installWecomRobots(app);
  loadSdkMock = vi.fn<LoadLarkSdk>(async () => ({
    ...realSdk, Client: FakeClient, WSClient: FakeWsClient,
  } as unknown as LarkSdk));
  installFeishuBots(app, loadSdkMock);
  await app.register(integrationsRoute);
  await app.ready();
}, 30000);

afterAll(async () => {
  if (app) await app.close();
  model.closeAllConnections();
  if (model.listening) await new Promise<void>(resolve => model.close(() => resolve()));
  configureAgentRunPersistence(undefined);
  agentRunStore.clear();
  resetHarnessRuntime();
  resetDatabaseClients();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(testUploads.folder, { recursive: true, force: true });
  if (testUploads.previous === undefined) delete process.env.UI_CHAT_ATTACHMENTS_DIR;
  else process.env.UI_CHAT_ATTACHMENTS_DIR = testUploads.previous;
});

describe("Feishu MPC-13 host integration", () => {
  it("manages credentials, routes, guards and lifecycle without leaking secrets or keeping old sockets", async () => {
    expect(loadSdkMock).not.toHaveBeenCalled();
    const providers = await app.inject({ method: "GET", url: "/integrations/providers", headers: ownerHeaders });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().data.providers.find((p: { code: string }) => p.code === "lark"))
      .toMatchObject({ enabled: true, implemented: true });
    expect((await app.inject({ method: "GET", url: "/integrations/providers" })).statusCode).toBe(401);

    const { instance, capability } = await createFeishuBot(APP_LIFECYCLE);
    expect(capability.knowledgeBaseId).toBeNull();
    expect(capability.config.appSecret).toBeUndefined();
    expect(capability.config.appId).toBe(APP_LIFECYCLE);

    // Mismatched provider/type pair is rejected.
    const wecomInstance = await app.inject({
      method: "POST", url: "/integrations/instances", headers: ownerHeaders,
      payload: { provider: "wecom", name: "not-feishu", enabled: true },
    });
    const badType = await app.inject({
      method: "POST", url: "/integrations/capabilities", headers: ownerHeaders,
      payload: {
        instanceId: wecomInstance.json().data.instance.id, provider: "wecom", type: "lark.bot",
        config: { appId: APP_LIFECYCLE, appSecret: SECRET },
      },
    });
    expect(badType.statusCode).toBe(400);
    expect(JSON.stringify(badType.json())).not.toContain(SECRET);

    // Secret is encrypted at rest and redacted from every route projection.
    const rawRow = getSqlite().prepare("SELECT config_json_encrypted AS enc FROM integration_capabilities WHERE id=?")
      .get(capability.id) as { enc: string };
    expect(rawRow.enc).toBeTruthy();
    expect(rawRow.enc).not.toContain(SECRET);
    expect(integrationCapabilitiesRepository.getById(capability.id)!.config.appSecret).toBe(SECRET);
    for (const url of [
      `/integrations/capabilities?provider=lark`, `/integrations/capabilities?instanceId=${instance.id}`,
      `/integrations/instances?provider=lark&includeCapabilities=true`,
    ]) {
      const res = await app.inject({ method: "GET", url, headers: ownerHeaders });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain(SECRET);
    }
    expect(loadSdkMock).not.toHaveBeenCalled();

    // Local account guards on start / status / stop.
    for (const [method, url] of [
      ["POST", `/integrations/capabilities/${capability.id}/start`],
      ["GET", `/integrations/capabilities/${capability.id}/status`],
      ["POST", `/integrations/capabilities/${capability.id}/stop`],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
      for (const remote of ["remoteDevice", "cloudRemoteCaller"]) {
        const res = await app.inject({ method, url, headers: { ...ownerHeaders, "x-test-remote": remote } });
        expect(res.statusCode).toBe(403);
        expect(res.body).not.toContain(SECRET);
      }
    }
    expect(loadSdkMock).not.toHaveBeenCalled();

    const started = await startBot(capability.id);
    expect(started).toMatchObject({ enabled: true, status: "connected", botId: APP_LIFECYCLE, hasSecret: true, lastError: null });
    expect(typeof started.lastConnectedAt).toBe("string");
    expect(loadSdkMock).toHaveBeenCalledTimes(1);
    const ws1 = wsOf(APP_LIFECYCLE);
    expect(ws1.opts).toMatchObject({ domain: realSdk.Domain.Feishu, autoReconnect: false });
    expect(JSON.stringify((await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders })).json())).not.toContain(SECRET);

    // Another local account cannot start or stop this live bot.
    expect((await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/start`, headers: secondUserHeaders })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/stop`, headers: secondUserHeaders })).statusCode).toBe(403);
    expect(ws1.closeCalls).toHaveLength(0);

    // Duplicate App ID in a second capability cannot open a second live socket.
    const duplicate = await createFeishuBot(APP_LIFECYCLE);
    const dupStart = await app.inject({ method: "POST", url: `/integrations/capabilities/${duplicate.capability.id}/start`, headers: ownerHeaders });
    expect(dupStart.statusCode).toBe(403);
    expect(dupStart.body).not.toContain(SECRET);
    expect(FakeWsClient.instances.filter(w => w.opts.appId === APP_LIFECYCLE && !w.closeCalls.length)).toHaveLength(1);
    expect((await app.inject({ method: "DELETE", url: `/integrations/capabilities/${duplicate.capability.id}`, headers: ownerHeaders })).statusCode).toBe(200);
    expect(ws1.closeCalls).toHaveLength(0);

    // Bind owner DM so we can prove stale callbacks after config PATCH never reach host.
    const staleThread = threadService.createThread({ userId, title: "lifecycle stale check", workspaceId }).id;
    const bindRes = await app.inject({
      method: "PUT", url: "/integrations/pi-channel/bindings", headers: ownerHeaders,
      payload: { channel: "feishu", instanceId: APP_LIFECYCLE, kind: "direct", chatId: OWNER_OPEN, senderId: OWNER_OPEN, threadId: staleThread, asOwner: true },
    });
    expect(bindRes.statusCode).toBe(200);
    expect(bindRes.json().data.audience).toBe("owner");

    // Changing region with explicit credentials closes ws1 and moves status to idle.
    const patch1 = await app.inject({
      method: "PATCH", url: `/integrations/capabilities/${capability.id}`, headers: ownerHeaders,
      payload: { config: { domain: "lark", appSecret: SECRET } },
    });
    expect(patch1.statusCode).toBe(200);
    expect(patch1.json().data.capability.config.appSecret).toBeUndefined();
    expect(JSON.stringify(patch1.json())).not.toContain(SECRET);
    expect(integrationCapabilitiesRepository.getById(capability.id)!.config).toMatchObject({ appSecret: SECRET, domain: "lark" });
    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect((await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders })).json().data.status).toBe("idle");

    const beforeStale = modelCalls.length;
    await ws1.emitMessage({ messageId: "om_stale_after_patch", senderId: OWNER_OPEN, text: "should never run" });
    await settle();
    expect(inbox(APP_LIFECYCLE, "om_stale_after_patch")).toBeUndefined();
    expect(modelCalls.length).toBe(beforeStale);
    expect(history(staleThread)).toHaveLength(0);

    // Blank secret from redacted form keeps stored secret.
    const patch2 = await app.inject({
      method: "PATCH", url: `/integrations/capabilities/${capability.id}`, headers: ownerHeaders,
      payload: { config: { appSecret: "   " } },
    });
    expect(patch2.statusCode).toBe(200);
    expect(integrationCapabilitiesRepository.getById(capability.id)!.config.appSecret).toBe(SECRET);

    // Restart on domain=lark creates a fresh socket; remote PATCH config also rejected.
    expect((await app.inject({
      method: "PATCH", url: `/integrations/capabilities/${capability.id}`,
      headers: { ...ownerHeaders, "x-test-remote": "remoteDevice" }, payload: { config: { domain: "feishu" } },
    })).statusCode).toBe(403);
    expect((await startBot(capability.id)).status).toBe("connected");
    const ws2 = wsOf(APP_LIFECYCLE);
    expect(ws2).not.toBe(ws1);
    expect(ws2.opts.domain).toBe(realSdk.Domain.Lark);

    // Explicit stop keeps status "stopped" and can be started again.
    expect((await stopBot(capability.id)).status).toBe("stopped");
    expect(ws2.closeCalls.length).toBeGreaterThanOrEqual(1);
    const statusAfterStop = (await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders })).json().data;
    expect(statusAfterStop.status).toBe("stopped");

    expect((await startBot(capability.id)).status).toBe("connected");
    const ws3 = wsOf(APP_LIFECYCLE);

    // Capability disable stops and closes socket; start while disabled is 400.
    const disableCap = await app.inject({ method: "PATCH", url: `/integrations/capabilities/${capability.id}`, headers: ownerHeaders, payload: { enabled: false } });
    expect(disableCap.statusCode).toBe(200);
    expect(disableCap.body).not.toContain(SECRET);
    expect(ws3.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect((await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders })).json().data)
      .toMatchObject({ enabled: false, status: "stopped" });
    expect((await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/start`, headers: ownerHeaders })).statusCode).toBe(400);

    // Re-enable capability, then disable parent instance -> stops socket.
    await app.inject({ method: "PATCH", url: `/integrations/capabilities/${capability.id}`, headers: ownerHeaders, payload: { enabled: true } });
    expect((await startBot(capability.id)).status).toBe("connected");
    const ws4 = wsOf(APP_LIFECYCLE);
    const disableInstance = await app.inject({ method: "PATCH", url: `/integrations/instances/${instance.id}`, headers: ownerHeaders, payload: { enabled: false } });
    expect(disableInstance.statusCode).toBe(200);
    expect(ws4.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect((await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders })).json().data)
      .toMatchObject({ enabled: false, status: "stopped" });

    // Re-enable instance, start, DELETE capability -> releases socket and status becomes 404.
    await app.inject({ method: "PATCH", url: `/integrations/instances/${instance.id}`, headers: ownerHeaders, payload: { enabled: true } });
    expect((await startBot(capability.id)).status).toBe("connected");
    const ws5 = wsOf(APP_LIFECYCLE);
    const del = await app.inject({ method: "DELETE", url: `/integrations/capabilities/${capability.id}`, headers: ownerHeaders });
    expect(del.statusCode).toBe(200);
    expect(ws5.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect((await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders })).statusCode).toBe(404);

    // Probe unauthorized is classified as error/unauthorized, opens no WS and leaks no secret.
    const badAppId = "cli_9999999999999999";
    FakeClient.probeResponses.set(badAppId, { code: 10014, msg: "invalid app_secret " + SECRET });
    const badBot = await createFeishuBot(badAppId);
    const badStart = await app.inject({ method: "POST", url: `/integrations/capabilities/${badBot.capability.id}/start`, headers: ownerHeaders });
    expect(badStart.statusCode).toBe(200);
    expect(badStart.json().data).toMatchObject({ status: "error", lastError: "unauthorized" });
    expect(badStart.body).not.toContain(SECRET);
    expect(FakeWsClient.instances.some(w => w.appId === badAppId)).toBe(false);
    FakeClient.probeResponses.delete(badAppId);
    await app.inject({ method: "DELETE", url: `/integrations/capabilities/${badBot.capability.id}`, headers: ownerHeaders });
  });

  it("keeps the live connection on incomplete rebind and clears the old bot identity on success", async () => {
    const { capability } = await createFeishuBot(APP_LIFECYCLE, { botOpenId: "ou_stale" });
    const url = `/integrations/capabilities/${capability.id}`;
    const patch = (config: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url, headers: ownerHeaders, payload: { config } });
    const appId = "cli_5555555555555555";
    try {
      expect((await startBot(capability.id)).status).toBe("connected");
      const socket = wsOf(APP_LIFECYCLE);
      expect(FakeClient.instances.at(-1)!.request).toHaveBeenCalledWith(
        expect.objectContaining({ url: "/open-apis/bot/v3/info" }),
      );
      for (const config of [{ appId }, { appId, appSecret: "  " }, { domain: "lark" }]) {
        const result = await patch(config);
        expect(result.statusCode).toBe(400);
        expect(result.body).not.toContain(SECRET);
        expect(socket.closeCalls).toHaveLength(0);
        expect(integrationCapabilitiesRepository.getById(capability.id)?.config.appId).toBe(APP_LIFECYCLE);
      }
      const updated = await patch({ appId, appSecret: "new-test-secret" });
      expect(updated.statusCode).toBe(200);
      expect(updated.body).not.toContain("new-test-secret");
      expect(socket.closeCalls).toHaveLength(1);
      const stored = integrationCapabilitiesRepository.getById(capability.id)!.config;
      expect(stored).toMatchObject({ appId, appSecret: "new-test-secret" });
      expect(stored.botOpenId).toBeUndefined();
      expect((await startBot(capability.id)).status).toBe("connected");
      expect(wsOf(appId).opts.appSecret).toBe("new-test-secret");
    } finally {
      await app.inject({ method: "DELETE", url, headers: ownerHeaders });
    }
  });

  it("runs one DM turn per inbound message, survives redelivery and restart dedupe, and checks preset thread route", async () => {
    const { capability } = await createFeishuBot(APP_DM);
    await startBot(capability.id);
    const ws1 = wsOf(APP_DM);

    const pending = async (headers = ownerHeaders) =>
      (await app.inject({ method: "GET", url: "/integrations/pi-channel/pending", headers })).json().data;
    const before = modelCalls.length;
    await ws1.emitMessage({ messageId: "om_requested", senderId: OWNER_OPEN, text: "private body" });
    await waitInbox(APP_DM, "om_requested", "ignored");
    expect(await pending()).toEqual([{
      channel: "feishu", instanceId: APP_DM, senderId: OWNER_OPEN, receivedAt: expect.any(Number),
    }]);
    expect(await pending(secondUserHeaders)).toEqual([]);
    expect(modelCalls).toHaveLength(before);

    // Preset route requireInstance resolves lark.bot appId; unknown instance is 404.
    const unknownPreset = await app.inject({
      method: "POST", url: "/integrations/pi-channel/threads", headers: ownerHeaders,
      payload: { channel: "feishu", instanceId: "cli_0000000000000000", kind: "direct", chatId: OWNER_OPEN, senderId: OWNER_OPEN, asOwner: true, title: "x" },
    });
    expect(unknownPreset.statusCode).toBe(404);
    const preset = await app.inject({
      method: "POST", url: "/integrations/pi-channel/threads", headers: ownerHeaders,
      payload: { channel: "feishu", instanceId: APP_DM, kind: "direct", chatId: OWNER_OPEN, senderId: OWNER_OPEN, asOwner: true, title: "Feishu owner DM" },
    });
    expect(preset.statusCode).toBe(200);
    expect(preset.json().data).toMatchObject({ channel: "feishu", instanceId: APP_DM, chatId: OWNER_OPEN, audience: "owner" });
    const dmThreadId = preset.json().data.threadId as string;

    expect(await pending()).toEqual([]);
    expect(history(dmThreadId)).toHaveLength(0);
    // Unbound stranger DM never reaches a thread or model.
    const beforeStranger = modelCalls.length;
    await ws1.emitMessage({ messageId: "om_dm_stranger_unbound", senderId: STRANGER, text: "unbound stranger" });
    await waitInbox(APP_DM, "om_dm_stranger_unbound", "ignored");
    expect(modelCalls.length).toBe(beforeStranger);

    // One inbound message -> one run -> one reply, bound to owner DM thread.
    const beforeTurn = modelCalls.length;
    expect(await ws1.emitMessage({ messageId: "om_dm_once_1", senderId: OWNER_OPEN, text: "private hello from feishu" })).toEqual({});
    const receipt = await waitSubmitted(APP_DM, "om_dm_once_1");
    expect(receipt.threadId).toBe(dmThreadId);
    expect(history(dmThreadId).map(m => m.content)).toEqual(["private hello from feishu", "Local answer"]);
    await vi.waitFor(() => {
      const answers = textSends(clientOf(APP_DM)).filter(s => s.text === "Local answer");
      expect(answers).toHaveLength(1);
    }, { timeout: 8000 });
    expect(modelCalls.length).toBe(beforeTurn + 1);

    // Adapter LRU drops platform redelivery of the same message_id.
    await ws1.emitMessage({ messageId: "om_dm_once_1", senderId: OWNER_OPEN, text: "private hello from feishu" });
    await settle();
    expect(modelCalls.length).toBe(beforeTurn + 1);
    expect(history(dmThreadId)).toHaveLength(2);

    // Restart clears adapter memory; host pi_channel_inbox still dedupes the old message_id.
    await stopBot(capability.id);
    await startBot(capability.id);
    expect(await pending()).toEqual([]);
    const ws2 = wsOf(APP_DM);
    expect(ws2).not.toBe(ws1);
    const sentBeforeRestartReplay = clientOf(APP_DM).sent.length;
    await ws2.emitMessage({ messageId: "om_dm_once_1", senderId: OWNER_OPEN, text: "private hello from feishu" });
    await settle(120);
    expect(modelCalls.length).toBe(beforeTurn + 1);
    expect(clientOf(APP_DM).sent.length).toBe(sentBeforeRestartReplay);
    expect(history(dmThreadId)).toHaveLength(2);

    // Wrong header.app_id and non-user sender_type never enter host inbox.
    await ws2.emitMessage({ messageId: "om_dm_wrong_app", senderId: OWNER_OPEN, text: "wrong app", appId: "cli_ffffffffffffffff" });
    await ws2.emitMessage({ messageId: "om_dm_bot_sender", senderId: OWNER_OPEN, text: "bot sender", senderType: "app" });
    await settle();
    expect(inbox(APP_DM, "om_dm_wrong_app")).toBeUndefined();
    expect(inbox(APP_DM, "om_dm_bot_sender")).toBeUndefined();
    expect(modelCalls.length).toBe(beforeTurn + 1);

    await stopBot(capability.id);
  });

  it("admits only bot @mentions in groups, shares (room, topic) threads, and gates attachment downloads", async () => {
    const { capability } = await createFeishuBot(APP_GROUP);
    await startBot(capability.id);
    const ws = wsOf(APP_GROUP);
    const client = clientOf(APP_GROUP);
    const room = "oc_room_feishu_group1";
    const groupBindings = () => listBindings(userId).filter(b => b.channel === "feishu" && b.instanceId === APP_GROUP && b.kind === "group");

    // Non-mention group text, mention of another bot, bot sender, non-mention group image: zero inbox/model/download.
    await ws.emitMessage({ messageId: "om_g_plain", senderId: ALICE, chatType: "group", chatId: room, text: "no mention here", mentions: [] });
    await ws.emitMessage({ messageId: "om_g_otherbot", senderId: ALICE, chatType: "group", chatId: room, text: "@_other hi", mentions: [{ key: "@_other", openId: "ou_otherbot999" }] });
    await ws.emitMessage({ messageId: "om_g_appsender", senderId: ALICE, chatType: "group", chatId: room, text: "@_user_1 app", senderType: "app", mentions: mentionsBot(APP_GROUP) });
    await ws.emitMessage({
      messageId: "om_g_file_no_mention", senderId: ALICE, chatType: "group", chatId: room,
      messageType: "file", content: { file_key: "fk_group_ignored", file_name: "secret.txt" }, mentions: [],
    });
    await settle(100);
    expect(groupBindings()).toHaveLength(0);
    for (const id of ["om_g_plain", "om_g_otherbot", "om_g_appsender", "om_g_file_no_mention"]) expect(inbox(APP_GROUP, id)).toBeUndefined();
    expect(client.im.messageResource.get).not.toHaveBeenCalled();

    // Unbound stranger file in DM: host audience check fails before download() is called.
    await ws.emitMessage({
      messageId: "om_dm_file_stranger", senderId: STRANGER, messageType: "file",
      content: { file_key: "fk_stranger_file", file_name: "stranger.txt" },
    });
    await waitInbox(APP_GROUP, "om_dm_file_stranger", "ignored");
    expect(client.im.messageResource.get.mock.calls.filter(([opts]) => (opts as { path: { file_key: string } }).path.file_key === "fk_stranger_file")).toHaveLength(0);

    // First explicit @ by Alice opens an isolated group thread without owner workspace.
    const beforeGroup = modelCalls.length;
    await ws.emitMessage({
      messageId: "om_g_alice_1", senderId: ALICE, chatType: "group", chatId: room,
      text: "@_user_1 first group hello", mentions: mentionsBot(APP_GROUP),
    });
    await waitSubmitted(APP_GROUP, "om_g_alice_1");
    const roomBinding = resolveBinding(userId, { channel: "feishu", instanceId: APP_GROUP, kind: "group", chatId: room, senderId: ALICE })!;
    expect(roomBinding).toMatchObject({ kind: "group", chatId: room, audience: "group" });
    expect(roomBinding.topicId).toBeUndefined();
    expect(threadService.getThreadSummaryById(roomBinding.threadId, userId)?.workspaceId).toBeNull();
    expect(history(roomBinding.threadId).map(m => m.content)).toEqual(["first group hello", "Local answer"]);
    expect(modelCalls.at(-1)).not.toContain("private hello from feishu");
    await vi.waitFor(() => expect(textSends(client).filter(s => s.text === "Local answer")).toHaveLength(1));
    expect(modelCalls.length).toBe(beforeGroup + 1);

    // Another member mentioning bot in same room shares the same thread and binding route.
    await ws.emitMessage({
      messageId: "om_g_bob_1", senderId: BOB, chatType: "group", chatId: room,
      text: "@_user_1 bob hello", mentions: mentionsBot(APP_GROUP),
    });
    await waitSubmitted(APP_GROUP, "om_g_bob_1");
    expect(resolveBinding(userId, { channel: "feishu", instanceId: APP_GROUP, kind: "group", chatId: room, senderId: BOB })?.threadId)
      .toBe(roomBinding.threadId);
    expect(groupBindings().filter(b => !b.topicId)).toHaveLength(1);
    expect(history(roomBinding.threadId).map(m => m.content)).toEqual(["first group hello", "Local answer", "bob hello", "Local answer"]);

    // Quote reply with root_id/parent_id but no thread_id stays in non-topic room thread.
    await ws.emitMessage({
      messageId: "om_g_quote_1", senderId: ALICE, chatType: "group", chatId: room,
      rootId: "om_g_root_quote", parentId: "om_g_alice_1",
      text: "@_user_1 quote reply", mentions: mentionsBot(APP_GROUP),
    });
    await waitSubmitted(APP_GROUP, "om_g_quote_1");
    expect(resolveBinding(userId, { channel: "feishu", instanceId: APP_GROUP, kind: "group", chatId: room, senderId: ALICE })?.threadId)
      .toBe(roomBinding.threadId);
    expect(history(roomBinding.threadId)).toHaveLength(6);

    // Explicit topic thread_id gets its own thread, shared across members, and replies use reply_in_thread.
    const topicThreadBefore = history(roomBinding.threadId).length;
    const sentMark = client.sent.length;
    await ws.emitMessage({
      messageId: "om_g_topic_1", senderId: ALICE, chatType: "group", chatId: room, threadId: "omt_feishu_topic_1",
      text: "@_user_1 topic hello", mentions: mentionsBot(APP_GROUP),
    });
    await waitSubmitted(APP_GROUP, "om_g_topic_1");
    const topicBindingA = resolveBinding(userId, {
      channel: "feishu", instanceId: APP_GROUP, kind: "group", chatId: room, topicId: "omt_feishu_topic_1", senderId: ALICE,
    })!;
    expect(topicBindingA.threadId).not.toBe(roomBinding.threadId);
    expect(topicBindingA.topicId).toBe("omt_feishu_topic_1");
    expect(history(roomBinding.threadId)).toHaveLength(topicThreadBefore);
    const topicAnswers = () => client.sent.slice(sentMark)
      .filter(s => s.msgType === "text" && String(JSON.parse(String(s.data.content)).text) === "Local answer");
    await vi.waitFor(() => expect(topicAnswers()).toHaveLength(1), { timeout: 8000 });
    expect(topicAnswers()[0]).toMatchObject({ via: "reply", path: { message_id: "om_g_topic_1" }, data: expect.objectContaining({ reply_in_thread: true }) });

    await ws.emitMessage({
      messageId: "om_g_topic_2", senderId: BOB, chatType: "group", chatId: room, threadId: "omt_feishu_topic_1",
      text: "@_user_1 bob in topic", mentions: mentionsBot(APP_GROUP),
    });
    await waitSubmitted(APP_GROUP, "om_g_topic_2");
    expect(resolveBinding(userId, {
      channel: "feishu", instanceId: APP_GROUP, kind: "group", chatId: room, topicId: "omt_feishu_topic_1", senderId: BOB,
    })?.threadId).toBe(topicBindingA.threadId);
    expect(history(topicBindingA.threadId).map(m => m.content)).toEqual(["topic hello", "Local answer", "bob in topic", "Local answer"]);

    // Bound owner DM file downloads once after checks, stages reference, and redelivery does not re-download.
    const dmThread = threadService.createThread({ userId, title: "group bot owner DM", workspaceId }).id;
    const bindDm = await app.inject({
      method: "PUT", url: "/integrations/pi-channel/bindings", headers: ownerHeaders,
      payload: { channel: "feishu", instanceId: APP_GROUP, kind: "direct", chatId: OWNER_OPEN, senderId: OWNER_OPEN, threadId: dmThread, asOwner: true },
    });
    expect(bindDm.statusCode).toBe(200);
    const beforeFile = modelCalls.length;
    await ws.emitMessage({
      messageId: "om_dm_file_1", senderId: OWNER_OPEN, messageType: "file",
      content: { file_key: "fk_owner_file_1", file_name: "notes.txt" },
    });
    await waitSubmitted(APP_GROUP, "om_dm_file_1");
    const fileCalls = client.im.messageResource.get.mock.calls.filter(([opts]) => (opts as { path: { file_key: string } }).path.file_key === "fk_owner_file_1");
    expect(fileCalls).toHaveLength(1);
    expect(fileCalls[0][0]).toMatchObject({ path: { message_id: "om_dm_file_1", file_key: "fk_owner_file_1" }, params: { type: "file" } });
    expect(history(dmThread)[0].content).toContain("[飞书附件] ");
    expect(history(dmThread)[0].content).toContain("notes.txt");
    expect(history(dmThread)[1].content).toBe("Local answer");
    expect(modelCalls.length).toBe(beforeFile + 1);

    await ws.emitMessage({
      messageId: "om_dm_file_1", senderId: OWNER_OPEN, messageType: "file",
      content: { file_key: "fk_owner_file_1", file_name: "notes.txt" },
    });
    await settle();
    expect(client.im.messageResource.get.mock.calls.filter(([opts]) => (opts as { path: { file_key: string } }).path.file_key === "fk_owner_file_1")).toHaveLength(1);
    expect(modelCalls.length).toBe(beforeFile + 1);

    await stopBot(capability.id);
  });

  it("drives native #717 menu cards with immediate ack, owner-only effect and single consumption", async () => {
    const { capability } = await createFeishuBot(APP_MENU);
    await startBot(capability.id);
    const ws = wsOf(APP_MENU);
    const client = clientOf(APP_MENU);

    const threadId = threadService.createThread({ userId, title: "FeishuMenuOriginTitle" }).id;
    const bind = await app.inject({
      method: "PUT", url: "/integrations/pi-channel/bindings", headers: ownerHeaders,
      payload: { channel: "feishu", instanceId: APP_MENU, kind: "direct", chatId: OWNER_OPEN, senderId: OWNER_OPEN, threadId, asOwner: true },
    });
    expect(bind.statusCode).toBe(200);
    expect(bind.json().data.audience).toBe("owner");

    const beforeModel = modelCalls.length;
    await ws.emitMessage({ messageId: "om_menu_open_1", senderId: OWNER_OPEN, text: "/menu" });
    await waitInbox(APP_MENU, "om_menu_open_1", "menu");
    await vi.waitFor(() => expect(interactiveCards(client)).toHaveLength(1));
    const menuSent1 = interactiveCards(client)[0];
    const card1 = cardOf(menuSent1);
    expect(card1.header.title.content).toBe("Mira");
    const buttons1 = buttonsOf(card1);
    expect(buttons1.length).toBe(6);
    expect(buttons1.map(b => b.label)).toContain("当前对话");
    expect(buttons1.every(b => b.menuId.length <= 128 && b.key.length <= 128)).toBe(true);
    // Native menu, never numbered text fallback.
    expect(client.sent.every(s => s.msgType === "interactive")).toBe(true);

    const currentButton = buttons1.find(b => b.label === "当前对话")!;
    const clickBase = { cardMessageId: menuSent1.messageId, chatId: chatForOpenId(OWNER_OPEN), menuId: currentButton.menuId, key: currentButton.key };

    // Another person clicking the DM card gets an immediate ack but cannot consume or run owner's menu.
    const startStranger = Date.now();
    expect(await ws.click({ ...clickBase, operator: STRANGER, eventId: "ev_menu_stranger" })).toEqual({});
    expect(Date.now() - startStranger).toBeLessThan(1000);
    await settle();
    expect(inbox(APP_MENU, "card:ev_menu_stranger")).toBeUndefined();
    expect(interactiveCards(client)).toHaveLength(1);

    // Owner click runs the same #717 op, sends a new card and never calls the model.
    expect(await ws.click({ ...clickBase, operator: OWNER_OPEN, eventId: "ev_menu_owner" })).toEqual({});
    await waitInbox(APP_MENU, "card:ev_menu_owner", "current");
    await vi.waitFor(() => expect(interactiveCards(client)).toHaveLength(2));
    const card2 = cardOf(interactiveCards(client)[1]);
    expect(card2.header.title.content).toBe("当前对话");
    expect(JSON.stringify(card2)).toContain("FeishuMenuOriginTitle");
    expect(modelCalls.length).toBe(beforeModel);

    // Old card button with a fresh event_id cannot re-run after menu advanced.
    expect(await ws.click({ ...clickBase, operator: OWNER_OPEN, eventId: "ev_menu_stale_card" })).toEqual({});
    await waitInbox(APP_MENU, "card:ev_menu_stale_card", "ignored");
    expect(interactiveCards(client)).toHaveLength(2);

    // Redelivery of the exact same click event_id is dropped before host inbox.
    expect(await ws.click({ ...clickBase, operator: OWNER_OPEN, eventId: "ev_menu_owner" })).toEqual({});
    await settle();
    expect(interactiveCards(client)).toHaveLength(2);
    expect(modelCalls.length).toBe(beforeModel);

    await stopBot(capability.id);
  }, 30000);

  it("drives #718 remote approval via native Feishu cards and rejects text codes, strangers and replays", async () => {
    const { capability } = await createFeishuBot(APP_APPROVAL);
    await startBot(capability.id);
    const ws = wsOf(APP_APPROVAL);
    const client = clientOf(APP_APPROVAL);

    const file = path.join(root, "feishu-approval.txt");
    fs.writeFileSync(file, "before");
    const threadId = threadService.createThread({ userId, title: "Feishu approval thread", workspaceId, toolApprovalThreshold: "off" }).id;
    const bind = await app.inject({
      method: "PUT", url: "/integrations/pi-channel/bindings", headers: ownerHeaders,
      payload: { channel: "feishu", instanceId: APP_APPROVAL, kind: "direct", chatId: OWNER_OPEN, senderId: OWNER_OPEN, threadId, asOwner: true },
    });
    expect(bind.statusCode).toBe(200);
    const bindingId = bind.json().data.id as string;
    expect(bind.json().data.audience).toBe("owner");

    const remoteGrantUrl = `/integrations/pi-channel/bindings/${bindingId}/remote-approval`;
    expect((await app.inject({ method: "PUT", url: remoteGrantUrl, headers: { ...ownerHeaders, "x-test-remote": "remoteDevice" }, payload: { enabled: true } })).statusCode).toBe(403);
    const grant = await app.inject({ method: "PUT", url: remoteGrantUrl, headers: ownerHeaders, payload: { enabled: true } });
    expect(grant.statusCode).toBe(200);
    expect(grant.json().data).toEqual({ enabled: true });

    const before = modelCalls.length;
    toolPlan.push({ name: "edit", args: { path: "feishu-approval.txt", edits: [{ oldText: "before", newText: "after" }] } });
    await ws.emitMessage({ messageId: "om_appr_start", senderId: OWNER_OPEN, text: "please update approval file" });

    await vi.waitFor(() => expect(interactiveCards(client).length).toBeGreaterThanOrEqual(1), { timeout: 10000 });
    const approvalSent = interactiveCards(client)[0];
    const approvalCard = cardOf(approvalSent);
    const approvalButtons = buttonsOf(approvalCard);
    const approveButton = approvalButtons.find(b => b.label === "批准一次");
    expect(approveButton).toBeDefined();
    const serialized = JSON.stringify(approvalCard);
    expect(serialized).toContain("feishu-approval.txt");
    expect(serialized).toContain("修改 1 处文本");
    expect(serialized).not.toMatch(/before|after|inputHash/);
    expect(serialized).not.toContain(SECRET);

    const run = agentRunRepository.findUnsettledDurableRun(threadId, userId)!;
    expect((await readDurableChatRun(run, userId)).status).toBe("waiting_approval");
    expect(inbox(APP_APPROVAL, "om_appr_start")?.outcome).toBe("submitted");

    // Slash-code text approval is never honored on native Feishu cards, and leaves menu intact.
    const codeMatch = /^审批 · ([a-f0-9]+)$/i.exec(approvalCard.header.title.content);
    expect(codeMatch).not.toBeNull();
    await ws.emitMessage({ messageId: "om_appr_text_code", senderId: OWNER_OPEN, text: `/批准 ${codeMatch![1]}` });
    await waitInbox(APP_APPROVAL, "om_appr_text_code", "unsupported");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
    expect((await readDurableChatRun(run, userId)).status).toBe("waiting_approval");

    // Stranger native button click cannot approve.
    expect(await ws.click({
      cardMessageId: approvalSent.messageId, chatId: chatForOpenId(OWNER_OPEN), operator: STRANGER,
      menuId: approveButton!.menuId, key: approveButton!.key, eventId: "ev_appr_stranger",
    })).toEqual({});
    await settle();
    expect(inbox(APP_APPROVAL, "card:ev_appr_stranger")).toBeUndefined();
    expect(fs.readFileSync(file, "utf8")).toBe("before");
    expect((await readDurableChatRun(run, userId)).status).toBe("waiting_approval");

    // Owner native button approves once: edit applies, run completes, result is delivered.
    expect(await ws.click({
      cardMessageId: approvalSent.messageId, chatId: chatForOpenId(OWNER_OPEN), operator: OWNER_OPEN,
      menuId: approveButton!.menuId, key: approveButton!.key, eventId: "ev_appr_owner_ok",
    })).toEqual({});
    await vi.waitFor(() => expect(fs.readFileSync(file, "utf8")).toBe("after"), { timeout: 10000 });
    await vi.waitFor(() => expect(agentRunRepository.get(run.id)!.status).toBe("completed"), { timeout: 10000 });
    await vi.waitFor(() => expect(modelCalls.length).toBe(before + 2), { timeout: 10000 });
    await vi.waitFor(() => {
      expect(textSends(client).filter(s => s.text === "Local answer")).toHaveLength(1);
    }, { timeout: 10000 });

    const decisionReplies = textSends(client).filter(s => s.via === "reply" && s.pathMessageId === approvalSent.messageId);
    expect(decisionReplies).toHaveLength(1);
    expect(decisionReplies[0].text).toContain("已批准一次");

    // Replaying the approved button with a fresh event_id has no second effect.
    expect(await ws.click({
      cardMessageId: approvalSent.messageId, chatId: chatForOpenId(OWNER_OPEN), operator: OWNER_OPEN,
      menuId: approveButton!.menuId, key: approveButton!.key, eventId: "ev_appr_owner_repeat",
    })).toEqual({});
    await waitInbox(APP_APPROVAL, "card:ev_appr_owner_repeat", "ignored");
    await settle();
    expect(fs.readFileSync(file, "utf8")).toBe("after");
    expect(modelCalls.length).toBe(before + 2);
    expect(textSends(client).filter(s => s.text.includes("已批准一次"))).toHaveLength(1);

    await stopBot(capability.id);
  }, 30000);
});
