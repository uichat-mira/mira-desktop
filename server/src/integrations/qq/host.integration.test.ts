import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { agentRunStore, configureAgentRunPersistence } from "@/agent/run-store.js";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { createLocalLoginAccessToken, getAuthUserFromRequest, initializeAuthDatabase } from "@/db/auth.db.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db.js";
import { initializeModelConfigDatabase } from "@/db/model-config.db.js";
import { initializeRoleDatabase } from "@/db/role.db.js";
import { initializeThreadDatabase } from "@/db/thread.db.js";
import { agentRunRepository } from "@/db/repositories/agent-run.repository.js";
import { decideDurableChat, readDurableChatRun } from "@/agent/durable-runtime/chat-transport.js";
import { targetId as deliveryTargetId } from "../pi-channel/delivery.js";
import {
  integrationCapabilitiesRepository, integrationInstancesRepository, userRepository,
} from "@/db/repositories/index.js";
import { wecomSettingsRepository } from "@/db/repositories/wecom-settings.repository.js";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime.js";
import integrationsRoute from "@/routes/integrations/index.js";
import { threadService } from "@/services/thread.service.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { fixtureMainModel } from "@/test-support/language-model-fixture.js";
import { createFakeQqServer, waitForValue, type FakeQqServer } from "@/test-support/fake-qq-server.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { initializeChannelTables, listBindings } from "../pi-channel/bindings.js";
import { installPiChannels } from "../pi-channel/routes.js";
import { installFeishuBots } from "../feishu/bots.js";
import { installWecomRobots } from "../wecom/smart-robot.js";
import { installQqBots } from "./bots.js";


const testUploads = vi.hoisted(() => {
  const previous = process.env.UI_CHAT_ATTACHMENTS_DIR;
  const folder = process.cwd() + "/../.test-artifact/mpc19/uploads-" + globalThis.crypto.randomUUID();
  process.env.UI_CHAT_ATTACHMENTS_DIR = folder;
  return { previous, folder };
});

const root = createTimestampedTestArtifactPath("mpc19", "qq-host");
const attachmentFixtures = new Map<string, { status: number; contentType: string; bytes: Buffer }>();
let attachmentFetchCount = 0;

let app: Fastify.FastifyInstance;
let fake: FakeQqServer;
let loadSdkMock: ReturnType<typeof vi.fn>;
let ownerId: number;
let ownerHeaders: { authorization: string };
let workspaceId: string;
let model: http.Server;
let chatRequests: any[] = [];
let chatCalls = 0;
let holdRules = new Map<string, { started: ReturnType<typeof Promise.withResolvers<void>>; release: ReturnType<typeof Promise.withResolvers<void>> }>();
let activeCapabilities: { appId: string; capabilityId: string }[] = [];
let toolPlan: { name: string; args: Record<string, any>; text?: string; usePreparedFile?: boolean }[] = [];
let toolCallSeq = 0;

function promptOf(body: any): string {
  return JSON.stringify(body?.messages?.at(-1) ?? "");
}

async function createQqBot(appId: string, appSecret: string, name = appId) {
  if (!fake.apps.has(appId)) fake.addApp(appId, appSecret);
  const instanceResponse = await app.inject({
    method: "POST", url: "/integrations/instances", headers: ownerHeaders,
    payload: { provider: "qq", name },
  });
  expect(instanceResponse.statusCode, instanceResponse.body).toBe(200);
  const instance = instanceResponse.json().data.instance;
  const capabilityResponse = await app.inject({
    method: "POST", url: "/integrations/capabilities", headers: ownerHeaders,
    payload: {
      instanceId: instance.id, provider: "qq", type: "qq.bot", name, enabled: true,
      config: { appId, appSecret },
    },
  });
  expect(capabilityResponse.statusCode, capabilityResponse.body).toBe(200);
  const capability = capabilityResponse.json().data.capability;
  expect(capability.config.appSecret).toBeUndefined();
  expect(capability.hasSecret).toBe(true);
  return { instance, capability };
}

async function startQq(appId: string, appSecret: string, name = appId) {
  const { capability } = await createQqBot(appId, appSecret, name);
  activeCapabilities.push({ appId, capabilityId: capability.id });
  const response = await app.inject({
    method: "POST", url: `/integrations/capabilities/${capability.id}/start`, headers: ownerHeaders,
  });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().data.status).toBe("connected");
  return { capabilityId: capability.id, capability, status: response.json().data };
}

function newThread(title = "QQ test thread") {
  return threadService.createThread({ userId: ownerId, title, workspaceId, toolApprovalThreshold: "off" }).id;
}

function bindQqDirect(appId: string, openId: string, threadId: string) {
  return app.piChannels.bind(ownerId, {
    channel: "qq", instanceId: appId, kind: "direct", chatId: openId, senderId: openId, threadId, asOwner: true,
  });
}

function qqHost() {
  return app.piChannels.get(ownerId)!;
}

function c2c(appId: string, id: string, userId: string, content: string, extra?: Record<string, unknown>) {
  return fake.c2cMessage(appId, { id, userId, content, ...(extra ? { extra } : {}) });
}

function sendsFor(appId: string) {
  return fake.apps.get(appId)!.sends;
}

function typingsFor(appId: string) {
  return fake.apps.get(appId)!.typings;
}

function planChannelFileSend(binding: ReturnType<typeof bindQqDirect>, name: string) {
  fs.writeFileSync(`${root}/${name}`, "QQ outbound file fixture " + crypto.randomUUID());
  const href = "#mira-workspace/" + name;
  toolPlan.push(
    { name: "tool_search", args: { query: "channel_targets" }, text: "[file](" + href + ")" },
    { name: "channel_targets", args: { fileHref: href } },
    { name: "tool_search", args: { query: "channel_send" } },
    { name: "channel_send", args: { targetId: deliveryTargetId(binding) }, usePreparedFile: true },
  );
  return href;
}

async function waitForSendApproval() {
  return await waitForValue(async () => {
    const row = getSqlite().prepare("SELECT id FROM agent_runs ORDER BY rowid DESC LIMIT 1").get() as { id: string } | undefined;
    const run = row ? agentRunRepository.get(row.id) : undefined;
    if (!run) return undefined;
    const state = await readDurableChatRun(run, ownerId);
    return state.pendingApproval ? { run, approval: state.pendingApproval } : undefined;
  }, { label: "channel_send approval", timeout: 12000 });
}

beforeAll(async () => {
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("DATABASE_URL", "file:" + `${root}/qq-host.sqlite`);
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

  const owner = userRepository.create({ username: "mpc19-qq-owner", passwordHash: "hash", role: "user", isActive: true });
  ownerId = owner.id;
  ownerHeaders = { authorization: "Bearer " + createLocalLoginAccessToken(owner) };
  workspaceId = threadService.createChatWorkspace({ userId: ownerId, name: "QQ local workspace", rootPath: root }).id;

  model = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", async () => {
      let body: any = {};
      try { body = JSON.parse(raw); } catch {}
      chatRequests.push(body);
      const prompt = promptOf(body);
      let answer = "Mira QQ fixture answer";
      if (prompt.includes("long-answer-chunks-fixture")) answer = "LONG:" + "A".repeat(9000) + ":END";
      if (prompt.includes("over-limit-answer-fixture")) answer = "OVER:" + "B".repeat(20000) + ":END";
      if (body.stream === false) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "local", object: "chat.completion", created: 1, model: body.model ?? "gpt-4o",
          choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }] }));
        return;
      }
      chatCalls += 1;
      for (const [needle, rule] of holdRules) {
        if (prompt.includes(needle)) {
          rule.started.resolve();
          await rule.release.promise;
        }
      }
      const packet = (delta: unknown, finish_reason: string | null) => res.write("data: " + JSON.stringify({
        id: "local", object: "chat.completion.chunk", created: 1, model: body.model ?? "gpt-4o",
        choices: [{ index: 0, delta, finish_reason }],
      }) + "\n\n");
      const next = toolPlan.shift();
      if (next) {
        if (next.usePreparedFile) {
          const response = body.messages.filter((m: any) => m.role === "tool").at(-2)?.content ?? "";
          const text = typeof response === "string" ? response : JSON.stringify(response);
          const json = text.slice(text.indexOf("{"));
          if (json.startsWith("{")) next.args.file = JSON.parse(json).file;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        if (next.text) packet({ role: "assistant", content: next.text }, null);
        packet({ role: "assistant", tool_calls: [{
          index: 0, id: "call-" + (++toolCallSeq), type: "function",
          function: { name: next.name, arguments: JSON.stringify(next.args) },
        }] }, null);
        packet({}, "tool_calls");
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      packet({ role: "assistant", content: answer }, null);
      packet({}, "stop");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  fixtureMainModel(ownerId, "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1", "gpt-4o");

  fake = await createFakeQqServer();
  const realFetch = globalThis.fetch.bind(globalThis);
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
    if (typeof url === "string" && url.startsWith("https://multimedia.nt.qq.com.cn/")) {
      attachmentFetchCount += 1;
      const hit = attachmentFixtures.get(url);
      if (!hit) return new Response("fixture missing", { status: 404 });
      return new Response(hit.bytes, { status: hit.status, headers: { "content-type": hit.contentType, "content-length": String(hit.bytes.length) } });
    }
    return realFetch(input, init);
  });

  const realSdk = await import("@tencent-connect/qqbot-nodejs");
  loadSdkMock = vi.fn(async () => {
    class FixtureQQBot extends realSdk.QQBot {
      constructor(options: any) {
        super({
          ...options,
          baseUrl: fake.baseUrl,
          tokenBaseUrl: fake.baseUrl,
          logger: { info() {}, warn() {}, error() {}, debug() {} },
        });
      }
    }
    return { ...realSdk, QQBot: FixtureQQBot };
  });

  app = Fastify();
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async (request) => {
    request.authUser = getAuthUserFromRequest(request) ?? undefined;
    if (request.headers["x-test-remote"] === "remoteDevice") Object.assign(request, { remoteDevice: {} });
    if (request.headers["x-test-remote"] === "cloudRemoteCaller") Object.assign(request, { cloudRemoteCaller: {} });
  });
  installPiChannels(app);
  installWecomRobots(app);
  installFeishuBots(app);
  installQqBots(app, loadSdkMock as any);
  await app.register(integrationsRoute);
  await app.ready();
}, 30000);

afterEach(async () => {
  for (const rule of holdRules.values()) rule.release.resolve();
  holdRules = new Map();
  toolPlan = [];
  for (const { appId, capabilityId } of activeCapabilities.splice(0)) {
    try {
      await app.inject({ method: "POST", url: `/integrations/capabilities/${capabilityId}/stop`, headers: ownerHeaders });
    } catch { /* keep cleanup best effort */ }
    await waitForValue(() => fake.openConnections(appId) === 0, { timeout: 3000 }).catch(() => {});
  }
});

afterAll(async () => {
  if (app) await app.close();
  model?.closeAllConnections?.();
  if (model?.listening) await new Promise<void>((resolve) => model.close(() => resolve()));
  await fake?.close();
  configureAgentRunPersistence(undefined);
  agentRunStore.clear();
  resetHarnessRuntime();
  resetDatabaseClients();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(testUploads.folder, { recursive: true, force: true });
  if (testUploads.previous === undefined) delete process.env.UI_CHAT_ATTACHMENTS_DIR;
  else process.env.UI_CHAT_ATTACHMENTS_DIR = testUploads.previous;
});

// Host tests start real Pi Durable runs; under load they can need more than
// Vitest's 5s default even though the happy path is ~1s.
const qqTest = (name: string, fn: () => Promise<void>) => it(name, fn, 30_000);

describe("MPC-19 QQ host integration", () => {
  qqTest("loads SDK lazily; manages credential page, redaction, connect/stop and real qq C2C round trip", async () => {
    expect(loadSdkMock).not.toHaveBeenCalled();
    const providers = await app.inject({ method: "GET", url: "/integrations/providers", headers: ownerHeaders });
    expect(providers.statusCode).toBe(200);
    expect(providers.json().data.providers.find((p: any) => p.code === "qq")).toMatchObject({ enabled: true, implemented: true });

    const appId = "qq-app-c2c";
    const secret = "qq-secret-c2c-sensitive";
    const { capability } = await createQqBot(appId, secret, "QQ C2C");
    // Creating configuration alone loads neither the SDK nor a socket.
    expect(loadSdkMock).not.toHaveBeenCalled();
    expect(fake.openConnections(appId)).toBe(0);
    // public capability listing must not leak the secret.
    const capabilities = await app.inject({ method: "GET", url: "/integrations/capabilities?provider=qq", headers: ownerHeaders });
    expect(capabilities.statusCode).toBe(200);
    expect(JSON.stringify(capabilities.json())).not.toContain(secret);
    // Remote callers cannot control local QQ credentials or lifecycle.
    const remote = await app.inject({
      method: "POST", url: `/integrations/capabilities/${capability.id}/start`,
      headers: { ...ownerHeaders, "x-test-remote": "remoteDevice" },
    });
    expect(remote.statusCode).toBe(403);

    activeCapabilities.push({ appId, capabilityId: capability.id });
    const start = await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/start`, headers: ownerHeaders });
    expect(start.statusCode, start.body).toBe(200);
    expect(start.json().data).toMatchObject({ status: "connected", enabled: true, botId: appId, hasSecret: true });
    expect(loadSdkMock).toHaveBeenCalledTimes(1);
    await waitForValue(() => fake.openConnections(appId) === 1);
    const status = await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders });
    expect(status.json().data).toMatchObject({ status: "connected", lastError: null });
    expect(JSON.stringify(status.json())).not.toContain(secret);

    const openId = "qq-owner-openid-c2c";
    const threadId = newThread("QQ C2C thread");
    const binding = bindQqDirect(appId, openId, threadId);
    expect(binding.audience).toBe("owner");

    const before = chatCalls;
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "c2c-host-1", openId, "ping from QQ host"));
    await waitForValue(() => sendsFor(appId).length === 1, { label: "C2C reply", timeout: 12000 });
    const sent = sendsFor(appId)[0];
    expect(sent.scope).toBe("c2c");
    expect(sent.targetId).toBe(openId);
    expect(sent.body).toMatchObject({ msg_type: 0, msg_id: "c2c-host-1" });
    expect(sent.body.content).toContain("Mira QQ fixture answer");
    expect(chatCalls).toBe(before + 1);
    const messages = threadService.getMessages(threadId, ownerId);
    expect(messages.some(m => m.role === "user" && JSON.stringify(m.parts).includes("ping from QQ host"))).toBe(true);
    expect(messages.some(m => m.role === "assistant" && JSON.stringify(m.parts).includes("Mira QQ fixture answer"))).toBe(true);

    // Duplicate event: adapter/manager may see it again, the real inbox must not re-run or re-send.
    const callsBeforeDup = chatCalls;
    const sendsBeforeDup = sendsFor(appId).length;
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "c2c-host-1", openId, "ping from QQ host"), { id: "dup-outer-2" });
    await new Promise(resolve => setTimeout(resolve, 900));
    expect(chatCalls).toBe(callsBeforeDup);
    expect(sendsFor(appId).length).toBe(sendsBeforeDup);
  });

  qqTest("keeps unbound and wrong senders out of private threads; binds via pending peer and revokes on unbind", async () => {
    const appId = "qq-app-guards";
    const secret = "qq-secret-guards";
    const { capabilityId } = await startQq(appId, secret);
    const ownerOpen = "qq-guard-owner";
    const foreignOpen = "qq-guard-foreign";
    const threadId = newThread("QQ guarded thread");
    const binding = bindQqDirect(appId, ownerOpen, threadId);
    const before = chatCalls;
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "guard-foreign", foreignOpen, "let me in"));
    // Missing author identity is dropped by the adapter.
    const missing = c2c(appId, "guard-missing", ownerOpen, "ghost");
    (missing as any).author = { username: "ghost" };
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", missing);
    await new Promise(resolve => setTimeout(resolve, 900));
    expect(chatCalls).toBe(before);
    expect(sendsFor(appId)).toHaveLength(0);
    expect(qqHost().pendingPeers().map(p => p.senderId)).toContain(foreignOpen);
    expect(threadService.getMessages(threadId, ownerId)).toHaveLength(0);

    // Unbinding revokes the old route: the same owner message is now only a pending peer.
    await app.piChannels.unbind(ownerId, binding.id);
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "guard-after-unbind", ownerOpen, "after unbind"));
    await new Promise(resolve => setTimeout(resolve, 900));
    expect(chatCalls).toBe(before);
    expect(sendsFor(appId)).toHaveLength(0);
    expect(qqHost().pendingPeers().map(p => p.senderId)).toEqual(expect.arrayContaining([ownerOpen, foreignOpen]));
    const status = await app.inject({ method: "GET", url: `/integrations/capabilities/${capabilityId}/status`, headers: ownerHeaders });
    expect(status.json().data.status).toBe("connected");
  });

  qqTest("isolates multiple QQ instances: credentials, sockets, sessions, bindings, anchors and delivery results", async () => {
    const appA = "qq-app-multi-a";
    const appB = "qq-app-multi-b";
    await startQq(appA, "qq-secret-multi-a");
    await startQq(appB, "qq-secret-multi-b");
    expect(fake.openConnections(appA)).toBe(1);
    expect(fake.openConnections(appB)).toBe(1);
    expect(fake.apps.get(appA)!.token).not.toBe(fake.apps.get(appB)!.token);
    const threadA = newThread("QQ multi A");
    const threadB = newThread("QQ multi B");
    // Same visible sender id under two bot instances must stay separate.
    const shared = "qq-shared-sender";
    bindQqDirect(appA, shared, threadA);
    bindQqDirect(appB, shared, threadB);
    fake.dispatch(appA, "C2C_MESSAGE_CREATE", c2c(appA, "multi-A-msg", shared, "to bot A"));
    fake.dispatch(appB, "C2C_MESSAGE_CREATE", c2c(appB, "multi-B-msg", shared, "to bot B"));
    await waitForValue(() => sendsFor(appA).length === 1 && sendsFor(appB).length === 1, { label: "two instance replies", timeout: 12000 });
    expect(sendsFor(appA)[0]).toMatchObject({ targetId: shared, body: { msg_id: "multi-A-msg" } });
    expect(sendsFor(appB)[0]).toMatchObject({ targetId: shared, body: { msg_id: "multi-B-msg" } });
    expect(sendsFor(appA)[0].body.content).toContain("Mira QQ fixture answer");
    expect(threadService.getMessages(threadA, ownerId).some(m => JSON.stringify(m.parts).includes("to bot A"))).toBe(true);
    expect(threadService.getMessages(threadA, ownerId).some(m => JSON.stringify(m.parts).includes("to bot B"))).toBe(false);
    expect(threadService.getMessages(threadB, ownerId).some(m => JSON.stringify(m.parts).includes("to bot B"))).toBe(true);
    expect(threadService.getMessages(threadB, ownerId).some(m => JSON.stringify(m.parts).includes("to bot A"))).toBe(false);

    // Stop A only: A socket closes, B keeps handling messages.
    const capA = activeCapabilities.find(x => x.appId === appA)!.capabilityId;
    const stop = await app.inject({ method: "POST", url: `/integrations/capabilities/${capA}/stop`, headers: ownerHeaders });
    expect(stop.statusCode).toBe(200);
    await waitForValue(() => fake.openConnections(appA) === 0, { timeout: 3000 });
    expect(fake.openConnections(appB)).toBe(1);
    fake.dispatch(appB, "C2C_MESSAGE_CREATE", c2c(appB, "multi-B-2", shared, "B still alive"));
    await waitForValue(() => sendsFor(appB).length === 2, { label: "B second reply", timeout: 10000 });
    expect(sendsFor(appB)[1].body.msg_id).toBe("multi-B-2");
  });

  qqTest("delivers a long-running task result after reconnect to its original msg_id", async () => {
    const appId = "qq-app-long-task";
    const secret = "qq-secret-long-task";
    await startQq(appId, secret);
    const openId = "qq-long-owner";
    const threadId = newThread("QQ long task");
    bindQqDirect(appId, openId, threadId);
    const holder = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    holdRules.set("hold-long-task-fixture", holder);
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "long-task-original-msg", openId, "hold-long-task-fixture"));
    await holder.started.promise;
    await waitForValue(() => chatCalls > 0 && sendsFor(appId).length === 0);
    await new Promise(resolve => setTimeout(resolve, 150));

    // Drop the socket while the model/turn is still running.
    fake.terminateAppSocket(appId);
    await waitForValue(() => fake.apps.get(appId)!.resumes.length === 1, { label: "RESUME after drop", timeout: 6000 });
    await waitForValue(() => qqHost().status({ accountId: String(ownerId), channel: "qq", instanceId: appId }) === "connected", { label: "host connected after reconnect", timeout: 4000 });

    // Let the original run finish after reconnect; the queued result must use the original msg_id.
    holder.release.resolve();
    await waitForValue(() => sendsFor(appId).length === 1, { label: "long task result after reconnect", timeout: 15000 });
    expect(sendsFor(appId)[0]).toMatchObject({ scope: "c2c", targetId: openId, body: { msg_id: "long-task-original-msg" } });
    expect(sendsFor(appId)[0].body.content).toContain("Mira QQ fixture answer");
    expect(fake.apps.get(appId)!.sends.some(x => x.body.msg_id !== "long-task-original-msg")).toBe(false);
  });

  qqTest("keeps A and B apart: A's held task finishing after B (and after A reconnect) still replies to A's message", async () => {
    const appA = "qq-app-ab-a";
    const appB = "qq-app-ab-b";
    await startQq(appA, "qq-secret-ab-a");
    await startQq(appB, "qq-secret-ab-b");
    const shared = "qq-ab-shared-user";
    const threadA = newThread("QQ A thread");
    const threadB = newThread("QQ B thread");
    bindQqDirect(appA, shared, threadA);
    bindQqDirect(appB, shared, threadB);
    const holder = { started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    holdRules.set("hold-A-fixture", holder);

    fake.dispatch(appA, "C2C_MESSAGE_CREATE", c2c(appA, "msg-A", shared, "hold-A-fixture task A"));
    await holder.started.promise;
    // A's connection drops and resumes while its task is running.
    fake.closeAppSocket(appA, 4009, "drop-A");
    await waitForValue(() => fake.apps.get(appA)!.resumes.length === 1, { label: "A RESUME", timeout: 6000 });
    await waitForValue(() => qqHost().status({ accountId: String(ownerId), channel: "qq", instanceId: appA }) === "connected", { timeout: 4000 });

    // B (same QQ user string, other bot instance) finishes first.
    fake.dispatch(appB, "C2C_MESSAGE_CREATE", c2c(appB, "msg-B", shared, "fast task B"));
    await waitForValue(() => sendsFor(appB).length === 1, { label: "B reply", timeout: 12000 });
    expect(sendsFor(appB)[0].body.msg_id).toBe("msg-B");
    expect(sendsFor(appA)).toHaveLength(0);

    holder.release.resolve();
    await waitForValue(() => sendsFor(appA).length === 1, { label: "A reply", timeout: 15000 });
    expect(sendsFor(appA)[0].body.msg_id).toBe("msg-A");
    expect(sendsFor(appA)[0].targetId).toBe(shared);
    expect(sendsFor(appA)[0].body.content).toContain("Mira QQ fixture answer");
    expect(sendsFor(appB)).toHaveLength(1);
    expect(sendsFor(appB)[0].body.msg_id).toBe("msg-B");
    // Different about thread history too.
    expect(threadService.getMessages(threadA, ownerId).some(m => JSON.stringify(m.parts).includes("task A"))).toBe(true);
    expect(threadService.getMessages(threadA, ownerId).some(m => JSON.stringify(m.parts).includes("task B"))).toBe(false);
    expect(threadService.getMessages(threadB, ownerId).some(m => JSON.stringify(m.parts).includes("task B"))).toBe(true);
    expect(threadService.getMessages(threadB, ownerId).some(m => JSON.stringify(m.parts).includes("task A"))).toBe(false);
  });

  qqTest("splits long text into ordered parts on one msg_id and shows the passive cap instead of dropping the tail", async () => {
    const appId = "qq-app-longtext";
    const secret = "qq-secret-longtext";
    await startQq(appId, secret);
    const openId = "qq-longtext-owner";
    const threadId = newThread("QQ long text");
    bindQqDirect(appId, openId, threadId);
    const expected = "LONG:" + "A".repeat(9000) + ":END";
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "long-text-msg", openId, "long-answer-chunks-fixture"));
    await waitForValue(() => sendsFor(appId).length === 3, { label: "three text chunks", timeout: 15000 });
    const chunks = sendsFor(appId);
    expect(chunks).toHaveLength(3);
    expect(chunks.map(x => x.body.msg_id)).toEqual(["long-text-msg", "long-text-msg", "long-text-msg"]);
    expect(new Set(chunks.map(x => x.body.msg_seq)).size).toBe(3);
    expect(chunks.map(x => x.body.content).join("")).toBe(expected);

    // Beyond the 4-reply passive cap the last slot carries a visible notice, so
    // the user learns the answer was cut instead of seeing a silent stop.
    const overApp = "qq-app-overlimit";
    await startQq(overApp, "qq-secret-overlimit");
    const overThread = newThread("QQ over limit");
    bindQqDirect(overApp, "qq-over-owner", overThread);
    fake.dispatch(overApp, "C2C_MESSAGE_CREATE", c2c(overApp, "over-limit-msg", "qq-over-owner", "over-limit-answer-fixture"));
    await waitForValue(() => sendsFor(overApp).length === 4, { label: "capped chunks with notice", timeout: 15000 });
    await new Promise(resolve => setTimeout(resolve, 300));
    const capped = sendsFor(overApp);
    expect(capped).toHaveLength(4);
    expect(new Set(capped.map(x => x.body.msg_seq)).size).toBe(4);
    expect(capped.every(x => x.body.msg_id === "over-limit-msg")).toBe(true);
    // Three content parts plus the notice; the notice names the limit and the way out.
    expect(capped.at(-1)!.body.content).toContain("可回桌面查看完整答复");
    expect(capped.at(-1)!.body.content).toContain("段未发送");
    expect(capped.slice(0, 3).every(x => !x.body.content.includes("段未发送"))).toBe(true);
    const row = getSqlite().prepare("SELECT state, code, next_part FROM pi_channel_deliveries ORDER BY rowid DESC LIMIT 1").get() as any;
    expect(row).toMatchObject({ state: "accepted", code: null, next_part: 4 });
  });

  qqTest("isolates QQ group @ threads from the owner private thread and ignores unmentioned group chatter", async () => {
    const appId = "qq-app-group";
    const secret = "qq-secret-group";
    await startQq(appId, secret);
    const ownerOpen = "qq-group-owner-private";
    const privateThread = newThread("QQ owner private");
    bindQqDirect(appId, ownerOpen, privateThread);
    const before = chatCalls;
    // Unmentioned full-mode group message is dropped at the adapter.
    fake.dispatch(appId, "GROUP_MESSAGE_CREATE", fake.groupAtMessage(appId, {
      id: "group-noise-1", userId: "qq-member-1", groupOpenid: "GROUP-A", content: "chatter", extra: { mentions: [] },
    }));
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(chatCalls).toBe(before);
    expect(sendsFor(appId)).toHaveLength(0);

    fake.dispatch(appId, "GROUP_AT_MESSAGE_CREATE", fake.groupAtMessage(appId, {
      id: "group-A-msg-1", userId: "qq-member-1", groupOpenid: "GROUP-A", content: "@bot hi",
    }));
    await waitForValue(() => sendsFor(appId).length === 1, { label: "group reply", timeout: 12000 });
    expect(sendsFor(appId)[0]).toMatchObject({ scope: "group", targetId: "GROUP-A", body: { msg_id: "group-A-msg-1" } });
    const bindings = listBindings(ownerId);
    const groupA = bindings.find(b => b.channel === "qq" && b.instanceId === appId && b.chatId === "GROUP-A");
    expect(groupA).toMatchObject({ kind: "group", audience: "group" });
    expect(groupA!.threadId).not.toBe(privateThread);
    expect(threadService.getMessages(privateThread, ownerId)).toHaveLength(0);
    expect(threadService.getMessages(groupA!.threadId, ownerId).some(m => m.role === "user" && JSON.stringify(m.parts).includes("@bot hi"))).toBe(true);

    // Another member in the same group continues the same group thread.
    fake.dispatch(appId, "GROUP_AT_MESSAGE_CREATE", fake.groupAtMessage(appId, {
      id: "group-A-msg-2", userId: "qq-member-2", groupOpenid: "GROUP-A", content: "@bot follow up",
    }));
    await waitForValue(() => sendsFor(appId).length === 2, { label: "second group reply", timeout: 12000 });
    expect(sendsFor(appId)[1]).toMatchObject({ scope: "group", targetId: "GROUP-A", body: { msg_id: "group-A-msg-2" } });
    const groupAgain = listBindings(ownerId).find(b => b.channel === "qq" && b.instanceId === appId && b.chatId === "GROUP-A");
    expect(groupAgain!.threadId).toBe(groupA!.threadId);

    // A different group (even with the same member) gets its own thread.
    fake.dispatch(appId, "GROUP_AT_MESSAGE_CREATE", fake.groupAtMessage(appId, {
      id: "group-B-msg-1", userId: "qq-member-1", groupOpenid: "GROUP-B", content: "@bot other group",
    }));
    await waitForValue(() => sendsFor(appId).length === 3, { label: "other group reply", timeout: 12000 });
    expect(sendsFor(appId)[2]).toMatchObject({ scope: "group", targetId: "GROUP-B", body: { msg_id: "group-B-msg-1" } });
    const groupB = listBindings(ownerId).find(b => b.channel === "qq" && b.instanceId === appId && b.chatId === "GROUP-B");
    expect(groupB!.threadId).not.toBe(groupA!.threadId);
    expect(groupB!.threadId).not.toBe(privateThread);
    expect(threadService.getMessages(privateThread, ownerId)).toHaveLength(0);
  });

  qqTest("receives QQ image and file attachments lazily after binding, staging references for the model", async () => {
    const appId = "qq-app-attach";
    const secret = "qq-secret-attach";
    await startQq(appId, secret);
    const ownerOpen = "qq-attach-owner";
    const foreignOpen = "qq-attach-foreign";
    const threadId = newThread("QQ attachment thread");
    bindQqDirect(appId, ownerOpen, threadId);
    const imageUrl = "https://multimedia.nt.qq.com.cn/download?appid=fixture&fileid=img-attach&rkey=abc&spec=0";
    const fileUrl = "https://multimedia.nt.qq.com.cn/download?appid=fixture&fileid=file-attach&rkey=def&spec=0";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const notes = Buffer.from("hello report");
    attachmentFixtures.set(imageUrl, { status: 200, contentType: "image/png", bytes: png });
    attachmentFixtures.set(fileUrl, { status: 200, contentType: "application/octet-stream", bytes: notes });

    // A foreign sender's attachment must not be downloaded or staged.
    const fetchBefore = attachmentFetchCount;
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", fake.c2cMessage(appId, {
      id: "attach-foreign", userId: foreignOpen, content: "not mine",
      attachments: [{ content_type: "image/png", filename: "secret.png", url: imageUrl, size: png.length }],
    }));
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(attachmentFetchCount).toBe(fetchBefore);
    expect(sendsFor(appId)).toHaveLength(0);

    const before = chatCalls;
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", fake.c2cMessage(appId, {
      id: "attach-owner", userId: ownerOpen, content: "请看附件",
      attachments: [
        { content_type: "image/png", filename: "photo.png", url: imageUrl, size: png.length },
        { content_type: "file", filename: "notes.txt", url: fileUrl, size: notes.length },
      ],
    }));
    await waitForValue(() => sendsFor(appId).length === 1, { label: "attachment reply", timeout: 15000 });
    expect(chatCalls).toBe(before + 1);
    expect(attachmentFetchCount).toBe(fetchBefore + 2);
    const messages = threadService.getMessages(threadId, ownerId);
    const userText = JSON.stringify(messages.find(m => m.role === "user")?.parts ?? []);
    expect(userText).toContain("[QQ附件]");
    expect(userText).toContain("photo.png");
    expect(userText).toContain("notes.txt");
    const modelInput = JSON.stringify(chatRequests.at(-1));
    expect(modelInput).toContain("photo.png");
    expect(modelInput).toContain("notes.txt");
    expect(sendsFor(appId)[0].body.content).toContain("Mira QQ fixture answer");
  });

  qqTest("stops, restarts, changes credentials and disables the instance without leaving old sockets active", async () => {
    const appId = "qq-app-lifecycle";
    const secret = "qq-secret-lifecycle";
    const { capability } = await startQq(appId, secret, "QQ lifecycle");
    activeCapabilities.push({ appId, capabilityId: capability.id });
    const openId = "qq-lifecycle-owner";
    const threadId = newThread("QQ lifecycle thread");
    bindQqDirect(appId, openId, threadId);
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "life-msg-1", openId, "first"));
    await waitForValue(() => sendsFor(appId).length === 1, { label: "first lifecycle reply", timeout: 12000 });
    expect(sendsFor(appId)[0].body.msg_id).toBe("life-msg-1");

    const stop = await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/stop`, headers: ownerHeaders });
    expect(stop.statusCode).toBe(200);
    expect(stop.json().data.status).toBe("stopped");
    await waitForValue(() => fake.openConnections(appId) === 0, { timeout: 3000 });
    const callsAfterStop = chatCalls;
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "life-msg-stopped", openId, "while stopped"));
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(chatCalls).toBe(callsAfterStop);
    expect(sendsFor(appId)).toHaveLength(1);

    const restart = await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/start`, headers: ownerHeaders });
    expect(restart.statusCode, restart.body).toBe(200);
    expect(restart.json().data.status).toBe("connected");
    await waitForValue(() => fake.openConnections(appId) === 1, { timeout: 3000 });
    // A fresh IDENTIFY, not a RESUME from the stopped instance's old session.
    expect(fake.apps.get(appId)!.identifies.length).toBe(2);
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "life-msg-2", openId, "second"));
    await waitForValue(() => sendsFor(appId).length === 2, { label: "restart reply", timeout: 12000 });
    expect(sendsFor(appId)[1].body.msg_id).toBe("life-msg-2");

    // Change AppID + AppSecret: the old socket must be invalidated and the new
    // credentials used only after an explicit start.
    const newApp = "qq-app-lifecycle-2";
    const newSecret = "qq-secret-lifecycle-2";
    fake.addApp(newApp, newSecret);
    const change = await app.inject({
      method: "PATCH", url: `/integrations/capabilities/${capability.id}`, headers: ownerHeaders,
      payload: { config: { appId: newApp, appSecret: newSecret } },
    });
    expect(change.statusCode, change.body).toBe(200);
    expect(change.json().data.capability.config.appId).toBe(newApp);
    expect(change.json().data.capability.config.appSecret).toBeUndefined();
    expect(JSON.stringify(change.json())).not.toContain(newSecret);
    await waitForValue(() => fake.openConnections(appId) === 0, { timeout: 3000 });
    expect(fake.openConnections(newApp)).toBe(0);

    const restartNew = await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/start`, headers: ownerHeaders });
    expect(restartNew.statusCode, restartNew.body).toBe(200);
    expect(restartNew.json().data.botId).toBe(newApp);
    activeCapabilities.push({ appId: newApp, capabilityId: capability.id });
    await waitForValue(() => fake.openConnections(newApp) === 1, { timeout: 3000 });
    // Bindings are keyed by instanceId/AppID, so the new app needs a binding for its own openid.
    const newOpen = "qq-lifecycle-owner-new";
    bindQqDirect(newApp, newOpen, newThread("QQ lifecycle new app"));
    fake.dispatch(newApp, "C2C_MESSAGE_CREATE", c2c(newApp, "life-msg-new", newOpen, "new app"));
    await waitForValue(() => sendsFor(newApp).length === 1, { label: "new app reply", timeout: 12000 });
    expect(sendsFor(newApp)[0].body.msg_id).toBe("life-msg-new");

    // Disabling the owning integration instance invalidates the socket too.
    const disable = await app.inject({
      method: "PATCH", url: `/integrations/instances/${capability.instanceId}`, headers: ownerHeaders,
      payload: { enabled: false },
    });
    expect(disable.statusCode, disable.body).toBe(200);
    await waitForValue(() => fake.openConnections(newApp) === 0, { timeout: 3000 });
    const status = await app.inject({ method: "GET", url: `/integrations/capabilities/${capability.id}/status`, headers: ownerHeaders });
    expect(status.json().data.enabled).toBe(false);
    expect(status.json().data.status).toBe("stopped");
    const startDisabled = await app.inject({ method: "POST", url: `/integrations/capabilities/${capability.id}/start`, headers: ownerHeaders });
    expect(startDisabled.statusCode).toBe(400);
  });

  qqTest("delivers an approved workspace file over QQ via channel_send with the original msg_id", async () => {
    const appId = "qq-app-outfile";
    const secret = "qq-secret-outfile";
    await startQq(appId, secret);
    const openId = "qq-outfile-owner";
    const threadId = newThread("QQ outbound file");
    const binding = bindQqDirect(appId, openId, threadId);
    const name = "report-qq-outfile.txt";
    planChannelFileSend(binding, name);
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "outfile-original-msg", openId, "把这次生成的文件发给我"));
    const pending = await waitForSendApproval();
    expect(pending.approval.toolId).toBe("channel_send");
    await decideDurableChat(pending.run, ownerId, pending.approval.id, true);
    await waitForValue(() => sendsFor(appId).some(x => x.body.msg_type === 7), { label: "QQ outbound file", timeout: 15000 });
    const media = sendsFor(appId).find(x => x.body.msg_type === 7)!;
    expect(media.body.msg_id).toBe("outfile-original-msg");
    expect(media.body.media?.file_info).toBeTruthy();
    expect(fake.apps.get(appId)!.uploads.at(-1)!.body).toMatchObject({ file_type: 4, file_name: name, srv_send_msg: false });
    await waitForValue(() => sendsFor(appId).some(x => x.body.msg_type === 0), { label: "final text after tool", timeout: 15000 });
    const rows = getSqlite().prepare("SELECT kind,state,code FROM pi_channel_deliveries ORDER BY rowid DESC LIMIT 5").all() as any[];
    expect(rows.find(r => r.kind === "file")).toMatchObject({ state: "accepted", code: null });
    expect(sendsFor(appId).every(x => x.body.msg_id === "outfile-original-msg")).toBe(true);
  });

  qqTest("revoking the binding during the file upload prevents sendRaw and returns non-retryable revoked", async () => {
    const appId = "qq-app-revoke-upload";
    const secret = "qq-secret-revoke-upload";
    await startQq(appId, secret);
    const openId = "qq-revoke-upload-owner";
    const threadId = newThread("QQ revoke during upload");
    const binding = bindQqDirect(appId, openId, threadId);
    const name = "revoke-during-upload.txt";
    planChannelFileSend(binding, name);
    const appState = fake.apps.get(appId)!;
    const uploadStarted = Promise.withResolvers<void>();
    const releaseUpload = Promise.withResolvers<void>();
    appState.uploadWait = async () => {
      uploadStarted.resolve();
      await releaseUpload.promise;
    };
    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "revoke-upload-msg", openId, "把文件发给我，上传过程中撤权"));
    const pending = await waitForSendApproval();
    await decideDurableChat(pending.run, ownerId, pending.approval.id, true);
    await uploadStarted.promise;
    expect(appState.uploads).toHaveLength(1);
    // The pre-approval "confirm on desktop" prompt is a normal text message;
    // what matters is that no media message is sent after revocation.
    const sendsBeforeRevoke = appState.sends.length;
    expect(appState.sends.filter(x => x.body.msg_type === 7)).toHaveLength(0);

    // Authorization is still valid until here; revoke while uploadMedia is in flight.
    await app.piChannels.unbind(ownerId, binding.id);
    releaseUpload.resolve();
    await waitForValue(() => {
      const row = getSqlite().prepare("SELECT state FROM pi_channel_deliveries WHERE kind='file' ORDER BY rowid DESC LIMIT 1").get() as { state?: string } | undefined;
      return row?.state === "failed";
    }, { label: "revoked file delivery fails", timeout: 12000 });
    const row = getSqlite().prepare("SELECT state, code FROM pi_channel_deliveries WHERE kind='file' ORDER BY rowid DESC LIMIT 1").get() as { state: string; code: string };
    expect(row).toMatchObject({ state: "failed", code: "revoked" });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(appState.sends).toHaveLength(sendsBeforeRevoke);
    expect(appState.sends.filter(x => x.body.msg_type === 7)).toHaveLength(0);
    appState.uploadWait = null;
  });
  qqTest("shows QQ C2C typing while the run is in flight and stops without consuming reply quota", async () => {
    const appId = "qq-app-typing";
    const secret = "qq-secret-typing";
    await startQq(appId, secret);
    const openId = "qq-typing-owner";
    const threadId = newThread("QQ typing");
    bindQqDirect(appId, openId, threadId);
    const holder = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    holdRules.set("typing-fixture-hold", { started, release: holder });

    fake.dispatch(appId, "C2C_MESSAGE_CREATE", c2c(appId, "typing-msg-1", openId, "typing-fixture-hold 请慢慢来"));
    await started.promise;

    // While the model is still generating, the platform sees input_notify only:
    await waitForValue(() => typingsFor(appId).length >= 1, { label: "QQ typing during run", timeout: 12000 });
    const typing = typingsFor(appId)[0];
    expect(typing).toMatchObject({
      scope: "c2c",
      targetId: openId,
      body: { msg_type: 6, msg_id: "typing-msg-1", input_notify: { input_type: 1, input_second: 45 } },
    });
    expect(sendsFor(appId)).toHaveLength(0);

    holder.resolve();
    await waitForValue(() => sendsFor(appId).length === 1, { label: "QQ final answer", timeout: 15000 });
    const answer = sendsFor(appId)[0];
    expect(answer.body).toMatchObject({ msg_type: 0, msg_id: "typing-msg-1" });
    expect(answer.body.content).toContain("Mira QQ fixture answer");

    // Typing stops once the answer is delivered and never consumes the 4-reply quota:
    const typingCount = typingsFor(appId).length;
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(typingsFor(appId)).toHaveLength(typingCount);
    expect(sendsFor(appId)).toHaveLength(1);
    // A second answer to the same msg_id still fits the passive quota.
    const binding = app.piChannels.bind(ownerId, {
      channel: "qq", instanceId: appId, kind: "direct", chatId: openId, senderId: openId, threadId, asOwner: true,
    });
    const extra = await app.piChannels.get(ownerId)!.send(
      { accountId: String(ownerId), channel: "qq", instanceId: appId },
      { deliveryId: "typing-msg-1-extra", replyTo: "typing-msg-1",
        target: { kind: "direct", chatId: openId }, text: "第二条答复" },
    );
    expect(extra.status, JSON.stringify(extra)).toBe("accepted");
    expect(binding.id).toBeTruthy();
  });
});
