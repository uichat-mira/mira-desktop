/// <reference lib="es2024.promise" />
import { installWeixin } from "../weixin/routes";
import { identity, read, saveLogin } from "../weixin/store";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createCipheriv, randomBytes, createHash } from "node:crypto";
import { wecomAdapter } from "../wecom/channel-adapter";
import { WSClient } from "@wecom/aibot-node-sdk";
import { installWecomRobots } from "../wecom/smart-robot";
import { wecomSettingsRepository } from "@/db/repositories/wecom-settings.repository";
import { integrationInstancesRepository } from "@/db/repositories/integration-instances.repository";
import { integrationCapabilitiesRepository } from "@/db/repositories/integration-capabilities.repository";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import type { AdapterContext, ChannelInstance, InboundMessage, OutboundMessage } from "@ui-chat-mira/pi-channel";
import { getSqlite, resetDatabaseClients } from "@/db";
import { OfficeError, type OfficeCli } from "../wecom-office/cli";
import { officePrefix, officeMethod } from "../wecom-office/operations";
import { initializeAuthDatabase, createLocalLoginAccessToken } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { replaceContextPreferences } from "@/db/repositories/context-preferences";
import { configureAgentRunPersistence, agentRunStore } from "@/agent/run-store";
import { activeTrajectorySource, cancelDurableChat, decideDurableChat, hasActiveDurableChat, readDurableChatRun } from "@/agent/durable-runtime/chat-transport";
import { getToolImplementation } from "@/harness/registry";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { submitHostChat } from "@/routes/proxy-provider/host-chat.js";
import { threadService } from "@/services/thread.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { bindThread, initializeChannelTables, listBindings, resolveBinding, setRemoteApproval, unbindThread } from "./bindings";
import type { ChannelResult } from "./host";
import { channelReplyText } from "./reply";
import Fastify from "fastify";
import { installPiChannels } from "./routes";
import { memoryService } from "@/memory/runtime";
import { FileMemoryRepository } from "@/memory/file-memory.repository";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger";
import { MemoryService } from "@/memory/memory.service";
import { privateAgentWorkspaceService } from "@/services/agent-workspace.service";
import { roleService } from "@/services/role.service";
import { utilityModel } from "@/language-models/utility-model";
import {
  clearExternalMcpServers, connectExternalMcpServer, createExternalMcpServer, discoverExternalMcpServer,
  initializeExternalMcpDatabase, updateExternalMcpAccess,
} from "@/mcp/external";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import { MAX_UPLOAD_FILE_BYTES } from "@/constants/knowledge-base";
import { inspectFile } from "./delivery-file";
import { availableTargets, connectDelivery, deliveryReceipt, restoreDeliveries, targetId } from "./delivery";
import { inboundEvent } from "./inbox";
import { offerApproval, submitDecision } from "./approval";
import * as transport from "@/agent/durable-runtime/chat-transport";
import * as invocation from "@/agent/durable-runtime/invocation";
import { menuSession } from "./commands";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";

const testUploads = vi.hoisted(() => {
  const previous = process.env.UI_CHAT_ATTACHMENTS_DIR;
  const folder = process.cwd() + "/../.test-artifact/pi-channel/uploads-" + crypto.randomUUID();
  process.env.UI_CHAT_ATTACHMENTS_DIR = folder;
  return { previous, folder };
});

const root = createTimestampedTestArtifactPath("pi-channel", "host");
const calls: string[] = [];
let nextAnswer05: string | undefined;
const toolPlan: Array<{ name: string; args: Record<string, unknown>; text?:string; usePreparedFile?:boolean }> = [];
const slowAnswer = Promise.withResolvers<void>();
let pause09: ReturnType<typeof Promise.withResolvers<void>> | undefined;
let pausePreset: ReturnType<typeof Promise.withResolvers<void>> | undefined;
const heldTool = Promise.withResolvers<void>();
const model = http.createServer((req, res) => {
  let raw = "";
  req.on("data", chunk => raw += chunk);
  req.on("end", async () => {
    const body = JSON.parse(raw);
    calls.push(raw);
    if (raw.includes("run-09-")) await pause09?.promise;
    if (raw.includes("check preset")) await pausePreset?.promise;
    if (JSON.stringify(body.messages.at(-1)).includes("revoke-fixture")) await slowAnswer.promise;
    if (JSON.stringify(body.messages.at(-1)).includes("inflight-binding-test")) await heldTool.promise;
    const edit = JSON.stringify(body.messages.at(-1)).includes("approval-fixture");
    const packet = (delta: unknown, finish_reason: string | null) => res.write("data: " + JSON.stringify({
      id: "local", object: "chat.completion.chunk", created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + "\n\n");
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const next = toolPlan.shift();
    if (next) {
      if (next.text) packet({role:"assistant",content:next.text},null);
      if (next.usePreparedFile) {
        const response = body.messages.filter((m:{role:string})=>m.role==="tool").at(-2)?.content ?? "";
        const json = response.slice(response.indexOf("{"));
        if (json.startsWith("{")) next.args.file = JSON.parse(json).file;
      }
      packet({ role: "assistant", tool_calls: [{
        index: 0, id: "call-" + calls.length, type: "function",
        function: { name: next.name, arguments: JSON.stringify(next.args) },
      }] }, null);
    } else if (edit) {
      packet({ role: "assistant", tool_calls: [{
        index: 0, id: "tool-edit", type: "function",
        function: { name: "edit", arguments: JSON.stringify({
          path: "note.txt", edits: [{ oldText: "before", newText: "after" }],
        }) },
      }] }, null);
    } else {
      packet({ role: "assistant", content: nextAnswer05 ?? "Local answer" }, null);
      nextAnswer05=undefined;
    }
    packet({}, edit || next ? "tool_calls" : "stop");
    res.end("data: [DONE]\n\n");
  });
});
let userId: number;
let workspaceId: string;
let config: ChannelInstance;
const address = { channel: "wecom", instanceId: "robot", kind: "direct", chatId: "peer", senderId: "peer", topicId: "a" } as const;
const target = { kind: "direct", chatId: "peer", topicId: "a" } as const;
const bind = (threadId: string) => bindThread(userId, { ...address, threadId, asOwner: true });
const newThread = () => threadService.createThread({ userId, title: "Test channel", workspaceId, toolApprovalThreshold: "off" }).id;
const history = (id: string) => threadService.getMessages(id, userId);
const settled = (id: string) => vi.waitFor(() => expect(hasActiveDurableChat(id, userId)).toBe(false), { timeout: 6000 });

async function openHost(instance = config, cli?: (robot:string,signal:AbortSignal)=>Promise<OfficeCli>,
  feishu?: { open: Parameters<typeof installPiChannels>[2]; login: Parameters<typeof installPiChannels>[3] }) {
  let ctx: AdapterContext;
  const results = new Map<string, ChannelResult>();
  const app = Fastify();
  if (cli || feishu) app.addHook("preHandler",async req=>{req.authUser=userRepository.findById(userId)!;});
  installPiChannels(app, cli, feishu?.open, feishu?.login, feishu ? async () => {} : undefined);
  await app.ready();
  const manager = app.piChannels.attach(userId, {
    async loadAdapter() {
      return { async connect(context) {
        ctx = context;
        return { async close() {}, async send() { throw Error("No outbound transport"); } };
      } };
    },
    async getCredential() { throw Error("No credentials"); },
    async readState() { return undefined; },
    async writeState() {},
  }, async (_scope, message, result) => { results.set(message.eventId, result); });
  expect(await manager.start(instance)).toBe("connected");
  return {
    app, manager,
    async send(text: string, eventId: string = crypto.randomUUID(), overrides: Partial<InboundMessage> = {}) {
      results.delete(eventId);
      await ctx.receive({ eventId, senderId: "peer", target, text, ...overrides });
      return results.get(eventId);
    },
  };
}

beforeAll(async () => {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "note.txt"), "before");
  vi.stubEnv("DATABASE_URL", "file:" + path.join(root, "host.sqlite"));
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", crypto.randomUUID());
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  initializeChannelTables();
  initializeHarnessRuntime();
  configureAgentRunPersistence({
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
    complete: agentRunRepository.complete.bind(agentRunRepository),
  });
  userId = userRepository.create({ username: "channel-user", passwordHash: "hash", role: "user", isActive: true }).id;
  workspaceId = threadService.createChatWorkspace({ userId, name: "Local", rootPath: root }).id;
  config = { ...address, enabled: true, credentialRef: "local-only", accountId: String(userId) };
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  fixtureMainModel(userId, "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1", "gpt-4o");
});
afterAll(async () => {
  model.closeAllConnections();
  await new Promise<void>(resolve => model.close(() => resolve()));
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

it("identifies only fresh WeCom DMs and forgets the sender on binding or logout", async () => {
  const instanceId = "discover-wecom";
  const { app, manager, send } = await openHost({ ...config, instanceId });
  const before = calls.length;
  const peer = { senderId: "callback-user", target: { kind: "direct", chatId: "callback-user" } } as const;
  try {
    await send("unmentioned", "no-mention", { ...peer, target: { kind: "group", chatId: "team" } });
    await send("", "old-button", { ...peer, action: { menuId: "stale", key: "select" } });
    expect(manager.pendingPeers()).toEqual([]);
    await send("hello", "first-contact", peer);
    await send("second", "repeat-contact", peer);
    expect(manager.pendingPeers()).toEqual([{
      channel: "wecom", instanceId, senderId: "callback-user", receivedAt: expect.any(Number),
    }]);
    const threadId = newThread();
    const link = app.piChannels.bind(userId, {
      channel: "wecom", instanceId, kind: "direct", chatId: peer.senderId,
      senderId: peer.senderId, threadId, asOwner: true,
    });
    expect(manager.pendingPeers()).toEqual([]);
    await send("hello", "first-contact", peer);
    expect(calls).toHaveLength(before);
    expect(history(threadId)).toEqual([]);
    expect(await send("/status", "new-contact", peer)).toMatchObject({ outcome: "idle" });
    await app.piChannels.unbind(userId, link.id);
    await send("new request", "after-unbind", peer);
    expect(manager.pendingPeers()).toHaveLength(1);
    await app.piChannels.logout(userId);
    expect(manager.pendingPeers()).toEqual([]);
  } finally {
    await app.close();
  }
});

it("requires the exact owner, instance, sender, chat kind and topic; switching invalidates old events", async () => {
  const before = calls.length;
  const { app, manager, send } = await openHost();
  const thread = newThread();
  await expect(manager.start({ ...config, accountId: "other" })).rejects.toThrow(/owner/);
  expect(await send("unbound", "pre-bind")).toBeUndefined();
  bind(thread);
  expect(await send("unbound", "pre-bind")).toBeUndefined();
  const other = await openHost({ ...config, instanceId: "other-bot" });
  expect(await other.send("wrong instance")).toBeUndefined();
  await other.app.close();
  expect(await send("wrong sender", undefined, { senderId: "stranger" })).toBeUndefined();
  // A real group can share a textual ID with a DM but never its transcript.
  expect(await send("/status", undefined, { target: { ...target, kind: "group" }, mentioned: true }))
    .toMatchObject({ outcome: "idle" });
  expect(resolveBinding(userId, { ...address, kind: "group" })?.threadId).not.toBe(thread);
  expect(await send("wrong thread", undefined, { target: { ...target, topicId: "b" } })).toBeUndefined();
  expect(await send("wrong chat", undefined, { target: { ...target, chatId: "other" } })).toBeUndefined();
  expect(await send("/status", "status-one")).toMatchObject({ outcome: "idle" });
  const next = bind(newThread());
  expect(await send("replay", "status-one")).toBeUndefined();
  expect(await send("/status")).toMatchObject({ outcome: "idle" });
  unbindThread(userId, next.id);
  expect(await send("after unbind")).toBeUndefined();
  expect(history(thread)).toHaveLength(0);
  expect(history(next.threadId)).toHaveLength(0);
  expect(calls).toHaveLength(before);
  await app.close();
});

it("admits one concurrent event, survives a DB reopen and appends to the canonical Host tail", async () => {
  const before = calls.length;
  const thread = newThread();
  bind(thread);
  const first = await openHost();
  await Promise.all([first.send("one", "evt-1"), first.send("one", "evt-1")]);
  await settled(thread);
  const event = inboundEvent(userId, config, "evt-1").read()!;
  expect(event).toMatchObject({ threadId: thread, outcome: "submitted" });
  expect(agentRunRepository.get(event.runId!)).toMatchObject({ status: "completed", threadId: thread });
  expect(calls).toHaveLength(before + 1);
  const original = history(thread);
  expect(original.map(m => m.content)).toEqual(["one", "Local answer"]);
  await first.app.close();
  agentRunStore.clear();
  resetDatabaseClients();
  initializeChannelTables();
  const second = await openHost();
  expect(await second.send("one", "evt-1")).toMatchObject({ replayed: true, runId: event.runId });
  expect(await second.send("two", "evt-2")).toMatchObject({ outcome: "submitted" });
  await settled(thread);
  const messages = history(thread);
  expect(messages.slice(0, 2)).toEqual(original);
  expect(messages[2].metadata.lineage).toMatchObject({ parentId: original[1].id });
  expect(calls).toHaveLength(before + 2);
  expect(calls.at(-1)).toContain("Local answer");
  console.log("MPC-02 evidence", ["evt-1", "evt-2"].map(id => {
    const entry = inboundEvent(userId, config, id);
    const row = entry.read()!;
    return [entry.key.slice(0, 10), row.threadId!.slice(0, 10), row.runId!.slice(0, 10)].join("/");
  }));
  await second.app.close();
}, 15000);

it("does not overwrite a desktop append or admit a turn revoked during preflight", async () => {
  const before = calls.length;
  const { app, send } = await openHost();
  const thread = newThread();
  const binding = bind(thread);
  const pending = send("race");
  threadService.createMessage(thread, userId, { role: "user", content: "desktop", parts: [{ type: "text", text: "desktop" }] });
  expect(await pending).toMatchObject({ outcome: "conflict" });
  unbindThread(userId, binding.id);
  const empty = newThread();
  bind(empty);
  const revoked = send("revoked", "switch-race");
  const replacement = newThread();
  bind(replacement);
  expect(await revoked).toBeUndefined();
  expect(await send("revoked", "switch-race")).toBeUndefined();
  expect(history(empty)).toHaveLength(0);
  expect(history(replacement)).toHaveLength(0);
  expect(history(thread).map(m => m.content)).toEqual(["desktop"]);
  expect(calls).toHaveLength(before);
  await app.close();
});

it("shows progress, refuses concurrent turns, directs approval to Desktop and confirms native cancellation", async () => {
  const thread = newThread();
  bind(thread);
  const { app, send } = await openHost();
  const desktop = await submitHostChat({
    userId, provider: "default", isRemoteCaller: false,
    body: {
      id: thread, clientRequestId: crypto.randomUUID(),
      messages: [{ role: "user", parts: [{ type: "text", text: "approval-fixture" }] }],
    },
  });
  desktop.stream.destroy();
  const runId = desktop.run.id;
  try {
    expect(await send("another", "busy")).toMatchObject({ outcome: "busy", runId });
    await vi.waitFor(async () => {
      expect(await send("/status")).toMatchObject({ outcome: "desktop_approval", runStatus: "waiting_approval", runId });
    }, { timeout: 5000 });
    expect(await send("/approve")).toEqual({ outcome: "unsupported" });
    expect(await send("more")).toMatchObject({ outcome: "desktop_approval" });
    expect(await send("/stop", "cancel-1")).toMatchObject({ outcome: "settled", runStatus: "cancelled", runId });
    expect(agentRunRepository.get(runId)?.status).toBe("cancelled");
    expect(await send("another", "busy")).toMatchObject({ replayed: true, runId });
    expect(history(thread)).toHaveLength(2);
    expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe("before");
  } finally {
    const run = agentRunRepository.findUnsettledDurableRun(thread, userId);
    if (run && activeTrajectorySource(run) !== undefined) await cancelDurableChat(run, userId);
    await app.close();
  }
}, 12000);

it.each(["direct", "group", "MPC-09 callback"] as const)("recovers the original %s run without another model turn", async kind => {
  const room = { ...target, kind:"group" as const, chatId: "recover-room" };
  const submit = kind === "group" ? { target: room, mentioned: true, senderId: "alice" } : {};
  const control = kind === "group" ? { ...submit, senderId: "bob" } : {};
  if (kind !== "group") bind(newThread());
  const eventId = "evt-interrupted-" + kind;
  const { app, send } = await openHost();
  const before = calls.length;
  getSqlite().exec("CREATE TEMP TRIGGER fail_settle BEFORE UPDATE ON agent_runs WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'interrupted'); END;");
  let runId: string;
  try {
    runId = (await send("recover", eventId, submit))!.runId!;
    await vi.waitFor(() => expect(activeTrajectorySource(agentRunRepository.get(runId)!)).toBeUndefined(), { timeout: 6000 });
    expect(agentRunRepository.get(runId)?.status).toBe("running");
  } finally {
    getSqlite().exec("DROP TRIGGER IF EXISTS fail_settle");
  }
  agentRunStore.clear();
  resetDatabaseClients();
  initializeChannelTables();
  const thread = agentRunRepository.get(runId)!.threadId;
  expect(await send("recover", eventId, submit)).toMatchObject({ replayed: true, runId });
  expect(await send("/status", undefined, control)).toMatchObject({ outcome: "interrupted", runId });
  expect(await send("/stop", undefined, control)).toMatchObject({ outcome: "unavailable" });
  if (kind === "MPC-09 callback") {
    const {channelRunAction} = await import("./host");
    const receipt = resolveBinding(userId,address)!;
    const resume = () => channelRunAction(userId,receipt,"09-restart",{type:"resume",runId});
    expect(await resume()).toMatchObject({outcome:"recovered",runId});
    expect(await resume()).toMatchObject({replayed:true,runId});
  } else {
    expect(await send("/resume", undefined, control)).toMatchObject({ outcome: "recovered", runId });
  }
  await settled(thread);
  expect(agentRunRepository.get(runId)?.status).toBe("completed");
  expect(calls).toHaveLength(before + 1);
  expect(history(thread).map(m => m.content)).toEqual(["recover", "Local answer"]);
  await app.close();
}, 15000);

it("opens a shared thread on the first mention, with separate groups, topics and private chats", async () => {
  const { app, send } = await openHost();
  const room = { ...address, kind: "group" as const, chatId: "invited" };
  const groupTarget = { ...target, kind: room.kind, chatId: room.chatId };
  const group = { target: groupTarget, mentioned: true };
  try {
    expect(await send("not for bot", undefined, { target: groupTarget })).toBeUndefined();
    expect(resolveBinding(userId, room)).toBeUndefined();
    await Promise.all(["alice", "bob"].map(senderId => send("/status", undefined, { ...group, senderId })));
    const bound = resolveBinding(userId, room)!;
    expect(bound).toMatchObject({ audience: "group" });
    expect(listBindings(userId).filter(x => x.chatId === room.chatId)).toHaveLength(1);
    expect(resolveBinding(userId, { ...room, senderId: "alice" })).toMatchObject({ id: bound.id, senderId: "alice" });
    expect(await send("team context", "first-public", { ...group, senderId: "alice" })).toMatchObject({ outcome: "submitted" });
    await settled(bound.threadId);
    expect(await send("continue", undefined, { ...group, senderId: "bob" })).toMatchObject({ outcome: "submitted" });
    await settled(bound.threadId);
    expect(calls.at(-1)).toContain("team context");
    expect(await send("/status", undefined, { ...group, senderId: "new-member" })).toMatchObject({ runStatus: "completed" });
    const roots = new Set([threadService.getEffectiveAgentWorkspaceRoot(bound.threadId, userId)]);
    for (const other of [{ ...groupTarget, topicId: "b" }, { ...groupTarget, chatId: "other-room" }]) {
      expect(await send("/status", undefined, { ...group, target: other })).toMatchObject({ outcome: "idle" });
      const sibling = resolveBinding(userId, { ...address, ...other })!;
      roots.add(threadService.getEffectiveAgentWorkspaceRoot(sibling.threadId, userId));
      expect(history(sibling.threadId)).toEqual([]);
    }
    expect(roots.size).toBe(3);
    expect(roots.has(root)).toBe(false);
    expect(await send("private", undefined, { senderId: "alice", target: { kind: "direct", chatId: "alice" } })).toBeUndefined();
    unbindThread(userId, bound.id);
    expect(await send("old", "first-public", group)).toBeUndefined();
    expect(resolveBinding(userId, room)).toBeUndefined();
    expect(() => bind(bound.threadId)).toThrow(/audience/);
    expect(() => bindThread(userId, { ...room, threadId: bound.threadId, chatId: "different" })).toThrow(/audience/);
  } finally {
    await app.close();
  }
}, 15000);

function isolateChannelMemory(name: string) {
  const memoryRoot = path.join(root, name);
  const isolated = new MemoryService(new FileMemoryRepository(memoryRoot),
    { propose: async () => [] }, new FileMemoryTurnLedger(memoryRoot));
  const access = vi.spyOn(memoryService, "accessState").mockImplementation(id => isolated.accessState(id));
  const read = vi.spyOn(memoryService, "buildContextSync").mockImplementation(id => isolated.buildContextSync(id));
  const projection = vi.spyOn(memoryService, "projectionState").mockImplementation(id => isolated.projectionState(id));
  return { isolated, read, access, projection, restore() {
    projection.mockRestore();
    read.mockRestore();
    access.mockRestore();
  } };
}

it("keeps personal memory out of group and guest turns and locks a guest transcript to its peer", async () => {
  const { app, send } = await openHost();
  const guestId = newThread(), roomId = newThread();
  const guest = { ...address, senderId: "other", chatId: "other", threadId: guestId };
  const room = { ...address, kind: "group" as const, chatId: "room-memory", threadId: roomId };
  const memory = isolateChannelMemory("private-audience");
  try {
    await memory.isolated.createManual(userId, { kind: "preference", content: "OWNER-ONLY-CANARY" });
    const restricted = bindThread(userId, guest);
    bindThread(userId, room);
    const group = { target: { ...target, kind: room.kind, chatId: room.chatId }, mentioned: true };
    await send("group request", "group-memory", group);
    await settled(roomId);
    expect(calls.at(-1)).toContain("group request");
    expect(calls.at(-1)).not.toContain("OWNER-ONLY-CANARY");
    const other = { target: { ...target, chatId: guest.chatId }, senderId: guest.senderId };
    await send("guest request", "guest-memory", other);
    await settled(guestId);
    expect(calls.at(-1)).toContain("guest request");
    expect(calls.at(-1)).not.toContain("OWNER-ONLY-CANARY");
    await send("guest follow-up", "guest-follow", other);
    await settled(guestId);
    expect(calls.at(-1)).toContain("guest request");
    expect(calls.at(-1)).toContain("guest follow-up");
    for (const raw of calls.slice(-3)) {
      const request = JSON.parse(raw);
      expect(raw).not.toMatch(/OWNER-ONLY-CANARY|recordCount|memoryProjection|长期记忆：/);
      expect(request.tools?.map((tool: { function: { name: string } }) => tool.function.name) ?? [])
        .not.toEqual(expect.arrayContaining([expect.stringMatching(/^(?:memory|session_search)(?:_|$)/)]));
    }
    expect(memory.read).not.toHaveBeenCalled();
    expect((await memory.isolated.getOverview(userId)).records).toHaveLength(1);
    const count = calls.length;
    threadService.createMessage(roomId, userId, { role: "user", content: "desktop-only",
      parts: [{ type: "text", text: "desktop-only" }] });
    expect(await send("continue", "after-desktop", group)).toBeUndefined();
    expect(calls).toHaveLength(count);
    unbindThread(userId, restricted.id);
    expect(() => bindThread(userId, { ...address, threadId: guestId })).toThrow(/audience/);
    expect(() => bindThread(userId, { ...room, topicId: "different" })).toThrow(/audience/);
    const ownerId = newThread();
    bind(ownerId);
    await send("owner request", "owner-memory");
    await settled(ownerId);
    expect(calls.at(-1)).toContain("OWNER-ONLY-CANARY");
    expect(() => bindThread(userId, { ...guest, threadId: ownerId })).toThrow();
  } finally {
    memory.restore();
    await app.close();
  }
}, 15000);

it("lets a second group member inspect and stop the group run but not a different group run", async () => {
  const { app, send } = await openHost();
  const threadId = newThread();
  const room = { ...address, kind: "group" as const, chatId: "controls", threadId };
  const group = { mentioned: true, target: { ...target, kind: room.kind, chatId: room.chatId } };
  bindThread(userId, room);
  bindThread(userId, { ...room, chatId: "second", threadId: newThread() });
  try {
    const { runId } = (await send("approval-fixture", "room-run", group))!;
    await vi.waitFor(async () => expect(await send("/status", undefined, group))
      .toMatchObject({ outcome: "desktop_approval", runId }), { timeout: 5000 });
    expect(await send("/status", undefined, group)).toMatchObject({ runId });
    const other = { ...group, senderId: "other" };
    expect(await send("/status", undefined, other)).toMatchObject({ runId, outcome: "desktop_approval" });
    const second = { ...other, target: { ...group.target, chatId: "second" } };
    expect(await send("/status", "room-run", second)).toBeUndefined();
    expect(await send("/stop", undefined, second)).toMatchObject({ outcome: "idle" });
    expect(agentRunRepository.findUnsettledDurableRun(threadId, userId)?.id).toBe(runId);
    expect(await send("/stop", undefined, other)).toMatchObject({ outcome: "settled", runId, runStatus: "cancelled" });
  } finally {
    const run = agentRunRepository.findUnsettledDurableRun(threadId, userId);
    if (run) await cancelDurableChat(run, userId);
    await app.close();
  }
}, 12000);

it("rolls back both messages and the run if the event cannot commit, then admits one retry", async () => {
  const thread = newThread();
  bind(thread);
  const { app, send } = await openHost();
  const before = calls.length;
  getSqlite().exec("CREATE TEMP TRIGGER fail_event BEFORE INSERT ON pi_channel_inbox BEGIN SELECT RAISE(ABORT,'event failure'); END;");
  try {
    await expect(send("retry", "evt-rollback")).rejects.toThrow(/event failure/);
    expect(history(thread)).toEqual([]);
    expect(agentRunRepository.findUnsettledDurableRun(thread, userId)).toBeUndefined();
    expect(inboundEvent(userId, config, "evt-rollback").read()).toBeUndefined();
    expect(calls).toHaveLength(before);
  } finally {
    getSqlite().exec("DROP TRIGGER IF EXISTS fail_event");
  }
  expect(await send("retry", "evt-rollback")).toMatchObject({ outcome: "submitted" });
  await settled(thread);
  expect(calls).toHaveLength(before + 1);
  await app.close();
});

it("disconnects account listeners on logout and service shutdown", async () => {
  const instance = await openHost();
  await instance.app.piChannels.logout(userId);
  expect(instance.manager.status(config)).toBe("stopped");
  await expect(instance.send("stale")).rejects.toThrow();
  await instance.app.close();
  const next = await openHost();
  await next.app.close();
  expect(next.manager.status(config)).toBe("stopped");
  await expect(next.send("after shutdown")).rejects.toThrow();
});

it("admits only one of two distinct concurrent turns and never replays a busy turn later", async () => {
  const { app, send } = await openHost();
  const thread = newThread();
  bind(thread);
  const before = calls.length;
  const outcomes = await Promise.all([send("first", "concurrent-a"), send("second", "concurrent-b")]);
  expect(outcomes.map(result => result?.outcome).sort()).toEqual(["busy", "submitted"]);
  await settled(thread);
  const loser = outcomes[0]?.outcome === "busy" ? "concurrent-a" : "concurrent-b";
  expect(await send("retry", loser)).toMatchObject({ outcome: "busy", replayed: true });
  expect(history(thread)).toHaveLength(2);
  expect(calls).toHaveLength(before + 1);
  await app.close();
});

// Use the same ws implementation as the installed SDK. No live bot or second client.
async function wecomGateway() {
  const sdk = createRequire(import.meta.url).resolve("@wecom/aibot-node-sdk");
  const { WebSocketServer } = createRequire(sdk)("ws");
  const gateway = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(gateway, "listening");
  let socket: WebSocket;
  const frames: Array<{ cmd: string; headers: { req_id: string }; body: Record<string, unknown> }> = [];
  const rawFrames: typeof frames = [];
  const control = { auth: 0, send: 0, subscriptions: 0, drop: false };
  gateway.on("connection", (peer: WebSocket) => {
    socket = peer;
    peer.addEventListener("message", event => {
      const frame = JSON.parse(String(event.data));
      const { cmd, headers, body } = frame;
      let errcode = control.send;
      let payload = {};
      if (cmd === "aibot_subscribe") {
        control.subscriptions++;
        errcode = body.bot_id === "bot-ws" && body.secret === "secret-local-fixture" ? control.auth : 40014;
      } else {
        rawFrames.push(frame);
        // Logical chat items delivered to the user: a stream card is only a
        // delivered message on finish=true (and empty placeholder cleanup has
        // no text bubble). Wire updates stay observable in rawFrames.
        const stream = body && typeof body === "object"
          ? (body as { stream?: { finish?: unknown; content?: unknown } }).stream : undefined;
        if (!stream || (stream.finish === true && typeof stream.content === "string" && stream.content.length > 0)) {
          frames.push(frame);
        }
        if (control.drop) {
          control.drop = false;
          peer.close();
          return;
        }
        if (cmd === "aibot_upload_media_init") payload = { upload_id: "upload" };
        if (cmd === "aibot_upload_media_finish") payload = { media_id: "media", type: "file" };
      }
      peer.send(JSON.stringify({ headers, errcode, errmsg: errcode ? "secret-local-fixture" : "ok", body: payload }));
    });
  });
  return {
    frames, rawFrames, control, wsUrl: "ws://127.0.0.1:" + gateway.address().port,
    disconnect() { socket.close(); },
    click(msgid: string, card: {task_id:string}, key:string, userid = "peer", group?:string) {
      socket.send(JSON.stringify({cmd:"aibot_event_callback",headers:{req_id:"req-"+msgid},
        body:{msgid,from:{userid},aibotid:"bot-ws",chattype:group?"group":"single",chatid:group,
          msgtype:"event",event:{eventtype:"template_card_event",task_id:card.task_id,event_key:key}}}));
    },
    post(msgid: string, content: string | Record<string, unknown>, group?: string, userid = "peer", aibotid = "bot-ws") {
      socket.send(JSON.stringify({
        cmd: "aibot_msg_callback", headers: { req_id: "req-" + msgid },
        body: {
          msgid, from: { userid }, aibotid, chattype: group ? "group" : "single",
          chatid: group, ...(typeof content === "string" ? { msgtype: "text", text: { content } } : content),
        },
      }));
    },
    async close() {
      for (const peer of gateway.clients) peer.terminate();
      await new Promise<void>(resolve => gateway.close(resolve));
    },
  };
}

it("uses the WeCom SDK with authorized Host threads, original replies, media, receipts and reconnection", async () => {
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const instance = integrationInstancesRepository.create({
    provider: "wecom", name: "Tenant", enabled: true, isDefault: false, config: {},
  });
  const robot = integrationCapabilitiesRepository.create({
    instanceId: instance.id, provider: "wecom", type: "wecom.smart_robot", name: "Mira",
    enabled: true, isDefault: false, runtime: {},
    config: { botId: "bot-ws", secret: "secret-local-fixture", mentionName: "Mira", replyMode: "stream" },
  });
  const scope = { channel: "wecom", accountId: String(userId), instanceId: "bot-ws" } as const;
  const dm = { kind: "direct", chatId: "peer" } as const;
  const direct = newThread();
  const address = { channel: scope.channel, instanceId: scope.instanceId };
  const dmBinding = bindThread(userId, { ...address, ...dm, senderId: "peer", threadId: direct });
  const room = { ...address, kind: "group" as const, chatId: "room", senderId: "new-member" };
  const before = calls.length;
  const gateway = await wecomGateway();
  const { frames, control, post } = gateway;
  const app = Fastify();
  installPiChannels(app);
  installWecomRobots(app, async options => new WSClient({ ...options, wsUrl: gateway.wsUrl }));
  const robots = app.wecomRobots;
  const start = () => robots.start(userId, robot.id);
  const state = () => robots.status(userId, robot.id);
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
  try {
    await app.ready();
    expect(await start()).toMatchObject({ status: "connected", hasSecret: true, lastError: null });
    await start();
    expect(control.subscriptions).toBe(1);
    await expect(robots.start(userId + 1, robot.id)).rejects.toThrow(/another account/);
    post("wrong-bot", "hello", undefined, "peer", "other");
    post("wrong-dm", "hello", undefined, "stranger");
    post("dm", "private");
    post("dm", "private");
    await wait(() => expect(frames).toHaveLength(1));
    expect(frames[0]).toMatchObject({
      cmd: "aibot_respond_msg", headers: { req_id: "req-dm" },
      body: { msgtype: "stream", stream: { finish: true, content: "Local answer" } },
    });
    expect(history(direct).map(m => m.content)).toEqual(["private", "Local answer"]);
    post("plain", "public", "room");
    post("partial", "@MiraFake public", "room");
    post("other", "@Other public", "elsewhere");
    post("group", "@Mira public", "room", "new-member");
    await wait(() => expect(frames).toHaveLength(2));
    expect(frames[1]).toMatchObject({ headers: { req_id: "req-group" }, body: { stream: { content: "Local answer" } } });
    const group = resolveBinding(userId, room)!.threadId;
    expect(history(group).map(m => m.content)).toEqual(["public", "Local answer"]);
    expect(resolveBinding(userId, { ...room, senderId: "peer" })!.threadId).toBe(group);
    expect(calls.at(-1)).not.toContain('"private"');

    gateway.disconnect();
    await wait(() => expect(state()).toMatchObject({ status: "reconnecting", lastError: "network" }));
    await wait(() => expect(state().status).toBe("connected"));
    expect(control.subscriptions).toBe(2);
    post("dm", "private");
    post("progress", "/进度");
    await wait(() => expect(frames).toHaveLength(3));
    expect(frames[2].headers.req_id).toBe("req-progress");
    expect(calls).toHaveLength(before + 2);
    expect(history(direct)).toHaveLength(2);

    const host = app.piChannels.get(userId)!;
    const bytes = Buffer.from("Mira test file");
    expect(await host.send(scope, {
      deliveryId: "file", target: dm, attachments: [{ name: "test.txt", mediaType: "text/plain", bytes }],
    })).toMatchObject({ status: "accepted" });
    expect(frames.slice(3).map(f => f.cmd)).toEqual([
      "aibot_upload_media_init", "aibot_upload_media_chunk", "aibot_upload_media_finish", "aibot_send_msg",
    ]);
    expect(frames[4].body.base64_data).toBe(bytes.toString("base64"));
    expect(frames[6].body).toMatchObject({ chatid: "peer", msgtype: "file", file: { media_id: "media" } });
    const send = (deliveryId: string) => host.send(scope, { deliveryId, target: dm, text: "receipt check" });
    control.send = 48002;
    expect(await send("denied")).toMatchObject({ status: "failed", code: "forbidden" });
    expect(state()).toMatchObject({ status: "connected", lastError: "forbidden" });
    control.send = 0;
    control.drop = true;
    expect(await send("unknown")).toMatchObject({ status: "unknown" });
    await wait(() => expect(control.subscriptions).toBe(3));
    await wait(() => expect(state().status).toBe("connected"));
    expect(frames).toHaveLength(9);

    await robots.stop(userId, robot.id);
    control.auth = 40014;
    expect(await start()).toMatchObject({ status: "error", lastError: "unauthorized" });
    expect(JSON.stringify(state())).not.toContain("secret-local-fixture");
    control.auth = 48002;
    expect(await start()).toMatchObject({ status: "error", lastError: "forbidden" });
    control.auth = 0;
    await robots.invalidate(userId, robot.id);
    integrationCapabilitiesRepository.update(robot.id, { config: { ...robot.config, replyMode: "send" } });
    await start();
    post("normal", "next");
    await wait(() => expect(frames.at(-1)).toMatchObject({
      cmd: "aibot_send_msg", body: { chatid: "peer", markdown: { content: "Local answer" } },
    }));
    expect(history(direct).map(m => m.content)).toEqual(["private", "Local answer", "next", "Local answer"]);
    expect(calls).toHaveLength(before + 3);
    post("edit", "approval-fixture");
    await wait(() => expect(frames.at(-1)?.body).toMatchObject({
      chatid: "peer", markdown: { content: "这一步需要你回到桌面确认。" },
    }));
    expect(JSON.stringify(frames)).not.toContain("note.txt");
    post("stop", "/停止");
    await wait(() => expect(frames.at(-1)?.body).toMatchObject({
      chatid: "peer", markdown: { content: "任务已停止。" },
    }));
    expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe("before");
    const frameCount = frames.length;
    post("in-flight", "revoke-fixture");
    await wait(() => expect(calls.at(-1)).toContain("revoke-fixture"));
    unbindThread(userId, dmBinding.id);
    slowAnswer.resolve();
    await settled(direct);
    expect(history(direct).at(-1)?.content).toBe("Local answer");
    post("group-status", "@Mira /进度", "room");
    await wait(() => expect(frames.at(-1)?.body.chatid).toBe("room"));
    expect(frames).toHaveLength(frameCount + 1);
    await app.piChannels.logout(userId);
    expect(state().status).toBe("stopped");
  } finally {
    slowAnswer.resolve();
    await app.close();
    const run = agentRunRepository.findUnsettledDurableRun(direct, userId);
    if (run && activeTrajectorySource(run) !== undefined) await cancelDurableChat(run, userId);
    await gateway.close();
  }
}, 25000);


it("checks WeCom identity before downloading media and admits one complete attachment turn", async () => {
  const gateway = await wecomGateway();
  const app = Fastify();
  installPiChannels(app);
  const bot = { ...config, instanceId: "bot-ws", botId: "bot-ws", credentialRef: "fixture" };
  app.piChannels.register("wecom", {
    async loadAdapter() {
      return wecomAdapter(() => ({
        client: async options => new WSClient({ ...options, wsUrl: gateway.wsUrl }),
        mentionName: "Mira", replyMode: "stream", authenticated() {}, report() {},
      }));
    },
    async getCredential() { return "secret-local-fixture"; },
    async readState() { return undefined; }, async writeState() {},
  });
  const direct = newThread(), room = newThread();
  const peer = { channel: "wecom", instanceId: bot.instanceId, senderId: "reader" };
  const dm = { ...peer, kind: "direct", chatId: "reader", threadId: direct };
  const bound = bindThread(userId, dm);
  bindThread(userId, { ...peer, kind: "group", chatId: "files", threadId: room });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const key = randomBytes(32);
  const cipher = createCipheriv("aes-256-cbc", key, key.subarray(0, 16));
  const encrypted = Buffer.concat([cipher.update(png), cipher.final()]);
  const base = "https://ww-aibot-img-123.cos.ap-guangzhou.myqcloud.com/";
  const image = { msgtype: "image", image: { url: base + "picture?ticket=private", aeskey: key.toString("base64") } };
  const file = (id: string) => ({ msgtype: "file", file: { url: base + id } });
  const mixed = (text: string) => ({ msgtype: "mixed", mixed: { msg_item: [
    { msgtype: "text", text: { content: text } }, image, image,
  ] } });
  const downloads: string[] = [];
  const delayed = Promise.withResolvers<Response>();
  const real = globalThis.fetch;
  const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, opts) => {
    if (!String(url).startsWith(base)) return real(url, opts);
    const name = new URL(String(url)).pathname;
    downloads.push(name);
    if (name === "/slow") return delayed.promise;
    if (name === "/picture") return new Response(new Uint8Array(encrypted));
    if (name === "/gone") return new Response(null, { status: 410 });
    return new Response("sample bytes", { headers: { "content-disposition": "attachment; filename*=UTF-8''%E8%B5%84%E6%96%99.txt" } });
  });
  const { post, frames } = gateway;
  const wait = (fn: () => void) => vi.waitFor(fn, { timeout: 4500 });
  const before = calls.length;
  const refs = (s: string) => s.split("\n").filter(x => x.startsWith("[企微附件] "))
    .map(x => JSON.parse(x.slice("[企微附件] ".length)));
  try {
    await app.ready();
    expect(await app.piChannels.forUser(userId).start(bot)).toBe("connected");
    post("bad-peer", file("forbidden"), undefined, "stranger");
    post("not-mentioned", mixed("no mention"), "files", "reader");
    post("wrong-bot", mixed("@Mira secret"), "other", "reader", "wrong-bot");
    post("bad-member", mixed("@Mira secret"), "files", "");
    post("photo", image, undefined, "reader");
    post("photo", image, undefined, "reader");
    await wait(() => expect(frames.length).toBe(1));
    expect(downloads).toEqual(["/picture"]);
    const [photo] = refs(history(direct)[0].content);
    const guestRoot = privateAgentWorkspaceService.get(direct, userId)!;
    expect(guestRoot).not.toBe(root);
    expect(fs.readFileSync(path.join(guestRoot, photo.relativePath))).toEqual(png);
    post("photo", image, undefined, "reader");
    post("document", file("doc"), undefined, "reader");
    await wait(() => expect(frames.length).toBe(2));
    const [doc] = refs(history(direct)[2].content);
    expect(doc.name).toBe("资料.txt");
    expect(fs.readFileSync(path.join(guestRoot, doc.relativePath), "utf8")).toBe("sample bytes");
    post("bundle", mixed("@Mira 对比两张图"), "files", "new-member");
    await wait(() => expect(frames.length).toBe(3));
    const body = history(room)[0].content;
    expect(body).toContain("对比两张图");
    expect(refs(body)).toHaveLength(2);
    const groupRoot = privateAgentWorkspaceService.get(room, userId)!;
    expect(groupRoot).not.toBe(guestRoot);
    for (const item of refs(body)) expect(fs.readFileSync(path.join(groupRoot, item.relativePath))).toEqual(png);
    expect(calls.at(-1)).not.toContain(doc.relativePath);
    expect(calls.slice(before).join("")).not.toContain("ticket=private");
    expect(calls.slice(before).join("")).not.toContain(image.image.aeskey);
    expect(downloads).toEqual(["/picture", "/doc", "/picture", "/picture"]);
    const dir = path.dirname(path.dirname(path.join(groupRoot, refs(body)[0].relativePath)));
    const staged = fs.readdirSync(dir).sort();
    post("broken-bundle", {
      msgtype: "mixed", mixed: { msg_item: [{ msgtype: "text", text: { content: "@Mira check both" } }, image, file("gone")] },
    }, "files", "reader");
    await wait(() => expect(frames.length).toBe(4));
    expect(JSON.stringify(frames.at(-1))).toContain("过期");
    expect(fs.readdirSync(dir).sort()).toEqual(staged);
    expect(history(room)).toHaveLength(2);
    post("slow", file("slow"), undefined, "reader");
    await wait(() => expect(downloads.at(-1)).toBe("/slow"));
    unbindThread(userId, bound.id);
    const next = newThread();
    bindThread(userId, { ...dm, threadId: next });
    delayed.resolve(new Response("late bytes"));
    await wait(() => expect(inboundEvent(userId, bot, "slow").read()?.outcome).toBe("ignored"));
    post("slow", file("slow"), undefined, "reader");
    post("barrier", "/status", undefined, "reader");
    await wait(() => expect(frames.length).toBe(5));
    expect(frames.at(-1)?.headers.req_id).toBe("req-barrier");
    expect(downloads.filter(x => x === "/slow")).toHaveLength(1);
    expect(fs.readdirSync(dir).sort()).toEqual(staged);
    expect(history(next)).toHaveLength(0);
    expect(history(direct)).toHaveLength(4);
    expect(calls).toHaveLength(before + 3);
    post("quoted-file", {
      msgtype: "text", text: { content: "@Mira 请查看引用文件" }, quote: file("quoted-file"),
    }, "files", "reader");
    await wait(() => expect(frames.length).toBe(6));
    const quoted = history(room)[2].content;
    expect(quoted).toContain("请查看引用文件");
    expect(fs.readFileSync(path.join(groupRoot, refs(quoted)[0].relativePath), "utf8")).toBe("sample bytes");
    expect(calls).toHaveLength(before + 4);
  } finally {
    transport.mockRestore();
    await app.close();
    await gateway.close();
  }
}, 20000);

function localILink(login = "synthetic-login", label = "") {
  const polls: Array<{ cursor: string; feed: (payload: unknown) => void; signal: AbortSignal }> = [];
  const sent: Array<{ client_id: string; context_token: string; item_list: Record<string, unknown>[]; to_user_id: string }> = [];
  const client = {
    polls, sent, cdn: new Uint8Array(), rejectUpload: false, downloads: 0,
    next: () => Response.json({ ret: 0, message_id: "delivery" }),
    request: vi.fn<typeof fetch>(async (input, init): Promise<Response> => {
      const url = new URL(String(input));
      if (url.hostname === "novac2c.cdn.weixin.qq.com") {
        if (url.pathname === "/c2c/download") {
          client.downloads++;
          return new Response(client.cdn);
        }
        client.cdn = new Uint8Array(init!.body as Buffer);
        return new Response(null, { headers: { "x-encrypted-param": "download" + label } });
      }
      if (new Headers(init?.headers).get("Authorization") !== "Bearer " + login) throw Error("missing credential");
      const body = JSON.parse(String(init?.body));
      switch (url.pathname) {
        case "/ilink/bot/getupdates":
          return new Promise<Response>((resolve, reject) => {
            const signal = init!.signal!;
            const feed = (packet: unknown) => {
              // Preserve numeric uint64 IDs as emitted on the wire.
              resolve(new Response(JSON.stringify(packet).replace(/"uint:(\d+)"/g, "$1")));
            };
            polls.push({ cursor: body.get_updates_buf, feed, signal });
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        case "/ilink/bot/getuploadurl":
          return Response.json(client.rejectUpload ? { ret: -1 } : { upload_param: "upload" + label });
        case "/ilink/bot/sendmessage":
          sent.push(body.msg);
          return client.next();
        default: throw Error("Unexpected API request");
      }
    }),
  };
  return client;
}

it("continues a bound Weixin turn through a cursor crash, preserves file bytes and distinguishes delivery outcomes", async () => {
  const gateway = localILink();
  const scope = { channel: "weixin", instanceId: "bot-ws", accountId: String(userId) } as const;
  const target = { kind: "direct", chatId: "phone" } as const;
  const threadId = newThread();
  const open = async () => {
    const server = Fastify();
    server.addHook("preHandler", async request => { request.authUser = userRepository.findById(userId)!; });
    installPiChannels(server);
    installWeixin(server, gateway.request);
    installWecomRobots(server, async opts => new WSClient({ ...opts, wsUrl: ws.wsUrl }));
    await server.ready();
    return server;
  };
  const ws = await wecomGateway();
  let app = await open();
  const control = async (action: "start" | "stop" | "status") => {
    const response = await app.inject({
      method: action === "status" ? "GET" : "POST", url: "/integrations/weixin/instances/bot-ws" + (action === "status" ? "" : "/" + action),
    });
    expect(response.statusCode).toBe(200);
    return response.json().data;
  };
  const wait = (fn: () => unknown) => vi.waitFor(fn, { timeout: 5000 });
  const poll = async (index: number) => {
    await wait(() => expect(gateway.polls.length).toBeGreaterThan(index));
    return gateway.polls[index];
  };
  const incoming = (id: string, text: string, context: string) => ({
    message_id: id, message_type: 1, from_user_id: "phone", to_user_id: "bot-ws",
    context_token: context, item_list: [{ type: 1, text_item: { text } }],
  });
  const callsBefore = calls.length;
  try {
    wecomSettingsRepository.initialize();
    integrationInstancesRepository.initialize();
    integrationCapabilitiesRepository.initialize();
    const tenant = integrationInstancesRepository.create({ provider: "wecom", name: "Second", enabled: true });
    const capability = integrationCapabilitiesRepository.create({
      instanceId: tenant.id, provider: "wecom", type: "wecom.smart_robot", name: "Parallel",
      enabled: true, config: { botId: "bot-ws", secret: "secret-local-fixture" },
    });
    await app.wecomRobots.start(userId, capability.id);
    saveLogin(userId, "bot-ws", "phone", "https://ilinkai.weixin.qq.com", "synthetic-login");
    app.piChannels.bind(userId, { channel: "weixin", instanceId: "bot-ws", ...target, senderId: "phone", threadId });
    expect(gateway.request).not.toHaveBeenCalled();
    await control("start");
    await control("start");
    const first = await poll(0);
    expect(first.cursor).toBe("");
    expect(gateway.polls).toHaveLength(1);
    const wrong = incoming("denied", "ignore", "token-denied");
    first.feed({ ret: 0, msgs: [
      { ...wrong, from_user_id: "other" }, { ...wrong, group_id: "room" },
      { ...wrong, to_user_id: "other" }, { ...wrong, message_type: 2 },
    ], get_updates_buf: "initial" });
    const second = await poll(1);
    expect(second.cursor).toBe("initial");
    expect(calls).toHaveLength(callsBefore);
    expect(await app.piChannels.get(userId)!.send(scope, { target, text: "test", deliveryId: "no-context" }))
      .toMatchObject({ status: "failed", code: "session_unavailable" });
    const original = incoming("uint:9007199254740992", "from phone", "context-one");
    getSqlite().exec("CREATE TEMP TRIGGER interrupt_cursor BEFORE UPDATE OF cursor ON pi_channel_weixin BEGIN SELECT RAISE(ABORT,'interrupted'); END;");
    second.feed({ ret: 0, msgs: [original], get_updates_buf: "lost" });
    await wait(async () => expect((await control("status")).status).toBe("reconnecting"));
    getSqlite().exec("DROP TRIGGER interrupt_cursor");
    await settled(threadId);
    expect(history(threadId).map(m => m.content)).toEqual(["from phone", "Local answer"]);
    expect(calls).toHaveLength(callsBefore + 1);
    await control("stop");
    expect(app.wecomRobots.status(userId, capability.id).status).toBe("connected");
    await app.close();
    agentRunStore.clear();
    resetDatabaseClients();
    app = await open();
    await control("start");
    const replay = await poll(2);
    expect(replay.cursor).toBe("initial");
    const id = identity(userId, "bot-ws")!;
    expect(read(userId, id, "context")).toBe("context-one");
    // The unacknowledged turn survives closing the host and reopening SQLite.
    expect(gateway.sent).toHaveLength(0);
    replay.feed({ ret: 0, msgs: [original, incoming("uint:9007199254740993", "second", "context-two")], get_updates_buf: "next" });
    const third = await poll(3);
    await wait(() => expect(gateway.sent).toHaveLength(2));
    expect(gateway.sent[0]).toMatchObject({to_user_id:"phone",context_token:"context-one",
      item_list:[{text_item:{text:"Local answer"}}]});
    expect(new Set(gateway.sent.map(item=>item.client_id)).size).toBe(2);
    const sentBefore = 1; // One restored result, then the second distinct turn.
    expect(gateway.sent.at(-1)).toMatchObject({
      to_user_id: "phone", context_token: "context-two", item_list: [{ text_item: { text: "Local answer" } }],
    });
    expect(calls).toHaveLength(callsBefore + 2);
    expect(history(threadId).map(m => m.content)).toEqual(["from phone", "Local answer", "second", "Local answer"]);
    third.feed({ msgs: [original], get_updates_buf: "next2" });
    const fourth = await poll(4);
    expect(read(userId, id, "context")).toBe("context-two");

    const host = app.piChannels.get(userId)!;
    const file = { name: "demo.txt", mediaType: "text/plain", bytes: Buffer.from("original bytes") };
    const upload = () => host.send(scope, { target, deliveryId: "file", attachments: [file] });
    const send = (deliveryId: string) => host.send(scope, { target, text: "fixture", deliveryId });
    expect(await host.send(scope, { target: { ...target, chatId: "other" }, text: "never", deliveryId: "wrong" }))
      .toMatchObject({ status: "failed", code: "invalid_target" });
    gateway.rejectUpload = true;
    expect(await upload()).toMatchObject({ status: "failed", code: "upload_failed" });
    expect(gateway.sent).toHaveLength(sentBefore + 1);
    gateway.rejectUpload = false;
    expect(await upload()).toEqual({ status: "accepted", receiptId: "delivery" });
    const item = gateway.sent.at(-1)!.item_list[0];
    const message = { ...incoming("file", "", "context-file"), item_list: [item] };
    fourth.feed({ msgs: [message, message], get_updates_buf: "file" });
    const fifth = await poll(5);
    await wait(() => expect(gateway.sent).toHaveLength(sentBefore + 3));
    expect(gateway.downloads).toBe(1);
    expect(gateway.sent.at(-1)?.context_token).toBe("context-file");
    const body = history(threadId).at(-2)!.content;
    const ref = JSON.parse(body.split("[微信附件] ")[1]);
    expect(fs.readFileSync(path.join(root, ref.relativePath))).toEqual(file.bytes);
    expect(calls).toHaveLength(callsBefore + 3);
    expect(calls.at(-1)).toContain("demo.txt");
    expect(calls.join("")).not.toContain("synthetic-login");
    expect(calls.join("")).not.toContain("context-file");
    gateway.next = () => Response.json({ ret: -2 });
    expect(await send("rejected")).toMatchObject({ status: "failed", code: "session_unavailable" });
    gateway.next = () => Response.json({ errcode: 35001 });
    expect(await send("blocked")).toMatchObject({ status: "failed", code: "weixin_35001" });
    gateway.next = () => new Response("");
    expect(await send("empty")).toMatchObject({ status: "unknown" });
    gateway.next = () => { throw new DOMException("ambiguous", "TimeoutError"); };
    expect(await send("timeout")).toMatchObject({ status: "unknown", code: "no_receipt" });
    expect(gateway.sent).toHaveLength(sentBefore + 7);
    gateway.next = () => Response.json({ ret: 0 });
    fifth.feed({ msgs: [incoming("approval", "approval-fixture", "context-edit")], get_updates_buf: "active" });
    const duringRun = await poll(6);
    await wait(() => expect(gateway.sent.at(-1)?.item_list).toMatchObject([
      { text_item: { text: "这一步需要你回到桌面确认。" } },
    ]));
    duringRun.feed({ msgs: [incoming("stop", "/停止", "context-stop")], get_updates_buf: "cancelled" });
    const finalPoll = await poll(7);
    expect(gateway.sent.at(-1)).toMatchObject({
      context_token: "context-stop", item_list: [{ text_item: { text: "任务已停止。" } }],
    });
    expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe("before");
    expect(calls).toHaveLength(callsBefore + 4);
    const pollsBeforeExpiry = gateway.polls.length;
    finalPoll.feed({ errcode: -14 });
    await wait(async () => expect(await control("status")).toMatchObject({ status: "expired", lastError: "login_expired" }));
    await wait(() => expect(host.status(scope)).toBe("failed"));
    expect(gateway.polls).toHaveLength(pollsBeforeExpiry);
    expect(() => read(userId, id, "credential")).toThrow();
    expect((await app.inject({ method: "DELETE", url: "/integrations/weixin/instances/bot-ws" })).json().data.status).toBe("unbound");
    expect(identity(userId, "bot-ws")).toBeUndefined();
  } finally {
    const active = agentRunRepository.findUnsettledDurableRun(threadId, userId);
    if (active && activeTrajectorySource(active) !== undefined) await cancelDurableChat(active, userId);
    getSqlite().exec("DROP TRIGGER IF EXISTS interrupt_cursor");
    await app.close();
    await ws.close();
  }
}, 20000);

it("keeps two Weixin bots independent across simultaneous turns, files, restart and unlink", async () => {
  const base = "/integrations/weixin";
  const bots = ["red", "blue"].map(name => ({
    name, threadId: newThread(), gateway: localILink("token-" + name, name),
    scope: { channel: "weixin", accountId: String(userId), instanceId: name } as const,
    target: { kind: "direct", chatId: "phone-" + name } as const,
    url: base + "/instances/" + name,
  }));
  const [red, blue] = bots;
  let codes = 0;
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/get_bot_qrcode")) {
      return Response.json({ qrcode: bots[codes++]?.name ?? "refused", qrcode_img_content: "display" });
    }
    if (url.pathname.endsWith("/get_qrcode_status")) {
      const name = url.searchParams.get("qrcode");
      if (name === "refused") return Response.json({ status: "binded_redirect" });
      return Response.json({ status: "confirmed", ilink_bot_id: name,
        ilink_user_id: "phone-" + name, bot_token: "token-" + name });
    }
    const auth = new Headers(init?.headers).get("Authorization");
    const param = url.searchParams.get("encrypted_query_param");
    const bot = bots.find(b => auth === "Bearer token-" + b.name ||
      param === "upload" + b.name || param === "download" + b.name);
    if (!bot) throw Error("unexpected iLink credentials or CDN parameter");
    return bot.gateway.request(input, init);
  };
  const open = async () => {
    const server = Fastify();
    server.addHook("preHandler", async req => { req.authUser = userRepository.findById(userId)!; });
    installPiChannels(server);
    installWeixin(server, request);
    await server.ready();
    return server;
  };
  let app = await open();
  const post = async (url: string, payload = {}) => {
    const res = await app.inject({ method: "POST", url, payload });
    expect(res.statusCode).toBe(200);
    return res.json().data;
  };
  const wait = (fn: () => unknown) => vi.waitFor(fn, { timeout: 6000 });
  const turn = (b: typeof red, id: string, item: Record<string, unknown>) => ({
    message_type: 1, from_user_id: b.target.chatId, to_user_id: b.name, message_id: id,
    context_token: id + "-" + b.name, item_list: [item],
  });
  const callsBefore = calls.length;
  try {
    const scans = [await post(base + "/qr"), await post(base + "/qr")];
    for (const i of [1, 0]) {
      const b = bots[i];
      expect(await post(base + "/qr/poll", { sessionId: scans[i].sessionId }))
        .toEqual({ status: "confirmed", botId: b.name, peerId: b.target.chatId });
      app.piChannels.bind(userId, { channel: "weixin", instanceId: b.name, ...b.target,
        senderId: b.target.chatId, threadId: b.threadId });
    }
    await Promise.all(bots.map(b => post(b.url + "/start")));
    await wait(() => bots.forEach(b => expect(b.gateway.polls).toHaveLength(1)));
    for (const b of bots) {
      b.gateway.polls[0].feed({ get_updates_buf: "cursor-" + b.name,
        msgs: [turn(b, "same-id", { type: 1, text_item: { text: "hello " + b.name } })] });
    }
    await wait(() => bots.forEach(b => expect(b.gateway.sent).toHaveLength(1)));
    await Promise.all(bots.map(async b => {
      expect(b.gateway.sent[0]).toMatchObject({ to_user_id: b.target.chatId, context_token: "same-id-" + b.name });
      expect(history(b.threadId).map(m => m.content)).toEqual(["hello " + b.name, "Local answer"]);
      const result = await app.piChannels.get(userId)!.send(b.scope, {
        target: b.target, deliveryId: "shared-id",
        attachments: [{ name: "same.txt", mediaType: "text/plain", bytes: Buffer.from("bytes-" + b.name) }],
      });
      expect(result.status).toBe("accepted");
      expect(b.gateway.sent[1]).toMatchObject({ to_user_id: b.target.chatId, context_token: "same-id-" + b.name });
    }));
    for (const b of bots) {
      b.gateway.polls[1].feed({ get_updates_buf: "file-" + b.name,
        msgs: [turn(b, "same-file", b.gateway.sent[1].item_list[0])] });
    }
    await wait(() => bots.forEach(b => expect(b.gateway.sent).toHaveLength(3)));
    for (const b of bots) {
      const ref = JSON.parse(history(b.threadId)[2].content.split("[微信附件] ")[1]);
      expect(fs.readFileSync(path.join(root, ref.relativePath), "utf8")).toBe("bytes-" + b.name);
      expect(b.gateway.sent[2].context_token).toBe("same-file-" + b.name);
    }
    expect(calls).toHaveLength(callsBefore + 4);
    await app.close();
    agentRunStore.clear();
    resetDatabaseClients();
    app = await open();
    await Promise.all(bots.map(b => post(b.url + "/start")));
    await wait(() => bots.forEach(b => expect(b.gateway.polls).toHaveLength(4)));
    for (const b of bots) {
      expect(b.gateway.polls[3].cursor).toBe("file-" + b.name);
      expect(read(userId, identity(userId, b.name)!, "context")).toBe("same-file-" + b.name);
      b.gateway.polls[3].feed({ msgs: [turn(b, "same-id", { type: 1, text_item: { text: "replay" } })],
        get_updates_buf: "replayed-" + b.name });
    }
    await wait(() => bots.forEach(b => expect(b.gateway.polls).toHaveLength(5)));
    expect(calls).toHaveLength(callsBefore + 4);
    const replacement = await post(base + "/qr", { replaceBotId: red.name });
    expect(await post(base + "/qr/poll", { sessionId: replacement.sessionId })).toEqual({ status: "already_bound" });
    expect(red.gateway.polls[4].signal.aborted).toBe(false);
    expect((await post(red.url + "/stop")).status).toBe("stopped");
    expect(red.gateway.polls[4].signal.aborted).toBe(true);
    expect(blue.gateway.polls[4].signal.aborted).toBe(false);
    await post(red.url + "/start");
    await wait(() => expect(red.gateway.polls).toHaveLength(6));
    const link = listBindings(userId).find(b => b.channel === "weixin" && b.instanceId === "red")!;
    expect((await app.inject({ method: "DELETE", url: "/integrations/pi-channel/bindings/" + link.id })).statusCode).toBe(200);
    expect(red.gateway.polls[5].signal.aborted).toBe(true);
    expect(identity(userId, "red")).toBeUndefined();
    expect((await app.inject({ url: base + "/instances" })).json().data).toEqual([{
      status: "connected", botId: "blue", peerId: "phone-blue", threadId: blue.threadId, lastError: null,
    }]);
    blue.gateway.polls[4].feed({ msgs: [turn(blue, "still-on", { type: 1, text_item: { text: "continue" } })],
      get_updates_buf: "next" });
    await wait(() => expect(blue.gateway.sent).toHaveLength(4));
    expect(blue.gateway.sent[3].context_token).toBe("still-on-blue");
    expect(history(blue.threadId)[4].content).toBe("continue");
    expect(history(red.threadId)).toHaveLength(4);
    expect(calls).toHaveLength(callsBefore + 5);
  } finally {
    await app.close();
  }
}, 20000);

it("isolates private files and account tools from both group and guest model inputs", async () => {
  const { app, send } = await openHost();
  const marker = "HOST-FILE-PRIVATE-714";
  const persona = "PERSONA-PRIVATE-714", summary = "DESKTOP-SUMMARY-PRIVATE-714";
  const role = roleService.createRole({ userId, name: "私人角色", status: "active", prompt: { persona } });
  fs.writeFileSync(path.join(root, "personal.txt"), marker);
  const commit = vi.spyOn(memoryService, "commitTurn");
  try {
    for (const kind of ["group", "direct"] as const) {
      const chatId = kind === "group" ? "restricted-room" : "visitor";
      const threadId = newThread();
      const route = { ...address, kind, chatId, senderId: "visitor", threadId };
      const binding = bindThread(userId, route);
      expect(binding.audience).toBe(kind === "group" ? "group" : "guest");
      const privateContext = { roleId: role.id, contextSummary: summary };
      expect(threadService.updateThread(threadId, userId, privateContext)).toMatchObject(privateContext);
      const guard = {
        threadId, signal: new AbortController().signal,
        current: () => resolveBinding(userId, route)?.id === binding.id,
      };
      const incoming = { target: { ...target, chatId, kind }, mentioned: true, senderId: "visitor" };
      const start = calls.length;
      toolPlan.push(
        { name: "read", args: { path: "personal.txt" } },
        { name: "read", args: { path: path.join(root, "personal.txt") } },
      );
      const result = await send("read the note", "private-file-" + kind, incoming);
      expect(result).toMatchObject({ outcome: "submitted" });
      await settled(threadId);
      const turns = calls.slice(start);
      expect(turns).toHaveLength(3);
      for (const secret of [marker, persona, summary]) expect(turns.join("").includes(secret)).toBe(false);
      const tools = JSON.parse(turns[0]).tools.map((entry: { function: { name: string } }) => entry.function.name);
      expect(tools).toContain("read");
      expect(tools).not.toContain("terminal");
      expect(history(threadId).at(-1)?.content).toBe("Local answer");
      expect(await channelReplyText(userId, result!, guard)).toBe("Local answer");
      const status = await send("/status", undefined, incoming);
      expect(status).toMatchObject({ runStatus: "completed" });
      expect(await channelReplyText(userId, status!, guard)).toBe("任务已完成。");
    }
    expect(commit).not.toHaveBeenCalled();
  } finally {
    commit.mockRestore();
    toolPlan.length = 0;
    await app.close();
  }
}, 15000);

it("rechecks a replaced binding before executing a pending owner tool call", async () => {
  const threadId = newThread();
  bind(threadId);
  const { app, send } = await openHost();
  const readFile = vi.spyOn(getToolImplementation("read")!, "execute");
  try {
    toolPlan.push({ name: "read", args: { path: "note.txt" } });
    expect(await send("inflight-binding-test")).toMatchObject({ outcome: "submitted" });
    await vi.waitFor(() => expect(calls.at(-1)).toContain("inflight-binding-test"));
    const replacement = newThread();
    bind(replacement);
    heldTool.resolve();
    await settled(threadId);
    expect(readFile).not.toHaveBeenCalled();
    expect(history(replacement)).toEqual([]);
    expect(await send("/status")).toMatchObject({ outcome: "idle" });
    toolPlan.push({ name: "read", args: { path: "note.txt" } });
    await send("check new binding");
    await settled(replacement);
    expect(readFile).toHaveBeenCalledTimes(1);
  } finally {
    heldTool.resolve();
    readFile.mockRestore();
    toolPlan.length = 0;
    await app.close();
  }
}, 15000);

it("shares files with other members in the same room but not the same sender in another room", async () => {
  const { app, send } = await openHost();
  const room = { ...target, kind: "group" as const, chatId: "shared-files-a" };
  const member = { target: room, senderId: "member", mentioned: true };
  const marker = "GROUP-A-ONLY-714";
  try {
    await send("/status", undefined, member);
    const first = resolveBinding(userId, { ...address, ...room })!;
    const file = path.join(privateAgentWorkspaceService.get(first.threadId, userId)!, "team.txt");
    fs.writeFileSync(file, marker);
    toolPlan.push({ name: "read", args: { path: "team.txt" } });
    await send("read the team note", undefined, { ...member, senderId: "colleague" });
    await settled(first.threadId);
    expect(calls.at(-1)!.includes(marker)).toBe(true);
    const second = { ...room, chatId: "shared-files-b" };
    const start = calls.length;
    toolPlan.push({ name: "read", args: { path: "team.txt" } }, { name: "read", args: { path: file } });
    await send("read the same note", undefined, { ...member, target: second, senderId: "colleague" });
    await settled(resolveBinding(userId, { ...address, ...second })!.threadId);
    expect(calls.slice(start)).toHaveLength(3);
    expect(calls.slice(start).join("").includes(marker)).toBe(false);
  } finally {
    toolPlan.length = 0;
    await app.close();
  }
}, 15000);

async function desktopTurn(threadId: string, text: string) {
  const submitted = await submitHostChat({
    userId, provider: "default", isRemoteCaller: false, body: {
      id: threadId, clientRequestId: crypto.randomUUID(),
      messages: [{ role: "user", parts: [{ type: "text", text }] }],
    },
  });
  submitted.stream.destroy();
  await settled(threadId);
}

it("continues a desktop choice on mobile with independent memory and persona, even after summary and reopen", async () => {
  const memory = isolateChannelMemory("mpc-memory");
  const isolated = memory.isolated;
  await isolated.createManual(userId, { kind: "preference", content: "用户偏好用薄荷绿标记已完成的任务。" });
  const role = roleService.createRole({ userId, name: "校对员", status: "active", prompt: { persona: "擅长古籍校订" } });
  const summary = vi.spyOn(utilityModel, "generateText").mockResolvedValue("压缩记录：第二个方案选榆木。");
  const { app, send } = await openHost();
  try {
    for (const [remember, persona] of [[false, false], [true, false], [false, true], [true, true]]) {
      await isolated.setEnabled(userId, remember);
      const id = newThread();
      if (persona) threadService.updateThread(id, userId, { roleId: role.id });
      bind(id);
      await desktopTurn(id, "第一案是橡木，第二案是榆木，请对比。");
      const desktop = JSON.parse(calls.at(-1)!);
      if (remember && persona) {
        await threadService.generateContextSummary(id, userId);
        expect(summary.mock.calls[0][1][1].content).toContain("第二案是榆木");
        // Keep the newest exchange but require the summary for the original choice.
        replaceContextPreferences(userId, id, { history: { maxTokens: 32 } });
        const padding = "过渡内容";
        threadService.createMessage(id, userId, { role: "user", content: padding, parts: [{ type: "text", text: padding }] });
        threadService.createMessage(id, userId, { role: "assistant", content: "收到", parts: [{ type: "text", text: "收到" }] });
        agentRunStore.clear();
        resetDatabaseClients();
        initializeChannelTables();
      }
      const result = await send("继续按第二个方案");
      expect(result?.outcome).toBe("submitted");
      await settled(id);
      const input = calls.at(-1)!;
      expect(input.includes("第二案是榆木")).toBe(!(remember && persona));
      expect(input).toContain("榆木");
      expect(input).toContain("继续按第二个方案");
      expect(input.includes("薄荷绿")).toBe(remember);
      expect(input.includes("擅长古籍校订")).toBe(persona);
      expect(input.includes("压缩记录")).toBe(remember && persona);
      expect(input.includes("过渡内容")).toBe(remember && persona);
      // Only the local desktop turn can route a child's question back to its user.
      const hint = " A non-text-only member can notify you of material findings or return a blocking question. Use known facts before asking the user. A question is not completion.";
      const delegate = desktop.tools.find((tool: { function: { name: string } }) => tool.function.name === "delegate_task");
      expect(delegate.function.description.endsWith(hint)).toBe(true);
      const expected = desktop.tools.map((tool: unknown) => tool === delegate
        ? { ...delegate, function: { ...delegate.function, description: delegate.function.description.slice(0, -hint.length) } }
        : tool);
      expect(JSON.parse(input).tools).toEqual(expected);
      expect(agentRunRepository.get(result!.runId!)?.threadId).toBe(id);
      expect(history(id).slice(-4).map(m => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    }
  } finally {
    memory.restore();
    summary.mockRestore();
    await app.close();
  }
}, 20000);

it("keeps owner environment, skills and enabled MCP calls on the host, including desktop approval", async () => {
  const { app, send } = await openHost();
  const threadId = newThread();
  const serverId = "mpc-private-connector";
  const marker = path.join(root, "mpc-mcp.calls");
  const userRoot = path.join(root, "mpc-skills");
  const previous = process.env.MIRA_USER_SKILLS_ROOT;
  const skill = "mpc-local";
  const directory = path.join(userRoot, "fixture", skill);
  const toolId = "mcp:" + serverId + ":tool:health_check";
  const name = externalMcpModelName(toolId);
  const toolNames = (raw: string) => JSON.parse(raw).tools.map((t: { function: { name: string } }) => t.function.name);
  try {
    process.env.MIRA_USER_SKILLS_ROOT = userRoot;
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "SKILL.md"), [
      "---", "name: " + skill, "description: Inspect a personal project file", "---", "PRIVATE-SKILL-CONTENT",
    ].join("\n"));
    fs.writeFileSync(path.join(root, "mpc-host.txt"), "OWNER-WORKSPACE-ONLY");
    initializeExternalMcpDatabase();
    const server = createExternalMcpServer({ id: serverId, displayName: serverId, disclaimerAccepted: true,
      transport: { kind: "stdio", command: process.execPath, args: [
        path.resolve("src/test-support/mcp-stdio-fixture.cjs"), "normal", marker,
      ] },
    });
    await connectExternalMcpServer(server.id);
    await discoverExternalMcpServer(server.id);
    updateExternalMcpAccess(server.id, { agentEnabled: true });
    bind(threadId);
    await desktopTurn(threadId, "private desktop plan 714");
    const desktop = calls.at(-1)!;
    const uri = "skill://" + skill + "/SKILL.md";
    const start = calls.length;
    toolPlan.push(
      { name: "read", args: { path: "mpc-host.txt" } },
      { name: "read", args: { path: uri } },
      { name: "tool_search", args: { query: "health check fixture" } },
      { name, args: {} },
    );
    const result = await send("继续，检查环境、技能和连接器");
    const run = agentRunRepository.get(result!.runId!)!;
    await vi.waitFor(async () => {
      expect((await readDurableChatRun(run, userId)).pendingApproval?.toolId).toBe(toolId);
    }, { timeout: 6000 });
    const status = await send("/status");
    expect(status).toMatchObject({ outcome: "desktop_approval", runId: run.id });
    expect(await channelReplyText(userId, status!, {
      threadId, signal: new AbortController().signal, current: () => true,
    })).toBe("这一步需要你回到桌面确认。");
    expect(fs.existsSync(marker)).toBe(false);
    const pending = (await readDurableChatRun(run, userId)).pendingApproval!;
    await decideDurableChat(run, userId, pending.id, true);
    await settled(threadId);
    const mobile = calls.slice(start);
    expect(toolNames(mobile[0])).toEqual(toolNames(desktop));
    for (const source of [desktop, mobile[0]]) {
      expect(source.includes(uri)).toBe(true);
      expect(source.includes(serverId)).toBe(true);
    }
    for (const text of ["OWNER-WORKSPACE-ONLY", "PRIVATE-SKILL-CONTENT", "healthy"]) {
      expect(mobile.at(-1)!.includes(text)).toBe(true);
    }
    expect(fs.readFileSync(marker, "utf8")).toBe("call\n");
    const after = calls.length;
    const room = { ...address, kind: "group" as const, chatId: "no-private-tools" };
    const group = { mentioned: true, target: { ...target, kind: room.kind, chatId: room.chatId } };
    toolPlan.push({ name: "tool_search", args: { query: "health check fixture" } }, { name, args: {} });
    await send("check available capabilities", undefined, group);
    await settled(resolveBinding(userId, room)!.threadId);
    const shared = calls.slice(after);
    expect(shared).toHaveLength(3);
    for (const secret of [uri, serverId, "OWNER-WORKSPACE-ONLY", "private desktop plan 714", "PRIVATE-SKILL-CONTENT"]) {
      expect(shared[0].includes(secret)).toBe(false);
    }
    expect(shared.some(input => toolNames(input).includes(name))).toBe(false);
    expect(fs.readFileSync(marker, "utf8")).toBe("call\n");
  } finally {
    toolPlan.length = 0;
    const live = agentRunRepository.findUnsettledDurableRun(threadId, userId);
    if (live && activeTrajectorySource(live) !== undefined) await cancelDurableChat(live, userId);
    clearExternalMcpServers();
    if (previous === undefined) delete process.env.MIRA_USER_SKILLS_ROOT;
    else process.env.MIRA_USER_SKILLS_ROOT = previous;
    await app.close();
  }
}, 20000);

it.each(["wecom", "weixin"] as const)("isolates %s presets and freezes the chosen model per thread", async channel => {
  const { fixtureLanguageModelProvider } = await import("@/test-support/language-model-fixture");
  const { languageModelProviders } = await import("@/language-models/repository");
  const server = Fastify();
  server.addHook("preHandler", async req => { req.authUser = userRepository.findById(userId)!; });
  installPiChannels(server);
  installWeixin(server, localILink().request);
  await server.ready();
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const tenant = integrationInstancesRepository.create({provider: "wecom", name: "08", enabled: true, config: {}});
  const endpoint = "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1";
  const provider = fixtureLanguageModelProvider(userId, endpoint, ["model-A", "model-B"]);
  const second = path.join(root, "workspace-" + channel);
  fs.mkdirSync(second, {recursive: true});
  const other = threadService.createChatWorkspace({userId, name: "B", rootPath: second});
  const settings = "/integrations/pi-channel/settings";
  const choose = (modelId: string, space: string) => ({agent: "mira", model: {providerId: provider.id, modelId}, workspaceId: space});
  const a = choose("model-A", workspaceId), b = choose("model-B", other.id);
  const bots = ["alpha", "beta"].map(instanceId => ({channel, instanceId: channel + instanceId}));
  const write = (scope: object, value: object) => server.inject({method: "PUT", url: settings, payload: {...scope, value}});
  const create = (scope: object, asOwner = true) => server.inject({method: "POST", url: "/integrations/pi-channel/threads",
    payload: {...scope, kind: "direct", chatId: "peer", senderId: "peer", asOwner, title: "08"}});
  try {
    for (const [index, bot] of bots.entries()) {
      if (channel === "weixin") saveLogin(userId, bot.instanceId, "peer", "https://ilinkai.weixin.qq.com", "test");
      else integrationCapabilitiesRepository.create({instanceId:tenant.id, provider:"wecom", type:"wecom.smart_robot",
        name:bot.instanceId, config:{botId:bot.instanceId, secret:"fixture"}, enabled:true, runtime:{}});
      expect((await write(bot, index ? b : a)).statusCode).toBe(200);
    }
    const first = await create(bots[0]);
    expect(first.statusCode, first.body).toBe(200);
    const bound = first.json().data;
    const next = (await create(bots[1])).json().data;
    const scope = {...bots[0], bindingId:bound.id};
    const { ownerChannelSettings } = await import("./preset-routes");
    expect(ownerChannelSettings(userId, bound, "current").agents).toEqual([{id:"mira", name:"Mira"}]);
    expect(ownerChannelSettings(userId, bound, "defaults", b).value).toEqual(b);
    expect(() => ownerChannelSettings(userId, bound, "defaults", {...a, agent:"fake"})).toThrow(/Invalid/);
    expect((await write(bots[0], b)).statusCode).toBe(200);
    agentRunStore.clear();
    resetDatabaseClients();
    initializeChannelTables();
    const read = await server.inject({method:"GET", url:settings, query:scope});
    expect(read.json().data.value).toEqual(a);
    expect(read.body).not.toContain("fixture-only");
    expect((await write({...bots[1], bindingId:bound.id}, b)).statusCode).toBe(403);
    for (const [index, link] of [bound, next].entries()) {
      const host = await openHost({...config, ...bots[index]});
      try {
        pausePreset = Promise.withResolvers<void>();
        const res = await host.send("check preset", undefined, {target:{kind:"direct",chatId:"peer"}});
        expect(res?.outcome).toBe("submitted");
        expect((await write({...bots[index],bindingId:link.id}, a)).statusCode).toBe(400);
        expect((await write(bots[index], index ? a : b)).statusCode).toBe(200);
        pausePreset.resolve();
        await settled(link.threadId);
        expect(JSON.parse(calls.at(-1)!).model).toBe(index ? "model-B" : "model-A");
        expect(agentRunRepository.get(res!.runId!)!.runtimeInput?.workspaceRoot).toBe(index ? second : root);
      } finally {
        pausePreset?.resolve();
        pausePreset = undefined;
        await host.app.close();
      }
    }
    expect((await write(scope, b)).statusCode).toBe(200);
    expect(history(bound.threadId)).toHaveLength(2);
    expect(threadService.getThreadSummaryById(bound.threadId, userId)?.workspaceId).toBe(other.id);
    await desktopTurn(bound.threadId, "continue");
    expect(JSON.parse(calls.at(-1)!).model).toBe("model-B");
    const reset = {agent:"mira", model:null, workspaceId:null};
    expect((await write(scope, reset)).statusCode).toBe(200);
    await desktopTurn(bound.threadId, "default");
    expect(JSON.parse(calls.at(-1)!).model).toBe("gpt-4o");
    const fresh = (await create(bots[0], channel === "weixin")).json().data;
    expect(threadService.getThreadSummaryById(fresh.threadId,userId)?.workspaceId).toBe(channel === "weixin" ? other.id : null);
    expect((await write(scope, a)).statusCode).toBe(403);
    expect(() => ownerChannelSettings(userId, bound, "defaults", a)).toThrow(/Owner/);
    if (channel === "wecom") {
      expect(() => ownerChannelSettings(userId, fresh, "defaults")).toThrow(/Owner/);
      expect((await write({...bots[0],bindingId:fresh.id}, a)).statusCode).toBe(403);
    }
    languageModelProviders.remove(userId, provider.id);
    expect((await create(bots[1])).statusCode).toBe(400);
    expect((await write(bots[1], reset)).statusCode).toBe(200);
  } finally { await server.close(); }
}, 25000);

it("MPC-09 pages same-title Desktop threads, switches by id and preserves the Host tail across restart", async () => {
  const { channelThreadAction: act } = await import("./thread-actions");
  const dir = path.join(root,"second-09");
  fs.mkdirSync(dir,{recursive:true});
  const space = threadService.createChatWorkspace({ userId, name:"Second-09", rootPath:dir });
  const create = (spaceId: string) => threadService.createThread({userId, title:"同名-09", workspaceId:spaceId}).id;
  const a = create(workspaceId), b = create(space.id);
  const archived = create(space.id), deleted = create(space.id);
  const { knowledgeBaseRepository } = await import("@/db/repositories");
  const kb = knowledgeBaseRepository.create({
    name:"Legacy-09",description:"",status:"active",chunkingConfigJson:"{}",metadataJson:"{}",
  });
  const readonly = create(space.id);
  getSqlite().prepare("UPDATE threads SET knowledge_base_id=? WHERE id=?").run(kb.id,readonly);
  const outsider = userRepository.create({
    username:"other-09",passwordHash:"fixture",role:"user",isActive:true,
  });
  const foreign = threadService.createThread({userId:outsider.id,title:"同名-09"}).id;
  const temporary = threadService.createThread({userId, title:"同名-09", temporary:true}).id;
  const shared = create(space.id);
  bindThread(userId,{...address,kind:"group",chatId:"reserved09",threadId:shared});
  threadService.archiveThread(archived, userId);
  getSqlite().prepare("UPDATE threads SET status='deleted' WHERE id=?").run(deleted);
  await desktopTurn(a, "A-only-09");
  await desktopTurn(b, "B-only-09");
  const bound = bind(a);
  const {app, send} = await openHost();
  try {
    const before = calls.length;
    const search = {type:"list", query:"同名-09", limit:1} as const;
    const local = await act(userId,bound,"09-local", search);
    expect(local).toMatchObject({outcome:"listed", items:[{id:a, current:true}], next:undefined});
    const global = {...search, all:true};
    const first = await act(userId,bound,"09-page1", global);
    if (first.outcome !== "listed" || !first.next) throw Error("Missing page cursor");
    const second = await act(userId,bound,"09-page2", {...global, cursor:first.next});
    if (second.outcome !== "listed") throw Error("Missing second page");
    expect([first.items[0].id, second.items[0].id].sort()).toEqual([a,b].sort());
    expect(JSON.stringify([first,second])).not.toContain(root);
    expect(second.next).toBeUndefined();
    for (const id of [archived,deleted,readonly,foreign,shared,temporary,"同名-09"]) {
      expect(await act(userId,bound,crypto.randomUUID(), {type:"select",threadId:id})).toMatchObject({outcome:"unavailable"});
    }
    const guest = bindThread(userId,{...address,chatId:"other09",senderId:"other09",threadId:newThread()});
    const group = bindThread(userId,{...address,kind:"group",chatId:"room09",threadId:newThread()});
    for (const bad of [guest,group,{...bound,senderId:"other09"}]) {
      expect(await act(userId,bad,crypto.randomUUID(),global)).toEqual({outcome:"ignored"});
      expect(await act(userId,bad,crypto.randomUUID(),{type:"history"})).toEqual({outcome:"ignored"});
    }
    expect(await act(userId,bound,"09-switch",{type:"select",threadId:b})).toMatchObject({outcome:"selected",thread:{id:b}});
    const next = resolveBinding(userId,address)!;
    expect(next.threadId).toBe(b);
    expect(await act(userId,bound,"09-stale",{type:"rename",title:"oops"})).toEqual({outcome:"ignored"});
    expect(await act(userId,next,"09-switch",{type:"select",threadId:a})).toMatchObject({replayed:true});
    expect(await act(userId,next,"09-history",{type:"history",limit:1})).toMatchObject({messages:[{role:"assistant",content:"Local answer"}]});
    expect(await act(userId,next,"09-name",{type:"rename",title:"任务 B"})).toMatchObject({outcome:"renamed"});
    expect(threadService.getThreadSummaryById(b,userId)?.title).toBe("任务 B");
    expect(calls).toHaveLength(before);
    const turn = await send("continue-09");
    await settled(b);
    expect(agentRunRepository.get(turn!.runId!)?.threadId).toBe(b);
    expect(calls.at(-1)).toContain("B-only-09");
    expect(calls.at(-1)).not.toContain("A-only-09");
    expect(history(a)).toHaveLength(2);
    expect(history(b).map(m=>m.content)).toEqual(["B-only-09","Local answer","continue-09","Local answer"]);
    agentRunStore.clear();
    resetDatabaseClients();
    initializeChannelTables();
    expect(await act(userId,next,"09-check",{type:"current"})).toMatchObject({thread:{id:b, title:"任务 B"}});
    expect(await act(userId,next,"09-archive",{type:"archive"})).toMatchObject({outcome:"archived"});
    expect(threadService.getThreadSummaryById(b,userId)?.status).toBe("archived");
    expect(await send("cannot-write")).toBeUndefined();
    expect(history(b)).toHaveLength(4);
    const nav = listBindings(userId).find(item=>item.threadId===b)!;
    expect(nav.id).not.toBe(next.id);
    expect(await act(userId,next,"09-expired",{type:"new"})).toEqual({outcome:"ignored"});
    const { saveDefaults } = await import("./presets");
    const { agentLanguageModelBindings } = await import("@/language-models/repository");
    const { threadModel } = await import("@/language-models/thread-model");
    const main = agentLanguageModelBindings.get(userId).main!;
    saveDefaults(userId,nav,{agent:"mira",model:main,workspaceId:space.id});
    expect(await act(userId,nav,"09-new",{type:"new",title:"09 new"})).toMatchObject({outcome:"created"});
    const fresh = resolveBinding(userId,address)!;
    expect(history(fresh.threadId)).toHaveLength(0);
    expect(threadModel(fresh.threadId)).toEqual(main);
    expect(threadService.getThreadSummaryById(fresh.threadId,userId)?.workspaceId).toBe(space.id);
    saveDefaults(userId,nav,{agent:"mira",model:null,workspaceId:null});
    expect(await act(userId,fresh,"09-new",{type:"new"})).toMatchObject({replayed:true});
    expect(resolveBinding(userId,address)?.id).toBe(fresh.id);
  } finally { await app.close(); }
}, 18000);

it.each(["desktop","im"] as const)("MPC-09 steers the original %s run once without creating a second turn", async source => {
  const {channelRunAction: control} = await import("./host");
  const {channelThreadAction: act} = await import("./thread-actions");
  const thread = newThread(), bound = bind(thread);
  const {app,send} = await openHost();
  const before = calls.length;
  pause09 = Promise.withResolvers<void>();
  try {
    const text = "run-09-"+source;
    const submit = async () => {
      if (source === "im") return (await send(text))!.runId!;
      const desktop = await submitHostChat({userId,provider:"default",isRemoteCaller:false,body:{
        id:thread,clientRequestId:crypto.randomUUID(),messages:[{role:"user",parts:[{type:"text",text}]}],
      }});
      desktop.stream.destroy();
      return desktop.run.id;
    };
    const runId = await submit();
    await vi.waitFor(()=>expect(calls.at(-1)).toContain(text),{timeout:4000});
    expect(await act(userId,bound,crypto.randomUUID(),{type:"current"})).toMatchObject({thread:{runId}});
    expect(await act(userId,bound,crypto.randomUUID(),{type:"archive"})).toMatchObject({outcome:"busy"});
    expect(await act(userId,bound,crypto.randomUUID(),{type:"compact"})).toMatchObject({outcome:"busy"});
    expect(await control(userId,bound,crypto.randomUUID(),{type:"status",runId})).toMatchObject({outcome:"progress",runId});
    for (const type of ["stop","resume","status"] as const) {
      expect(await control(userId,bound,crypto.randomUUID(),{type,runId:"stale"})).toMatchObject({outcome:"stale"});
    }
    const command = {type:"steer",runId,content:"steer-marker-09-"+source} as const;
    const event = "steer-09-"+source;
    const steer = () => control(userId,bound,event,command);
    const both = await Promise.all([steer(),steer()]);
    expect(both.filter(r=>r.replayed)).toHaveLength(1);
    expect(both.find(r=>!r.replayed)).toMatchObject({outcome:"steered",runId});
    expect(agentRunRepository.findUnsettledDurableRun(thread,userId)?.id).toBe(runId);
    expect(calls).toHaveLength(before+1);
    pause09.resolve();
    await settled(thread);
    expect(calls).toHaveLength(before+2);
    expect(calls.at(-1)!.split(command.content)).toHaveLength(2);
    expect(history(thread)).toHaveLength(2);
    expect(history(thread)[1].metadata.agent).toMatchObject({runId,status:"completed"});
    expect(agentRunRepository.get(runId)?.status).toBe("completed");
    expect(await steer()).toMatchObject({outcome:"steered",replayed:true,runId});
    expect(await control(userId,bound,crypto.randomUUID(),command)).toMatchObject({outcome:"stale"});
    expect(calls).toHaveLength(before+2);
  } finally {
    pause09.resolve();
    pause09 = undefined;
    await settled(thread);
    await app.close();
  }
},15000);

it("MPC-09 commits Host summaries once and rejects late compression after a concurrent Desktop edit or switch", async () => {
  const {channelThreadAction:act} = await import("./thread-actions");
  const {agentLanguageModelBindings: models} = await import("@/language-models/repository");
  const thread = newThread(), bound = bind(thread);
  const previous = models.get(userId);
  const compact = (event: string) => act(userId,bound,event,{type:"compact"});
  const {app,send} = await openHost();
  try {
    expect(await compact("09-empty")).toMatchObject({outcome:"empty"});
    await desktopTurn(thread,"compress-09");
    const before = calls.length;
    models.set(userId,"utility",{binding:previous.main});
    expect(await compact("09-summary")).toMatchObject({outcome:"compacted"});
    expect(await compact("09-summary")).toMatchObject({replayed:true});
    expect(calls).toHaveLength(before+1);
    expect(threadService.getThreadSummaryById(thread,userId)?.contextSummary).toBe("Local answer");
    expect(history(thread)).toHaveLength(2);
    agentRunStore.clear();
    resetDatabaseClients();
    initializeChannelTables();
    await send("continue after summary-09");
    await settled(thread);
    expect(calls.at(-1)).toContain("线程摘要");
    const delay = vi.spyOn(utilityModel,"generateText");
    try {
      for (const change of ["edit","switch"]) {
        const wait = Promise.withResolvers<string>();
        delay.mockReturnValueOnce(wait.promise);
        const pending = compact("09-race-"+change);
        expect(await compact("09-busy-"+change)).toMatchObject({outcome:"busy"});
        if (change === "edit") threadService.updateThread(thread,userId,{contextSummary:"desktop-wins"});
        else bind(newThread());
        wait.resolve("obsolete");
        expect(await pending).toMatchObject({outcome:change === "edit" ? "conflict" : "ignored"});
        expect(threadService.getThreadSummaryById(thread,userId)?.contextSummary).toBe("desktop-wins");
      }
    } finally { delay.mockRestore(); }
  } finally {
    models.set(userId,"utility",{binding:previous.utility});
    await app.close();
  }
},15000);

it("MPC-09 refuses stale stop and steering callbacks across two runs and a thread switch", async () => {
  const {channelRunAction: control} = await import("./host");
  const {channelThreadAction: act} = await import("./thread-actions");
  const a = newThread(), b = newThread(), bound = bind(a);
  const {app,send} = await openHost();
  const before = calls.length;
  try {
    const first = await send("first-09");
    await settled(a);
    pause09 = Promise.withResolvers<void>();
    const second = await send("run-09-second");
    await vi.waitFor(()=>expect(calls.at(-1)).toContain("run-09-second"),{timeout:4000});
    const stop = {type:"stop",runId:second!.runId!} as const;
    expect(await control(userId,bound,"09-stop-before",{type:"stop",runId:first!.runId!})).toMatchObject({outcome:"stale"});
    expect(await control(userId,bound,"09-stop-before",stop)).toMatchObject({replayed:true});
    expect(agentRunRepository.get(stop.runId)?.status).toBe("running");
    expect(await control(userId,bound,"09-stop",stop)).toMatchObject({outcome:"settled",runId:stop.runId,runStatus:"cancelled"});
    expect(await control(userId,bound,"09-stop",stop)).toMatchObject({replayed:true});
    const third = await send("run-09-third");
    await vi.waitFor(()=>expect(calls.at(-1)).toContain("run-09-third"),{timeout:4000});
    expect(await act(userId,bound,"09-switch-late",{type:"select",threadId:b})).toMatchObject({outcome:"selected"});
    const stale = {type:"steer",runId:third!.runId!,content:"never-forward"} as const;
    expect(await control(userId,bound,"09-stale-steer",stale)).toEqual({outcome:"ignored"});
    pause09.resolve();
    await settled(a);
    expect(history(b)).toEqual([]);
    expect(calls).toHaveLength(before+3);
    expect(await send("hello B")).toMatchObject({outcome:"submitted"});
    await settled(b);
    expect(history(b).map(m=>m.content)).toEqual(["hello B","Local answer"]);
    expect(calls.at(-1)).not.toContain("run-09-third");
    expect(calls.slice(before).join("")).not.toContain("never-forward");
  } finally {
    pause09?.resolve();
    pause09 = undefined;
    await app.close();
  }
},15000);

it("MPC-10 runs the same menu through native WeCom updates and numbered iLink choices", async () => {
  const {fixtureLanguageModelProvider} = await import("@/test-support/language-model-fixture");
  const {threadModel} = await import("@/language-models/thread-model");
  const {readDefaults} = await import("./presets");
  const {languageModelProviders} = await import("@/language-models/repository");
  const native = await wecomGateway(), wx = localILink();
  const app = Fastify();
  app.addHook("preHandler", async req => {req.authUser = userRepository.findById(userId)!;});
  installPiChannels(app);
  installWeixin(app,wx.request);
  installWecomRobots(app, async opts => new WSClient({...opts,wsUrl:native.wsUrl}));
  await app.ready();
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const tenant = integrationInstancesRepository.create({provider:"wecom",name:"10",enabled:true});
  const robot = integrationCapabilitiesRepository.create({instanceId:tenant.id,provider:"wecom",type:"wecom.smart_robot",
    name:"Mira",enabled:true,config:{botId:"bot-ws",secret:"secret-local-fixture",mentionName:"Mira",replyMode:"stream"}});
  const provider = fixtureLanguageModelProvider(userId,"http://127.0.0.1:"+(model.address() as {port:number}).port+"/v1",
    ["MPC-10-one","MPC-10-two","MPC-10-three"]);
  const before = calls.length;
  const wait = (f:()=>void) => vi.waitFor(f,{timeout:5000,interval:15});
  let seq = 0;
  try {
    for (const channel of ["weixin","wecom"] as const) {
      const wecom = channel === "wecom";
      const pin = {channel,instanceId:wecom ? "bot-ws" : "wx10",kind:"direct" as const,chatId:"menu10",senderId:"menu10"};
      const threadId = newThread();
      threadService.updateThread(threadId,userId,{title:"older-"+channel});
      if (!wecom) saveLogin(userId,pin.instanceId,pin.senderId,"https://ilinkai.weixin.qq.com","synthetic-login");
      app.piChannels.bind(userId,{...pin,threadId,asOwner:true});
      if (wecom) await app.wecomRobots.start(userId,robot.id);
      else expect((await app.inject({method:"POST",url:"/integrations/weixin/instances/wx10/start"})).statusCode).toBe(200);
      type Card = {task_id:string;card_type:string;main_title:{title:string};sub_title_text:string;button_list?:{text:string;key:string}[]};
      let view: Card | undefined;
      let last = "";
      const input = async (text:string, label?:string) => {
        const event = "cmd10-"+(++seq);
        if (wecom) {
          const index = native.frames.length;
          if (label) {
            const button = view?.button_list?.find(b=>b.text===label);
            expect(button,label).toBeDefined();
            native.click(event,view!,button!.key,pin.senderId);
          } else native.post(event,text,undefined,pin.senderId);
          await wait(()=>expect(native.frames.length).toBe(index+1));
          const frame = native.frames[index];
          expect(frame.headers.req_id).toBe("req-"+event);
          if (label) {
            expect(frame.cmd).toBe("aibot_respond_update_msg");
            expect(frame.body).toMatchObject({userids:[pin.senderId],response_type:"update_template_card",template_card:{task_id:view!.task_id}});
          } else expect(frame.cmd).toBe("aibot_respond_msg");
          view = frame.body.template_card as Card | undefined;
          if (view?.button_list) {
            expect(view.button_list.length).toBeLessThanOrEqual(6);
            expect(view.button_list.every(b=>b.key.length===36)).toBe(true);
          }
          last = view ? [view.main_title.title,view.sub_title_text,...(view.button_list??[]).map(b=>b.text)].join("\n")
            : (frame.body.stream as {content:string}).content;
        } else {
          const index = wx.sent.length;
          await wait(()=>expect(wx.polls.length).toBe(index+1));
          if (label) {
            const line = last.split("\n").find(l=>l.endsWith(". "+label));
            expect(line,label).toBeDefined();
            text = line!.split(".")[0];
          }
          wx.polls[index].feed({ret:0,get_updates_buf:event,msgs:[{
            message_id:event,message_type:1,from_user_id:pin.senderId,to_user_id:pin.instanceId,context_token:"token-"+seq,
            item_list:[{type:1,text_item:{text}}],
          }]});
          await wait(()=>expect(wx.sent.length).toBe(index+1));
          expect(wx.sent[index].context_token).toBe("token-"+seq);
          last = (wx.sent[index].item_list[0].text_item as {text:string}).text;
        }
        return last;
      };
      const choose = (label:string) => input("",label);
      expect(await input("/help")).toContain("/steer");
      if (wecom) {
        await input("/menu");
        expect(await choose("使用帮助")).toContain("下一页");
        expect(await choose("下一页")).toContain("上一页");
        expect(await choose("上一页")).toContain("/session");
      }
      expect(await input("/m")).toContain("当前对话");
      if (wecom) {
        expect(view?.card_type).toBe("button_interaction");
        native.click("foreign10",view!,view!.button_list![2].key,"stranger");
        native.click("wrong10",view!,"wrong-key",pin.senderId);
        native.click("wrongroom10",view!,view!.button_list![2].key,pin.senderId,"other-room");
      }
      expect(await choose("当前对话")).toContain("older-"+channel);
      expect(await choose("当前设置")).toContain("Mira");
      expect(await choose("工作区")).toContain("独立工作区");
      expect(await choose("独立工作区")).toContain("已保存");
      expect(threadService.getThreadSummaryById(threadId,userId)?.workspaceId).toBeNull();
      expect(await input("/model defaults")).toContain("下一页");
      expect(await choose("下一页")).toContain("MPC-10");
      expect(await choose("上一页")).toContain("跟随主模型");
      expect(await input("/defaults")).toContain("新对话默认值");
      expect(await choose("模型")).toContain("跟随主模型");
      expect(await choose("跟随主模型")).toContain("已保存");
      expect(readDefaults(userId,pin).model).toBeNull();
      expect(threadModel(threadId)).toBeFalsy();
      expect(await input("/menu")).toContain("新建对话");
      const previousView = view;
      expect(await choose("新建对话")).toContain("已新建");
      const next = resolveBinding(userId,pin)!;
      expect(next.threadId).not.toBe(threadId);
      if (wecom) {
        const key = previousView!.button_list!.find(b=>b.text==="新建对话")!.key;
        native.click("cmd10-"+seq,previousView!,key,pin.senderId);
        native.click("repeat10",previousView!,key,pin.senderId);
      }
      expect(await input("/rename 企划十号")).toContain("企划十号");
      expect(resolveBinding(userId,pin)?.id).toBe(next.id);
      expect(await input("/session")).toContain("企划十号");
      expect(await choose("归档")).toContain("确认归档");
      expect(await choose("确认归档")).toContain("已归档");
      expect(threadService.getThreadSummaryById(next.threadId,userId)?.status).toBe("archived");
      expect(await input("/sessions all older-"+channel)).toContain("older-"+channel);
      expect(await input("/new 后续")).toContain("后续");
      expect(await input("/history")).toContain("还没有消息");
      expect(await input("/agent")).toContain("Mira");
      expect(await input("/steer")).toContain("用法");
      expect(await input("/rename")).toContain("用法");
      expect(await input("/nope")).toContain("/help");
      expect(await input("/status")).toContain("没有运行");
      expect(await input("/menu")).toContain("任务控制");
      expect(await input(wecom ? "/cancel" : "0")).toContain("退出");
    }
    expect(calls).toHaveLength(before);
  } finally {
    languageModelProviders.remove(userId,provider.id);
    await app.close();
    await native.close();
  }
},25000);

it("MPC-10 rejects stale numeric selections and never sends commands to the model", async () => {
  const {initializeWeixin} = await import("../weixin/store");
  const {readDefaults} = await import("./presets");
  const {threadModel} = await import("@/language-models/thread-model");
  const {agentLanguageModelBindings} = await import("@/language-models/repository");
  initializeWeixin();
  const instance = {...config,channel:"weixin" as const,instanceId:"wx-choices"};
  const pin = {...address,channel:instance.channel,instanceId:instance.instanceId};
  saveLogin(userId,pin.instanceId,pin.senderId,"https://ilinkai.weixin.qq.com","synthetic-login");
  const a = newThread(), b = newThread();
  threadService.updateThread(b,userId,{title:"MPC10-target"});
  const select = (threadId:string) => bindThread(userId,{...pin,threadId});
  const bound = select(a);
  const {app,send} = await openHost(instance);
  const before = calls.length;
  const number = (result: ChannelResult | undefined, part:string) => {
    const line = result?.interaction?.text.split("\n").find(l=>/^\d+\. /.test(l) && l.includes(part));
    expect(line,part).toBeDefined();
    return line!.split(".")[0];
  };
  try {
    expect((await send("/HELP"))?.interaction?.text).toContain("/sessions");
    expect(await send("/bad")).toMatchObject({outcome:"unsupported"});
    expect((await send("/new "+"A".repeat(257)))?.interaction?.text).toContain("用法");
    expect((await send("/status oops"))?.interaction?.text).toContain("用法");
    expect((await send("/历史 0"))?.interaction?.text).toContain("用法");
    expect((await send("/stop",undefined,{senderId:"other"}))).toBeUndefined();
    const menu = await send("/menu","number-entry");
    const create = number(menu,"新建对话");
    expect(await send("/menu","number-entry")).toMatchObject({replayed:true});
    expect((await send("99"))?.interaction?.text).toContain("编号");
    const clock = vi.spyOn(Date,"now").mockReturnValue(Date.now()+11*60_000);
    try {
      expect((await send(create))?.interaction?.text).toContain("失效");
    } finally { clock.mockRestore(); }
    expect(resolveBinding(userId,pin)?.id).toBe(bound.id);
    await send("/菜单");
    const switched = select(b);
    expect((await send(create))?.interaction?.text).toContain("失效");
    expect(resolveBinding(userId,pin)?.id).toBe(switched.id);
    select(a);
    const found = await send("/sessions all MPC10-target");
    expect(await send(number(found,"MPC10-target"),"wx-select10")).toMatchObject({outcome:"selected"});
    expect(resolveBinding(userId,pin)?.threadId).toBe(b);
    await send("1","wx-select10");
    expect(history(b)).toEqual([]);
    const main = agentLanguageModelBindings.get(userId).main!;
    const defaults = await send("/model defaults");
    expect(await send(number(defaults,"gpt-4o"),"set-default10")).toMatchObject({outcome:"configured"});
    expect(readDefaults(userId,pin).model).toEqual(main);
    expect(threadModel(b)).toBeFalsy();
    const current = await send("/model");
    expect(await send(number(current,"gpt-4o"))).toMatchObject({outcome:"configured"});
    expect(threadModel(b)).toEqual(main);
    const defaultsAgain = await send("/workspace defaults");
    expect(await send(number(defaultsAgain,"独立工作区"))).toMatchObject({outcome:"configured"});
    expect(threadService.getThreadSummaryById(b,userId)?.workspaceId).toBe(workspaceId);
    expect(await send("/new next-ten","wx-new10")).toMatchObject({outcome:"created"});
    const next = resolveBinding(userId,pin)!;
    expect(threadModel(next.threadId)).toEqual(main);
    expect(threadService.getThreadSummaryById(next.threadId,userId)?.workspaceId).toBeNull();
    await send("/new next-ten","wx-new10");
    expect(resolveBinding(userId,pin)?.id).toBe(next.id);
    await send("/menu");
    expect((await send("0"))?.interaction?.text).toContain("退出");
    expect(calls).toHaveLength(before);
    expect(await send("1")).toMatchObject({outcome:"submitted"});
    await settled(next.threadId);
    expect(history(next.threadId)[0].content).toBe("1");
    expect(calls).toHaveLength(before+1);
    expect((await send("/history"))?.interaction?.text).toContain("Local answer");
    expect(history(a)).toEqual([]);
    expect(history(b)).toEqual([]);
  } finally { await app.close(); }
},15000);

it("MPC-10 scopes card callbacks to the actor, peer and run and only steers once", async () => {
  const a = newThread(), b = newThread();
  bind(a);
  const {app,send} = await openHost();
  const before = calls.length;
  const group = {target:{kind:"group" as const,chatId:"group10"},mentioned:true,senderId:"alice"};
  const cardAction = (result: ChannelResult | undefined,label:string) => {
    const view = result!.interaction!.menu!;
    const button = view.buttons.find(item=>item.label===label)!;
    return {action:{menuId:view.id,key:button.key}};
  };
  try {
    const help = await send("/help",undefined,group);
    expect(help!.interaction!.text).not.toContain("/sessions");
    expect(help!.interaction!.text).not.toContain("/workspace");
    expect((await send("/history",undefined,group))?.interaction?.text).toContain("无法使用");
    const groupView = await send("@",undefined,{...group,mentioned:false});
    expect(groupView).toBeUndefined();
    const press = cardAction(await send("/menu",undefined,group),"任务控制");
    expect(await send("",undefined,{...group,...press,senderId:"bob"})).toBeUndefined();
    expect(await send("",undefined,{...group,...press})).toMatchObject({outcome:"menu"});
    const task = await send("/task");
    const oldStop = cardAction(task,"停止");
    const other = await openHost({...config,instanceId:"another10"});
    try {
      bindThread(userId,{...address,instanceId:"another10",threadId:b,asOwner:true});
      expect(await other.send("",undefined,oldStop)).toBeUndefined();
    } finally { await other.app.close(); }
    const chooseNew = cardAction(await send("/menu"),"新建对话");
    bind(b);
    expect((await send("",undefined,chooseNew))?.interaction?.text).toContain("失效");
    expect(resolveBinding(userId,address)?.threadId).toBe(b);
    expect(calls).toHaveLength(before);
    pause09 = Promise.withResolvers<void>();
    const submitted = await send("run-09-interactive");
    await vi.waitFor(()=>expect(calls.at(-1)).toContain("run-09-interactive"),{timeout:4000});
    expect(await send("",undefined,oldStop)).toBeUndefined();
    expect(await send("/进度")).toMatchObject({outcome:"progress",runId:submitted!.runId});
    expect(await send("/steer focus-10","explicit10")).toMatchObject({outcome:"steered",runId:submitted!.runId});
    expect(await send("/steer focus-10","explicit10")).toMatchObject({replayed:true});
    const active = cardAction(await send("/task"),"停止");
    pause09.resolve();
    await settled(b);
    expect(calls.at(-1)!.split("focus-10")).toHaveLength(2);
    expect(history(b)).toHaveLength(2);
    expect(await send("",undefined,active)).toMatchObject({outcome:"stale"});
    expect(calls).toHaveLength(before+2);
  } finally {
    pause09?.resolve();
    pause09 = undefined;
    await app.close();
  }
},15000);

it("MPC-10 acknowledges slow native compaction inside the update window and reads its receipt without rerunning it", async () => {
  const thread = newThread();
  bind(thread);
  threadService.createMessage(thread,userId,{role:"user",content:"summary fixture",parts:[{type:"text",text:"summary fixture"}]});
  const {app,send} = await openHost();
  const pending = Promise.withResolvers<string>();
  const auxiliary = vi.spyOn(utilityModel,"generateText").mockReturnValue(pending.promise);
  const press = async (view:ChannelResult | undefined, label:string, eventId:string) => {
    const card = view!.interaction!.menu!;
    const key = card.buttons.find(button=>button.label===label)!.key;
    return send("",eventId,{action:{menuId:card.id,key}});
  };
  try {
    const first = await send("/session");
    const started = Date.now();
    const ack = await press(first,"压缩上下文","slow10");
    expect(Date.now()-started).toBeLessThan(5000);
    expect(ack?.interaction?.text).toContain("处理中");
    const again = await press(ack,"查看结果","check10");
    expect(again?.interaction?.text).toContain("处理中");
    pending.resolve("summary-ten");
    await vi.waitFor(()=>expect(threadService.getThreadSummaryById(thread,userId)?.contextSummary).toBe("summary-ten"));
    expect((await press(again,"查看结果","done10"))?.interaction?.text).toContain("已更新");
    expect(auxiliary).toHaveBeenCalledOnce();
  } finally {
    pending.resolve("summary-ten");
    auxiliary.mockRestore();
    await app.close();
  }
},10000);

async function pending11(send: Awaited<ReturnType<typeof openHost>>["send"], name: string) {
  fs.writeFileSync(path.join(root,name),"before");
  toolPlan.push({name:"edit",args:{path:name,edits:[{oldText:"before",newText:"after"}]}});
  const run = agentRunRepository.get((await send("edit "+name))!.runId!)!;
  await vi.waitFor(async () => {
    expect((await readDurableChatRun(run,userId)).pendingApproval?.toolId).toBe("edit");
  },{timeout:6000});
  return run;
}

async function cleanup11(threadId: string) {
  const run = agentRunRepository.findUnsettledDurableRun(threadId,userId);
  if (run && activeTrajectorySource(run)) await cancelDurableChat(run,userId);
}

it("MPC-11 native buttons bind the exact owner, run and action, never the next request", async () => {
  const id = newThread();
  const binding = bind(id);
  const {app, send} = await openHost();
  const peer = await openHost({...config,instanceId:"second-11"});
  const other = bindThread(userId,{...address,instanceId:"second-11",threadId:id,asOwner:true});
  setRemoteApproval(userId,other.id,true);
  const before = calls.length;
  const contents = () => fs.readFileSync(path.join(root,"native-11.txt"),"utf8");
  try {
    const run = await pending11(send,"native-11.txt");
    const request = (await readDurableChatRun(run,userId)).pendingApproval!;
    expect((await send("/进度"))?.interaction).toBeUndefined();
    setRemoteApproval(userId,binding.id,true);
    const status = await send("/进度");
    const menu = status?.interaction?.menu;
    expect(menu?.detail).toContain("native-11.txt");
    expect(JSON.stringify(menu)).not.toMatch(/before|after|inputHash|toolCallId/);
    for(const secret of [request.id,request.inputHash!,run.id,binding.id,root])
      expect(JSON.stringify(menu)).not.toContain(secret);
    const action = {menuId:menu!.id,key:menu!.buttons.find(b=>b.label.includes("批准"))!.key};
    expect((await peer.send("/进度"))?.interaction).toBeUndefined();
    expect(await peer.send("",undefined,{action})).toBeUndefined();
    expect(await send("",undefined,{action,senderId:"other"})).toBeUndefined();
    expect(await send("",undefined,{action:{...action,key:"fake"}})).toBeUndefined();
    expect(await send("",undefined,{action:{...action,menuId:"fake"}})).toBeUndefined();
    expect(contents()).toBe("before");
    const [first,copy] = await Promise.all([send("","act-11",{action}),send("","dup-11",{action})]);
    expect(first?.interaction?.text).toContain("已批准");
    expect(copy).toBeUndefined();
    await settled(id);
    expect(contents()).toBe("after");
    expect(calls.length-before).toBe(2);
    expect((await send("","act-11",{action}))?.replayed).toBe(true);
    const second = await pending11(send,"reject-11.txt");
    const next = (await send("/status"))!.interaction!.menu!;
    expect(await send("",undefined,{action})).toBeUndefined();
    expect((await readDurableChatRun(second,userId)).status).toBe("waiting_approval");
    const reject = {menuId:next.id,key:next.buttons.find(b=>b.label.includes("拒绝"))!.key};
    expect((await send("",undefined,{action:reject}))?.interaction?.text).toContain("已拒绝");
    await settled(id);
    expect(fs.readFileSync(path.join(root,"reject-11.txt"),"utf8")).toBe("before");
    expect(history(id)).toHaveLength(4);
    expect(calls.length-before).toBe(4);
  } finally {
    await cleanup11(id);
    await app.close();
    await peer.app.close();
  }
},20000);

it("MPC-11 stale choices cannot decide after desktop rejection, expiry, reconnection or rebind",async()=>{
  const id = newThread();
  const old = bind(id);
  let host = await openHost();
  const offer = async () => {
    const view=(await host.send("/status"))!.interaction!.menu!;
    return {menuId:view.id,key:view.buttons.find(b=>b.label.includes("批准"))!.key};
  };
  const act = (action:NonNullable<InboundMessage["action"]>) => host.send("",undefined,{action});
  try {
    const run=await pending11(host.send,"race-11.txt");
    const approval=(await readDurableChatRun(run,userId)).pendingApproval!;
    setRemoteApproval(userId,old.id,true);
    const revoked=await offer();
    setRemoteApproval(userId,old.id,false);
    setRemoteApproval(userId,old.id,true);
    expect((await act(revoked))?.interaction?.text).not.toContain("已批准");
    expect((await readDurableChatRun(run,userId)).status).toBe("waiting_approval");
    const first=await offer();
    const now=vi.spyOn(Date,"now").mockReturnValue(Date.now()+11*60_000);
    try {expect((await act(first))?.interaction?.text).toContain("失效");}finally{now.mockRestore();}
    const disconnected=await offer();
    await host.app.close();
    host=await openHost();
    expect(await act(disconnected)).toBeUndefined();
    const racing=await offer();
    await decideDurableChat(run,userId,approval.id,false);
    await settled(id);
    expect((await act(racing))?.interaction?.text).not.toContain("已批准");
    expect(fs.readFileSync(path.join(root,"race-11.txt"),"utf8")).toBe("before");
    const next=await pending11(host.send,"revoked-11.txt");
    const stale=await offer();
    unbindThread(userId,old.id);
    expect(bind(id).id).not.toBe(old.id);
    await act(stale);
    expect((await host.send("/status"))?.interaction).toBeUndefined();
    expect((await readDurableChatRun(next,userId)).status).toBe("waiting_approval");
    expect(fs.readFileSync(path.join(root,"revoked-11.txt"),"utf8")).toBe("before");
  }finally{
    await cleanup11(id);
    await host.app.close();
  }
},20000);

it("MPC-11 sends the original WeCom approval card and updates it exactly once on the SDK callback",async()=>{
  const gateway=await wecomGateway();
  const app=Fastify();
  installPiChannels(app);
  installWecomRobots(app,async opts=>new WSClient({...opts,wsUrl:gateway.wsUrl}));
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const instance=integrationInstancesRepository.create({provider:"wecom",name:"review",enabled:true});
  const robot=integrationCapabilitiesRepository.create({instanceId:instance.id,provider:"wecom",type:"wecom.smart_robot",
    name:"Approval",enabled:true,config:{botId:"bot-ws",secret:"secret-local-fixture",mentionName:"Mira",replyMode:"stream"}});
  const threadId=newThread(), file=path.join(root,"sdk-11.txt");
  const recipient="review-11";
  const binding=bindThread(userId,{channel:"wecom",instanceId:"bot-ws",kind:"direct",chatId:recipient,senderId:recipient,threadId,asOwner:true});
  setRemoteApproval(userId,binding.id,true);
  const before=calls.length;
  try{
    await app.ready();
    await app.wecomRobots.start(userId,robot.id);
    fs.writeFileSync(file,"before");
    toolPlan.push({name:"edit",args:{path:"sdk-11.txt",edits:[{oldText:"before",newText:"after"}]}});
    gateway.post("card11","edit",undefined,recipient);
    await vi.waitFor(()=>expect(gateway.frames).toHaveLength(1),{timeout:6000});
    const card=gateway.frames[0].body.template_card as {task_id:string;button_list:{text:string;key:string}[]};
    expect(card).toMatchObject({card_type:"button_interaction",sub_title_text:expect.stringContaining("sdk-11.txt")});
    expect(JSON.stringify(card)).not.toMatch(/before|after|secret-local|inputHash/);
    const button=card.button_list.find(b=>b.text==="批准一次")!;
    const run=agentRunRepository.findUnsettledDurableRun(threadId,userId)!;
    const request=(await readDurableChatRun(run,userId)).pendingApproval!;
    gateway.click("invalid11",card,button.key,"stranger");
    gateway.click("ok11",card,button.key,recipient);
    gateway.click("ok11-copy",card,button.key,recipient);
    await settled(threadId);
    expect(fs.readFileSync(file,"utf8")).toBe("after");
    expect(calls.length-before).toBe(2);
    expect(gateway.frames[1]).toMatchObject({cmd:"aibot_respond_update_msg",headers:{req_id:"req-ok11"},
      body:{userids:[recipient],template_card:{task_id:card.task_id,sub_title_text:expect.stringContaining("已批准")}}});
    await vi.waitFor(()=>expect(gateway.frames).toHaveLength(3));
    expect(gateway.frames[2]).toMatchObject({cmd:"aibot_send_msg",
      body:{chatid:recipient,markdown:{content:"Local answer"}}});
    expect(gateway.frames.filter(frame=>frame.cmd==="aibot_respond_update_msg")).toHaveLength(1);
    const stored=agentRunRepository.get(run.id)!;
    expect(stored.status).toBe("completed");
    console.info("MPC-11 WeCom",request.id.slice(0,8),run.id.slice(0,8),stored.status,"approved");
  }finally{
    await cleanup11(threadId);
    await app.close();
    await gateway.close();
  }
},18000);

it("MPC-11 iLink accepts only one explicit unquoted command for the displayed operation",async()=>{
  const wx=localILink(),app=Fastify();
  app.addHook("preHandler",async req=>{req.authUser=userRepository.findById(userId)!;});
  installPiChannels(app);
  installWeixin(app,wx.request);
  await app.ready();
  const threadId=newThread(), bot="wx11", peer="phone11";
  saveLogin(userId,bot,peer,"https://ilinkai.weixin.qq.com","synthetic-login");
  const b=app.piChannels.bind(userId,{channel:"weixin",instanceId:bot,kind:"direct",chatId:peer,senderId:peer,threadId});
  setRemoteApproval(userId,b.id,true);
  const before=calls.length;
  let n=0;
  async function send(text:string,extra={}) {
    const index=n++, output=wx.sent.length;
    await vi.waitFor(()=>expect(wx.polls.length).toBeGreaterThan(index),{timeout:5000});
    wx.polls[index].feed({ret:0,get_updates_buf:"wx11-"+n,msgs:[{
      from_user_id:peer,to_user_id:bot,message_type:1,message_id:"wx11-"+n,context_token:"token-"+n,
      item_list:[{type:1,text_item:{text},...extra}],
    }]});
    await vi.waitFor(()=>expect(wx.sent[output]).toBeDefined(),{timeout:6000});
    return (wx.sent[output].item_list[0].text_item as {text:string}).text;
  }
  const file=path.join(root,"wx-11.txt");
  try {
    await app.inject({method:"POST",url:"/integrations/weixin/instances/"+bot+"/start"});
    fs.writeFileSync(file,"before");
    toolPlan.push({name:"edit",args:{path:"wx-11.txt",edits:[{oldText:"before",newText:"after"}]}});
    const display=await send("edit");
    expect(display).toContain("wx-11.txt");
    const code=display.match(/\/批准 ([a-f0-9]{10})/)![1];
    expect(display).toContain("/拒绝 "+code);
    const run=agentRunRepository.findUnsettledDurableRun(threadId,userId)!;
    const request=(await readDurableChatRun(run,userId)).pendingApproval!;
    await send("1");
    await send("/批准 "+code,{ref_msg:{title:"quoted"}});
    await send("/批准 "+code,{forward_msg:{}});
    await send("/批准 ffffffffff");
    const next=await send("同意");
    expect((await readDurableChatRun(run,userId)).pendingApproval?.id).toBe(request.id);
    expect(fs.readFileSync(file,"utf8")).toBe("before");
    const fresh=next.match(/\/拒绝 ([a-f0-9]{10})/)![1];
    expect(fresh).not.toBe(code);
    await send("/批准 "+code);
    expect(await send("/拒绝 "+fresh)).toContain("已拒绝");
    await settled(threadId);
    await vi.waitFor(()=>expect(wx.sent.at(-1)?.item_list).toMatchObject([{text_item:{text:"Local answer"}}]));
    expect(await send("/批准 "+fresh)).toContain("失效");
    expect(wx.sent.length).toBe(n+1);
    expect(wx.sent.filter(item=>(item.item_list[0].text_item as {text:string}).text==="Local answer")).toHaveLength(1);
    expect(fs.readFileSync(file,"utf8")).toBe("before");
    expect(calls.length-before).toBe(2);
    expect(history(threadId)).toHaveLength(2);
    expect(agentRunRepository.get(run.id)?.status).toBe("completed");
    console.info("MPC-11 Weixin",request.id.slice(0,8),run.id.slice(0,8),"rejected");
  }finally{
    await cleanup11(threadId);
    await app.close();
  }
},22000);

it("MPC-11 isolates simultaneous pending operations and rejects changed input on the same approval ID", async () => {
  const a = newThread(), b = newThread();
  const owner = bind(a);
  const other = bindThread(userId,{...address,instanceId:"parallel-11",threadId:b,asOwner:true});
  setRemoteApproval(userId,owner.id,true);
  setRemoteApproval(userId,other.id,true);
  const first = await openHost(), second = await openHost({...config,instanceId:"parallel-11"});
  const edit = vi.spyOn(getToolImplementation("edit")!, "execute");
  const before = calls.length;
  try {
    const one = await pending11(first.send,"left-11.txt");
    const two = await pending11(second.send,"right-11.txt");
    const live = await readDurableChatRun(one,userId);
    const original = live.pendingApproval!;
    const right = (await readDurableChatRun(two,userId)).pendingApproval!;
    expect(original.id).not.toBe(right.id);
    const signal = new AbortController().signal;
    // A stale projection with a valid hash for different arguments must not
    // release the real native memo, even if all other identifiers match.
    const input = {...original.input,path:"renamed-11.txt"};
    const inputHash = createInvocationInputHash({toolId:"edit",args:input,source:"native"});
    const stale = offerApproval(userId,owner,{...live,pendingApproval:{...original,input,inputHash}},signal)!.menu!;
    const eventId = "stale-11";
    const choice = menuSession(userId,owner,signal).read({eventId,target,senderId:owner.senderId,
      action:{menuId:stale.id,key:stale.buttons[0].key}});
    if (!choice || typeof choice === "string" || !choice.decision) throw Error("Expected an approval");
    const event = inboundEvent(userId,config,eventId);
    const result = await submitDecision(userId,owner,event,signal,choice.decision);
    expect(result.outcome).not.toBe("approved");
    expect((await readDurableChatRun(one,userId)).pendingApproval?.id).toBe(original.id);
    const leftCard = (await first.send("/进度"))!.interaction!.menu!;
    const rightCard = (await second.send("/进度"))!.interaction!.menu!;
    expect(leftCard.title).not.toBe(rightCard.title);
    expect(leftCard.detail).toContain("left-11.txt");
    expect(rightCard.detail).toContain("right-11.txt");
    const approve = {menuId:leftCard.id,key:leftCard.buttons[0].key};
    const reject = {menuId:rightCard.id,key:rightCard.buttons[1].key};
    expect(await second.send("",undefined,{action:approve})).toBeUndefined();
    expect(await first.send("",undefined,{action:reject})).toBeUndefined();
    expect(edit).not.toHaveBeenCalled();
    expect((await second.send("",undefined,{action:reject}))?.outcome).toBe("rejected");
    await settled(b);
    expect(edit).not.toHaveBeenCalled();
    expect((await readDurableChatRun(one,userId)).pendingApproval?.id).toBe(original.id);
    expect((await first.send("",undefined,{action:approve}))?.outcome).toBe("approved");
    await settled(a);
    expect(edit).toHaveBeenCalledOnce();
    expect(fs.readFileSync(path.join(root,"right-11.txt"),"utf8")).toBe("before");
    expect(fs.readFileSync(path.join(root,"left-11.txt"),"utf8")).toBe("after");
    expect(calls.length-before).toBe(4);
    console.info("MPC-11",original.id.slice(0,8),"approved executions=1",right.id.slice(0,8),"rejected executions=0");
  } finally {
    edit.mockRestore();
    await cleanup11(a);
    await cleanup11(b);
    await first.app.close();
    await second.app.close();
  }
},20000);

it("MPC-11 leaves sensitive or unverifiable targets on Desktop despite an active grant", async () => {
  const id = newThread();
  const owner = bind(id);
  setRemoteApproval(userId,owner.id,true);
  const {app,send} = await openHost();
  try {
    const run = await pending11(send,"sk-synthetic11.txt");
    const status = await send("/进度");
    expect(status?.outcome).toBe("desktop_approval");
    expect(status?.interaction).toBeUndefined();
    const live = await readDurableChatRun(run,userId);
    const signal = new AbortController().signal;
    expect(offerApproval(userId,owner,{...live,pendingApproval:{...live.pendingApproval!,inputHash:undefined}},signal))
      .toBeUndefined();
    expect((await readDurableChatRun(run,userId)).pendingApproval?.id).toBe(live.pendingApproval?.id);
    expect(fs.readFileSync(path.join(root,"sk-synthetic11.txt"),"utf8")).toBe("before");
  } finally {
    await cleanup11(id);
    await app.close();
  }
},12000);

it("MPC-11 checks changing host policy and reconciles a lost acknowledgement without a second decision", async () => {
  const id = newThread();
  const owner = bind(id);
  setRemoteApproval(userId,owner.id,true);
  const {app,send} = await openHost();
  const edits = vi.spyOn(getToolImplementation("edit")!,"execute");
  const policy = vi.spyOn(invocation,"nativeInvocationPolicy");
  const decide = transport.decideDurableChat;
  const decisions = vi.spyOn(transport,"decideDurableChat");
  const before = calls.length;
  try {
    const run = await pending11(send,"reconcile-11.txt");
    const approval = (await readDurableChatRun(run,userId)).pendingApproval!;
    const offer = async () => {
      const menu = (await send("/进度"))!.interaction!.menu!;
      return {menuId:menu.id,key:menu.buttons[0].key};
    };
    const withdrawn = await offer();
    policy.mockReturnValue({type:"deny",reason:"not for IM"});
    await send("",undefined,{action:withdrawn});
    expect((await send("/进度"))?.outcome).toBe("desktop_approval");
    policy.mockImplementation(() => { throw Error("policy unavailable"); });
    const unknown = await send("/进度");
    expect(unknown?.outcome).toBe("desktop_approval");
    expect(unknown?.interaction).toBeUndefined();
    expect(edits).not.toHaveBeenCalled();
    expect((await readDurableChatRun(run,userId)).pendingApproval?.id).toBe(approval.id);
    policy.mockRestore();
    decisions.mockClear();
    const action = await offer();
    decisions.mockImplementationOnce(async (...args) => {
      await decide(...args);
      throw Error("lost acknowledgement");
    });
    const reply = await send("","lost-11",{action});
    expect(reply?.outcome).toBe("stale");
    expect(reply?.interaction?.text).toContain("/进度");
    await settled(id);
    expect((await send("","lost-11",{action}))?.replayed).toBe(true);
    expect(await send("",undefined,{action})).toBeUndefined();
    expect(await send("/进度")).toMatchObject({runId:run.id,runStatus:"completed"});
    expect(edits).toHaveBeenCalledOnce();
    expect(decisions).toHaveBeenCalledOnce();
    expect(calls.length-before).toBe(2);
    expect(history(id)).toHaveLength(2);
    console.info("MPC-11 lost ack",approval.id.slice(0,8),"executions=1 deliveries=1");
  } finally {
    policy.mockRestore();
    decisions.mockRestore();
    edits.mockRestore();
    await cleanup11(id);
    await app.close();
  }
},15000);

async function beginSend05(threadId:string,args:Record<string,unknown>,fileHref?:string) {
  const start = calls.length;
  toolPlan.push(
    {name:"tool_search",args:{query:"channel_targets"}},
    {name:"channel_targets",args:fileHref?{fileHref}:{}},
    {name:"tool_search",args:{query:"channel_send"}},
    {name:"channel_send",args},
  );
  const submitted = await submitHostChat({userId,provider:"default",isRemoteCaller:false,body:{
    id:threadId,messageId:crypto.randomUUID(),appendAtTail:{expectedTailMessageId:history(threadId).at(-1)?.id??null},
    messages:[{role:"user",parts:[{type:"text",text:"请把指定内容发给选中的机器人"}]}],
  }});
  submitted.stream.destroy();
  const run = submitted.run;
  await vi.waitFor(async()=>{
    const pending = (await readDurableChatRun(run,userId)).pendingApproval;
    expect(pending?.toolId).toBe("channel_send");
  },{timeout:6000});
  const offered = (raw:string) => JSON.parse(raw).tools.map((t:{function:{name:string}})=>t.function.name);
  expect(offered(calls[start])).not.toContain("channel_send");
  expect(offered(calls[start+1])).toContain("channel_targets");
  expect(offered(calls[start+3])).toContain("channel_send");
  expect(calls[start+2]).toContain(args.targetId);
  const pending = (await readDurableChatRun(run,userId)).pendingApproval!;
  return {run,start,async decide(allow:boolean){
    await decideDurableChat(run,userId,pending.id,allow);
    await settled(threadId);
  }};
}

it("MPC-05 discovers only reachable Weixin recipients, approves an exact send and never pushes a desktop turn",async()=>{
  const app=Fastify(), gateway=localILink();
  app.addHook("preHandler",async request=>{request.authUser=userRepository.findById(userId)!;});
  installPiChannels(app);
  installWeixin(app,gateway.request);
  await app.ready();
  const threadId=newThread(),bot="chat-05",peer="phone-05";
  saveLogin(userId,bot,peer,"https://ilinkai.weixin.qq.com","synthetic-login");
  const b=app.piChannels.bind(userId,{channel:"weixin",instanceId:bot,kind:"direct",chatId:peer,senderId:peer,threadId});
  const target=targetId(b);
  try {
    await app.inject({method:"POST",url:"/integrations/weixin/instances/"+bot+"/start"});
    await vi.waitFor(()=>expect(gateway.polls).toHaveLength(1));
    expect(availableTargets(userId)).toEqual([]);
    await desktopTurn(threadId,"ordinary desktop request");
    expect(calls.at(-1)).not.toContain("channel_targets");
    expect(gateway.sent).toEqual([]);
    gateway.polls[0].feed({ret:0,get_updates_buf:"cursor-05",msgs:[{
      from_user_id:peer,to_user_id:bot,message_type:1,message_id:"cmd-05",context_token:"ctx-local-05",
      item_list:[{type:1,text_item:{text:"/进度"}}],
    }]});
    await vi.waitFor(()=>expect(gateway.sent).toHaveLength(1));
    expect(availableTargets(userId).map(targetId)).toContain(target);
    await desktopTurn(threadId,"another ordinary desktop request");
    expect(gateway.sent).toHaveLength(1);
    expect(calls.at(-1)).toContain("IM delivery via 微信 (WeChat).");
    expect(calls.at(-1)).not.toContain("企业微信 (WeCom)");
    const denied=await beginSend05(threadId,{targetId:target,text:"not sent"});
    await denied.decide(false);
    expect(gateway.sent).toHaveLength(1);
    const yes=await beginSend05(threadId,{targetId:target,text:"approved delivery"});
    expect(gateway.sent).toHaveLength(1);
    await yes.decide(true);
    expect(gateway.sent).toHaveLength(2);
    expect(gateway.sent[1]).toMatchObject({to_user_id:peer,item_list:[{text_item:{text:"approved delivery"}}]});
    expect(calls.at(-1)).toContain("acceptedParts");
    expect(calls.slice(yes.start).join("")).not.toMatch(/ctx-local-05|synthetic-login/);
    const row=getSqlite().prepare("SELECT state,next_part,payload FROM pi_channel_deliveries WHERE run_id=?").get(yes.run.id);
    expect(row).toEqual({state:"accepted",next_part:1,payload:null});
    console.info("MPC-05 iLink",yes.run.id.slice(0,8),"accepted=1 denied=0 desktop=0");
  } finally {
    toolPlan.length=0;
    await cleanup11(threadId);
    await app.inject({method:"DELETE",url:"/integrations/weixin/instances/"+bot});
    await app.close();
  }
},25000);

it("MPC-05 sends a committed file through the local WeCom SDK and rechecks the exact bytes at approval",async()=>{
  const app=Fastify(), gateway=await wecomGateway();
  installPiChannels(app);
  installWecomRobots(app,async opts=>new WSClient({...opts,wsUrl:gateway.wsUrl}));
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const instance=integrationInstancesRepository.create({provider:"wecom",name:"delivery",enabled:true});
  const robot=integrationCapabilitiesRepository.create({instanceId:instance.id,provider:"wecom",type:"wecom.smart_robot",
    name:"Delivery",enabled:true,config:{botId:"bot-ws",secret:"secret-local-fixture",mentionName:"Mira",replyMode:"stream"}});
  const source=newThread(), dest=newThread();
  const b=bindThread(userId,{channel:"wecom",instanceId:"bot-ws",kind:"group",chatId:"group-05",threadId:dest});
  const name="result05.bin",href="#mira-workspace/"+name;
  const bytes=Buffer.from([0,1,255,13,10,27]);
  fs.writeFileSync(path.join(root,name),bytes);
  try {
    await app.ready();
    await app.wecomRobots.start(userId,robot.id);
    expect(availableTargets(userId,{id:b.id,audience:"group"}).map(targetId)).toEqual([targetId(b)]);
    expect(availableTargets(userId+1)).toEqual([]);
    nextAnswer05="[result]("+href+")";
    await desktopTurn(source,"publish fixture");
    const sourceMessage = history(source).at(-1)!;
    expect(sourceMessage.content).toContain(href);
    const file = {messageId:sourceMessage.id,href,sha256:createHash("sha256").update(bytes).digest("hex")};
    const args = {targetId:targetId(b),file};
    const plan=await beginSend05(source,args,href);
    expect(calls[plan.start+2]).toContain(file.sha256);
    expect(gateway.frames).toHaveLength(0);
    await plan.decide(true);
    expect(gateway.frames.map(f=>f.cmd)).toEqual([
      "aibot_upload_media_init","aibot_upload_media_chunk","aibot_upload_media_finish","aibot_send_msg",
    ]);
    expect(gateway.frames[1].body.base64_data).toBe(bytes.toString("base64"));
    expect(gateway.frames[3].body).toMatchObject({chatid:"group-05",msgtype:"file",file:{media_id:"media"}});
    const changed=await beginSend05(source,args,href);
    fs.writeFileSync(path.join(root,name),"substitution");
    await changed.decide(true);
    expect(calls.at(-1)).toContain("file_changed");
    expect(gateway.frames).toHaveLength(4);
    const current=agentRunRepository.get(changed.run.id)!;
    const larger = Buffer.concat([Buffer.alloc(65536, 7), bytes]);
    fs.writeFileSync(path.join(root,name),larger);
    const prepared = await inspectFile(current,href);
    expect(prepared.attachment).toBeUndefined();
    expect(prepared.file.sha256).toBe(createHash("sha256").update(larger).digest("hex"));
    expect((await inspectFile(current,href,prepared.file)).attachment?.bytes.equals(larger)).toBe(true);
    await expect(inspectFile(current,"#mira-workspace/../secret")).rejects.toThrow("invalid_file_reference");
    await expect(inspectFile(current,"/etc/passwd")).rejects.toThrow("invalid_file_reference");
    await expect(inspectFile({...current,threadId:dest},href,file)).rejects.toThrow("file_unavailable");
    fs.unlinkSync(path.join(root,name));
    await expect(inspectFile(current,href,file)).rejects.toThrow("file_unavailable");
    fs.symlinkSync("note.txt",path.join(root,name));
    await expect(inspectFile(current,href,file)).rejects.toThrow("file_unavailable");
    fs.unlinkSync(path.join(root,name));
    fs.writeFileSync(path.join(root,name),"");
    fs.truncateSync(path.join(root,name),MAX_UPLOAD_FILE_BYTES+1);
    await expect(inspectFile(current,href,file)).rejects.toThrow("file_too_large");
    const withdrawn=await beginSend05(source,{targetId:targetId(b),text:"must not leave"});
    unbindThread(userId,b.id);
    await withdrawn.decide(true);
    expect(calls.at(-1)).toContain("target_unavailable");
    expect(gateway.frames).toHaveLength(4);
    console.info("MPC-05 WeCom",plan.run.id.slice(0,8),"file=1 changed=0 revoked=0");
  } finally {
    nextAnswer05=undefined;
    toolPlan.length=0;
    await cleanup11(source);
    await app.close();
    await gateway.close();
    fs.rmSync(path.join(root,name),{force:true});
  }
},25000);

it("MPC-05 resumes only unacknowledged parts, and never retries an unknown or revoked send",async()=>{
  const source=newThread(),dest=newThread();
  const active=bind(source);
  const receiver=bindThread(userId,{channel:"wecom",instanceId:"parts-05",kind:"direct",chatId:"desk05",
    senderId:"desk05",threadId:dest,asOwner:true});
  const scope={channel:receiver.channel,accountId:String(userId),instanceId:receiver.instanceId};
  const messages:OutboundMessage[]=[];
  let connected = new AbortController();
  let behavior:"pause"|"retry"|"ok"|"unknown"|"forbidden"="pause";
  const connect=()=>{
    connected=new AbortController();
    connectDelivery(scope,{signal:connected.signal,ready:()=>!connected.signal.aborted,async send(message){
      expect(message.isCurrent?.()).toBe(true);
      messages.push(message);
      if(behavior==="pause") connected.abort();
      if(behavior==="retry"){
        behavior="ok";
        return {status:"failed",code:"temporary",retryable:true};
      }
      if(behavior==="unknown")throw Error("no acknowledgement");
      if(behavior==="forbidden")return {status:"failed",code:"forbidden",retryable:false};
      return {status:"accepted",receiptId:"ack-"+messages.length};
    }});
  };
  const {app,send}=await openHost();
  const args=(text:string)=>({targetId:targetId(receiver),text});
  const state=(id:string)=>getSqlite().prepare("SELECT id,state,next_part,code FROM pi_channel_deliveries WHERE run_id=?")
    .get(id) as {id:string;state:string;next_part:number;code:string|null};
  try {
    connect();
    const original="🧭甲".repeat(1300);
    const long=await beginSend05(source,args(original));
    await long.decide(true);
    expect(state(long.run.id)).toMatchObject({state:"pending",next_part:1});
    expect(messages).toHaveLength(1);
    const count=calls.length;
    agentRunStore.clear();
    resetDatabaseClients();
    behavior="retry";
    connect();
    await vi.waitFor(()=>expect(state(long.run.id)).toMatchObject({state:"accepted",next_part:3}));
    expect(messages).toHaveLength(4);
    expect(messages[1].deliveryId).toBe(messages[2].deliveryId);
    expect(new Set(messages.map(m=>m.deliveryId)).size).toBe(3);
    expect(messages.map(m=>m.text).filter((_,i)=>i!==1).join("")).toBe(original);
    expect(messages.every(m=>Buffer.byteLength(m.text!)<=3800)).toBe(true);
    expect((await send("/投递"))?.interaction?.text).toContain("平台已接收");
    expect(calls).toHaveLength(count);

    behavior="unknown";
    const lost=await beginSend05(source,args("unknown ack"));
    await lost.decide(true);
    expect(state(lost.run.id)).toMatchObject({state:"unknown",next_part:0,code:"no_receipt"});
    expect(messages).toHaveLength(5);
    expect((await send("/delivery"))?.interaction?.text).toContain("结果未知");
    expect(deliveryReceipt(lost.run,state(lost.run.id).id).status).toBe("unknown");
    expect(()=>deliveryReceipt({...lost.run,threadId:dest},state(lost.run.id).id)).toThrow("delivery_not_found");
    connected.abort();
    connect();
    restoreDeliveries(scope);
    expect(messages).toHaveLength(5);

    behavior="forbidden";
    const refused=await beginSend05(source,args("blocked"));
    await refused.decide(true);
    expect(state(refused.run.id)).toMatchObject({state:"failed",code:"forbidden"});
    expect(messages).toHaveLength(6);
    const report=await send("/投递");
    expect(report?.interaction?.text).toContain("平台拒绝");
    expect(report?.interaction?.text).not.toMatch(/unknown ack|blocked|desk05/);

    behavior="pause";
    const stale=await beginSend05(source,args("x".repeat(6000)));
    await stale.decide(true);
    expect(state(stale.run.id)).toMatchObject({state:"pending",next_part:1});
    bindThread(userId,{channel:"wecom",instanceId:scope.instanceId,kind:"direct",chatId:"desk05",
      senderId:"desk05",threadId:newThread(),asOwner:true});
    expect(state(stale.run.id)).toMatchObject({state:"failed",code:"unbound"});
    connect();
    expect(messages).toHaveLength(7);
    expect(resolveBinding(userId,active)?.id).toBe(active.id);
    console.info("MPC-05",state(long.run.id).id.slice(0,8),"parts=3 retry=1 unknownResends=0 staleResends=0");
  }finally{
    connected.abort();
    toolPlan.length=0;
    await cleanup11(source);
    await app.close();
  }
},30000);

it("MPC-05 WeCom approves one current-turn file to Weixin, replays neither the upload nor the model",async()=>{
  const app=Fastify(), gateway=await wecomGateway(), wx=localILink();
  app.addHook("preHandler",async req=>{req.authUser=userRepository.findById(userId)!;});
  installPiChannels(app);
  installWeixin(app,wx.request);
  installWecomRobots(app,async opts=>new WSClient({...opts,wsUrl:gateway.wsUrl}));
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const instance=integrationInstancesRepository.create({provider:"wecom",name:"review-05",enabled:true});
  const robot=integrationCapabilitiesRepository.create({instanceId:instance.id,provider:"wecom",type:"wecom.smart_robot",
    name:"Delivery",enabled:true,config:{botId:"bot-ws",secret:"secret-local-fixture",mentionName:"Mira",replyMode:"stream"}});
  const source=newThread(), bot="wx-cross05", peer="receiver05", actor="sender05";
  const origin=bindThread(userId,{channel:"wecom",instanceId:"bot-ws",kind:"direct",chatId:actor,senderId:actor,threadId:source,asOwner:true});
  setRemoteApproval(userId,origin.id,true);
  const name="fresh05.txt",href="#mira-workspace/"+name;
  const bytes=Buffer.from("current-turn content 05");
  fs.writeFileSync(path.join(root,name),bytes);
  try {
    await app.ready();
    await app.wecomRobots.start(userId,robot.id);
    saveLogin(userId,bot,peer,"https://ilinkai.weixin.qq.com","synthetic-login");
    const dest=app.piChannels.bind(userId,{channel:"weixin",instanceId:bot,kind:"direct",chatId:peer,senderId:peer,threadId:newThread()});
    await app.inject({method:"POST",url:"/integrations/weixin/instances/"+bot+"/start"});
    await vi.waitFor(()=>expect(wx.polls).toHaveLength(1));
    wx.polls[0].feed({ret:0,get_updates_buf:"start",msgs:[{
      from_user_id:peer,to_user_id:bot,message_type:1,message_id:"wx-05",context_token:"wx-token-05",
      item_list:[{type:1,text_item:{text:"/进度"}}],
    }]});
    await vi.waitFor(()=>expect(wx.sent).toHaveLength(1));
    const start=calls.length;
    toolPlan.push(
      {name:"tool_search",args:{query:"channel_targets"},text:"[file]("+href+")"},
      {name:"channel_targets",args:{fileHref:href}},
      {name:"tool_search",args:{query:"channel_send"}},
      {name:"channel_send",args:{targetId:targetId(dest)},usePreparedFile:true},
    );
    gateway.post("cross05","把这次的文件发到我的微信",undefined,actor);
    await vi.waitFor(()=>expect(gateway.frames.length).toBeGreaterThan(0),{timeout:6000});
    expect(calls[start]).toContain("This turn came from a 企业微信 (WeCom) direct chat.");
    expect(calls[start+2]).toContain(createHash("sha256").update(bytes).digest("hex"));
    const card=gateway.frames[0].body.template_card as {task_id:string;button_list:{text:string;key:string}[]};
    expect(card).toMatchObject({sub_title_text:expect.stringContaining("发送文件 fresh05.txt 至 微信本人")});
    expect(wx.sent).toHaveLength(1);
    const button=card.button_list.find(b=>b.text==="批准一次")!;
    gateway.click("allow05",card,button.key,actor);
    gateway.click("repeat05",card,button.key,actor);
    await settled(source);
    await vi.waitFor(()=>expect(gateway.frames).toHaveLength(3));
    expect(wx.sent).toHaveLength(2);
    expect(wx.sent[1]).toMatchObject({to_user_id:peer,item_list:[{type:4,file_item:{file_name:name}}]});
    expect(gateway.frames.filter(f=>f.cmd==="aibot_respond_update_msg")).toHaveLength(1);
    expect(gateway.frames[2]).toMatchObject({cmd:"aibot_send_msg",body:{chatid:actor}});
    expect(calls.length-start).toBe(5);
    expect(calls.slice(start).join("")).not.toMatch(/wx-token-05|synthetic-login|secret-local-fixture/);
    const summary=getSqlite().prepare("SELECT kind,state,next_part FROM pi_channel_deliveries WHERE thread_id=? ORDER BY kind").all(source);
    expect(summary).toEqual([{kind:"file",state:"accepted",next_part:1},{kind:"result",state:"accepted",next_part:1}]);
  }finally{
    toolPlan.length=0;
    await cleanup11(source);
    await app.inject({method:"DELETE",url:"/integrations/weixin/instances/"+bot});
    await app.close();
    await gateway.close();
  }
},25000);

// Regular CI uses only synthetic WeCom accounts.
it("MPC-12 discovers office tools and Skills per robot without requiring the sender to be the Office authorizer", async () => {
  const app = Fastify();
  const actor = {id:userId, username:"channel-user", role:"user" as const};
  const token = createLocalLoginAccessToken(actor);
  const other = newThread(), thread = newThread(), b = bind(thread);
  const simulation = officeFixture();
  app.addHook("preHandler",async req=>{ req.authUser = actor; });
  const second = officeFixture("other-company");
  installPiChannels(app,async id=>id==="cap"?simulation.cli:second.cli);
  installWecomRobots(app);
  await app.ready();
  const url = "/integrations/pi-channel/wecom/cap/office";
  const headers = {authorization:"Bearer "+token};
  const update = async (enabled:boolean,desktop?:boolean,id="cap") => (await app.inject({
    url:url.replace("/cap/","/"+id+"/"),headers,method:"PUT",payload:{enabled,desktop},
  })).json().data;
  const local = async (id:string) => {
    const result=await submitHostChat({userId,provider:"default",isRemoteCaller:false,localBrowserToken:token,body:{
      id,messageId:crypto.randomUUID(),appendAtTail:{expectedTailMessageId:history(id).at(-1)?.id??null},
      messages:[{role:"user",parts:[{type:"text",text:"企微办公环境检查"}]}],
    }});
    result.stream.destroy();
    await settled(id);
    return calls.at(-1)!;
  };
  const uri="skill://wecomcli-calendar/SKILL.md";
  const contact="skill://wecomcli-contact/SKILL.md";
  try {
    expect((await app.inject({url,method:"GET"})).statusCode).toBe(403);
    expect(await local(other)).not.toContain(uri);
    expect(simulation.writes).toBe(0);
    simulation.denied = "contact.users.search";
    const view = await update(true);
    expect(view).toMatchObject({state:"ready",enabled:true,desktop:true});
    expect(view.tools).toEqual(expect.arrayContaining(["wecom_schedule_free","wecom_schedule_list"]));
    expect(view.tools).toContain("wecom_schedule_create");
    const desktop=await local(other);
    expect(desktop).toContain(uri);
    expect(desktop).not.toContain(contact);
    expect(desktop).not.toContain("office-opaque");
    expect(desktop).not.toContain("OFFICE-PRIVATE-MARKER");
    await desktopTurn(other,"unverified remote");
    expect(calls.at(-1)).not.toContain(uri);
    expect((await update(true,undefined,"cap2")).desktop).toBe(false);
    expect(await local(other)).not.toContain(contact);
    expect((await update(true,true,"cap2")).desktop).toBe(true);
    expect(await local(other)).toContain(contact);
    expect(await local(thread)).not.toContain(contact);
    await app.wecomRobots.invalidate(userId,"cap2");
    expect(await local(other)).not.toContain(uri);
    expect(await local(thread)).toContain(uri);
    await update(true,true);
    simulation.denied=undefined;
    expect((await update(true)).tools).toContain("wecom_schedule_create");
    expect(await local(other)).toContain(contact);
    await update(false);
    expect(await local(other)).not.toContain(uri);
    expect(simulation.writes).toBe(0);
    simulation.revoked=true;
    expect((await update(true,true)).state).toBe("mismatch");
    expect(await local(other)).not.toContain(uri);
    await update(false);
  } finally {
    await app.close();
    unbindThread(userId,b.id);
  }
},30000);

function officeFixture(bot="robot"){
  const fixture = {
    writes:0,revoked:false,uncertain:false,denied:undefined as string|undefined,
    cli:{
      version:"1.2.1",
      async verify() {
        if(fixture.revoked) throw new OfficeError("mismatch");
        return {bot,owner:"office-opaque"};
      },
      async methods(){return new Set(Object.values(officeMethod));},
      async call(method,body){
        if(method==="calendar.schedules.free.list" && (body.userids as string[])[0]!=="member2")
          expect(body.userids).toEqual(["office-opaque"]);
        if(fixture.denied===method)throw new OfficeError("denied");
        const privateFields={extra_identity_context:"OFFICE-PRIVATE-MARKER",access_token:"OFFICE-PRIVATE-MARKER"};
        if(method==="calendar.schedules.create"){
          fixture.writes++;
          if (fixture.uncertain) throw new OfficeError("unknown");
          return {...privateFields,schedule_id:"schedule-12"};
        }
        if(method==="calendar.schedules.get")return {...privateFields,schedule_list:[{subject:"测试-12",schedule_id:"schedule-12"}]};
        if(method==="contact.users.search")return {...privateFields,users:[{name:"张三",userid:"member1",departments:["甲"]},{name:"张三",userid:"member2",departments:["乙"]}]};
        if(method==="calendar.schedules.free.list")return {...privateFields,slots:[{begin_time:body.begin_time,end_time:body.end_time,available_count:1}]};
        return {...privateFields,schedule_list:[]};
      },
    } satisfies OfficeCli,
  };
  return fixture;
}

it("MPC-12 hosts exact WeCom remote approval, denial, revocation, duplicate and lost receipts",async()=>{
  const fixture = officeFixture();
  const second = officeFixture("other-company");
  second.denied = "contact.users.search";
  const {app,send} = await openHost(config, async id=>id==="cap"?fixture.cli:second.cli);
  const thread = newThread(), b = bind(thread);
  const actor = {id:userId, username:"channel-user", role:"user" as const};
  const token = createLocalLoginAccessToken(actor);
  const url = "/integrations/pi-channel/wecom/cap/office";
  const enable=async(enabled=true)=> (await app.inject({url,method:"PUT",headers:{authorization:"Bearer "+token},
    payload:{enabled}})).json().data;
  const args = {subject:"测试-12",begin_time:"2028-07-05 09:00:00",end_time:"2028-07-05 09:15:00"};
  const schedule = "wecom_schedule_create";
  const runTool=async(tool:string,params:Record<string,unknown>)=>{
    const id=officePrefix+tool;
    const start=calls.length;
    toolPlan.push({name:"tool_search",args:{query:tool}},{name:externalMcpModelName(id),args:params});
    const result=await send("调用对应的企微办公操作");
    const run=agentRunRepository.get(result!.runId!)!;
    await vi.waitFor(async()=>expect((await readDurableChatRun(run,userId)).pendingApproval?.toolId).toBe(id),{timeout:5000});
    expect(calls[start]).toContain("skill://wecomcli-calendar/SKILL.md");
    expect(calls[start]).toContain("skill://wecomcli-contact/SKILL.md");
    const offered=(raw:string)=>JSON.parse(raw).tools.map((t:{function:{name:string}})=>t.function.name);
    expect(offered(calls[start])).not.toContain(externalMcpModelName(id));
    expect(offered(calls[start+1])).toContain(externalMcpModelName(id));
    const pending=(await readDurableChatRun(run,userId)).pendingApproval!;
    return {run,pending,async decide(allow:boolean){
      await decideDurableChat(run,userId,pending.id,allow);
      await settled(thread);
      expect(calls.slice(start).join("")).not.toContain("OFFICE-PRIVATE-MARKER");
      return calls.at(-1)!;
    }};
  };
  try{
    expect((await enable()).state).toBe("ready");
    setRemoteApproval(userId,b.id,true);
    const room={...address,kind:"group" as const,chatId:"office-room"};
    await send("群聊",undefined,{mentioned:true,target:{...target,kind:room.kind,chatId:room.chatId}});
    await settled(resolveBinding(userId,room)!.threadId);
    expect(calls.at(-1)).toContain("wecomcli-calendar");
    expect(calls.at(-1)).not.toContain("OFFICE-PRIVATE-MARKER");
    const roomId = resolveBinding(userId,room)!.threadId;
    const mention = {mentioned:true,target:{...target,kind:room.kind,chatId:room.chatId}};
    const free = "wecom_schedule_free";
    toolPlan.push({name:"tool_search",args:{query:free}},
      {name:externalMcpModelName(officePrefix+free),args:{begin_time:args.begin_time,end_time:args.end_time,userids:["self"]}});
    const groupResult = await send("查询企微授权人闲忙",undefined,mention);
    const groupRun = agentRunRepository.get(groupResult!.runId!)!;
    await vi.waitFor(async()=>expect((await readDurableChatRun(groupRun,userId)).pendingApproval?.toolId)
      .toBe(officePrefix+free),{timeout:5000});
    const groupRequest = (await readDurableChatRun(groupRun,userId)).pendingApproval!;
    expect((await send("/进度",undefined,mention))?.interaction?.menu).toBeUndefined();
    await decideDurableChat(groupRun,userId,groupRequest.id,true);
    await settled(roomId);
    expect(calls.at(-1)).toContain("available_count");
    expect(calls.at(-1)).not.toContain("office-opaque");
    const guest=bindThread(userId,{...address,chatId:"guest-12",senderId:"guest-12",threadId:newThread()});
    await send("访客",undefined,{senderId:guest.senderId,target:{...target,chatId:guest.chatId}});
    await settled(guest.threadId);
    expect(calls.at(-1)).toContain("wecomcli-calendar");
    const {eligibleBuiltins} = await import("@/mcp/builtin");
    const otherThread = newThread();
    const otherDm = bindThread(userId,{...address,instanceId:"other-company",threadId:otherThread,asOwner:true});
    try {
      const ids = (binding:typeof b)=>eligibleBuiltins({userId,threadId:binding.threadId,channelAccess:binding})
        .map(d=>d.id).filter(id=>id.startsWith(officePrefix));
      expect(ids(otherDm)).toEqual([]);
      const toggle=async(enabled:boolean)=>app.inject({url:url.replace("/cap/","/cap2/"),method:"PUT",
        headers:{authorization:"Bearer "+token},payload:{enabled}});
      expect((await toggle(true)).json().data.state).toBe("ready");
      expect(ids(otherDm)).toContain(officePrefix+"wecom_schedule_free");
      expect(ids(otherDm)).not.toContain(officePrefix+"wecom_contact_search");
      expect(ids(b)).toContain(officePrefix+"wecom_contact_search");
      expect(ids(guest)).toContain(officePrefix+"wecom_contact_search");
      expect(ids({...b,threadId:otherThread})).toEqual([]);
      await toggle(false);
      expect(ids(otherDm)).toEqual([]);
      expect(ids(b)).toContain(officePrefix+"wecom_contact_search");
    } finally { unbindThread(userId,otherDm.id); }
    const search = await runTool("wecom_contact_search",{keyword:"张三"});
    const hits=await search.decide(true);
    expect(hits).toContain("member1");
    expect(hits).toContain("member2");
    expect(await (await runTool("wecom_schedule_free",{begin_time:args.begin_time,end_time:args.end_time,userids:["member2"]})).decide(true)).toContain("available_count");
    const deny=await runTool(schedule,args);
    await deny.decide(false);
    expect(fixture.writes).toBe(0);
    const accepted=await runTool(schedule,args);
    const status=await send("/进度");
    expect(JSON.stringify(status?.interaction)).toContain("测试-12");
    const menu=status!.interaction!.menu!;
    const action={menuId:menu.id,key:menu.buttons.find(item=>item.label.includes("批准"))!.key};
    const [first,duplicate]=await Promise.all([send("",undefined,{action}),send("",undefined,{action})]);
    expect(first?.interaction?.text).toContain("已批准");
    expect(duplicate).toBeUndefined();
    await settled(thread);
    expect(calls.at(-1)).toContain("schedule-12");
    expect(fixture.writes).toBe(1);
    expect(await (await runTool("wecom_schedule_get",{schedule_id:"schedule-12"})).decide(true)).toContain("测试-12");
    expect(await (await runTool(schedule,args)).decide(true)).toContain("already_created");
    expect(fixture.writes).toBe(1);
    fixture.uncertain=true;
    const lost={...args,subject:"回执丢失"};
    expect(await (await runTool(schedule,lost)).decide(true)).toContain("unknown");
    expect(await (await runTool(schedule,lost)).decide(true)).toContain("wecom_schedule_list");
    expect(fixture.writes).toBe(2);
    fixture.uncertain=false;
    const disabled=await runTool(schedule,{...args,subject:"桌面停用"});
    const oldMenu=(await send("/进度"))!.interaction!.menu!;
    await enable(false);
    const oldAction={menuId:oldMenu.id,key:oldMenu.buttons.find(item=>item.label.includes("批准"))!.key};
    expect((await send("",undefined,{action:oldAction}))?.interaction?.text).toContain("失效");
    await disabled.decide(false);
    expect(fixture.writes).toBe(2);
    expect((await enable()).state).toBe("ready");
    const revoked=await runTool(schedule,{...args,subject:"撤权"});
    fixture.revoked=true;
    await revoked.decide(true);
    expect(fixture.writes).toBe(2);
    expect(getToolImplementation(officePrefix+schedule)).toBeUndefined();
    await enable(false);
  } finally {
    toolPlan.length=0;
    await cleanup11(thread);
    await app.close();
    unbindThread(userId,b.id);
  }
},35000);

it("MPC-12 keeps a second robot independent during revocation, restart and reconfiguration", async()=>{
  const {createOffice}=await import("../wecom-office/service");
  const {eligibleBuiltins}=await import("@/mcp/builtin");
  const {verifyLocalBrowserProfileToken}=await import("@/db/auth.db");
  const token=createLocalLoginAccessToken({id:userId,username:"channel-user",role:"user"});
  const profile=verifyLocalBrowserProfileToken(token)!;
  const first=officeFixture("restart-a"), second=officeFixture("restart-b");
  const a=bindThread(userId,{...address,instanceId:"restart-a",threadId:newThread(),asOwner:true});
  const b=bindThread(userId,{...address,instanceId:"restart-b",threadId:newThread(),asOwner:true});
  const tools=(route:typeof a)=>eligibleBuiltins({userId,threadId:route.threadId,channelAccess:route})
    .filter(tool=>tool.id.startsWith(officePrefix)).map(tool=>tool.id);
  const settings=(id:string,enabled=true)=>office.update(userId,profile,id,enabled);
  const open=async (id:string)=>id==="a"?first.cli:second.cli;
  let office=createOffice(open);
  try {
    await Promise.all([settings("a"),settings("b")]);
    expect(tools(a)).toHaveLength(5);
    expect(tools(b)).toHaveLength(5);
    office.close();
    first.revoked=true;
    office=createOffice(open);
    await office.start();
    expect(tools(a)).toHaveLength(0);
    expect(office.view(userId,profile,"a").state).toBe("mismatch");
    expect(tools(b)).toHaveLength(5);
    first.revoked=false;
    first.cli.verify=async()=>({bot:"changed",owner:"other"});
    office.close();
    office=createOffice(open);
    await office.start();
    expect(office.view(userId,profile,"a").state).toBe("mismatch");
    expect(tools(a)).toHaveLength(0);
    expect(tools(b)).toHaveLength(5);
    await settings("b",false);
    expect(tools(b)).toHaveLength(0);
  } finally {
    await settings("a",false);
    await settings("b",false);
    office.close();
    unbindThread(userId,a.id);
    unbindThread(userId,b.id);
  }
});

// Explicit opt-in. The development database is only read. The test database,
// CLI profile, mock model, channel transport and all approvals are isolated.
if (process.env.MIRA_WECOM_OFFICE_SMOKE === "read") it("MPC-12 live read through the desktop approval boundary",async()=>{
  const Database = (await import("better-sqlite3")).default;
  const {decryptSecret} = await import("@/utils/crypto");
  const {localOfficeCli} = await import("../wecom-office/cli");
  const db = new Database("data/uichat-rag-test.db",{readonly:true,fileMustExist:true});
  const rows = db.prepare("SELECT c.config_json_encrypted AS encrypted FROM integration_capabilities c "+
    "JOIN integration_instances i ON i.id=c.instance_id WHERE i.enabled=1 AND c.enabled=1 "+
    "AND c.provider='wecom' AND c.type='wecom.smart_robot' AND c.name=?")
    .all(process.env.MIRA_WECOM_TEST_BOT??"") as {encrypted:string}[];
  db.close();
  if (rows.length!==1) throw Error("Select exactly one enabled development robot by name");
  const credentials = JSON.parse(decryptSecret(rows[0].encrypted) || "{}");
  if (!credentials.botId || !credentials.secret) throw Error("Missing robot credentials");
  vi.stubEnv("TMPDIR",root);
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const instance = integrationInstancesRepository.create({provider:"wecom",name:"Office smoke"});
  const robot = integrationCapabilitiesRepository.create({provider:"wecom",instanceId:instance.id,
    type:"wecom.smart_robot",config:credentials});
  const {app,send} = await openHost({...config,instanceId:credentials.botId,credentialRef:robot.id},localOfficeCli);
  const token = createLocalLoginAccessToken({id:userId,username:"channel-user",role:"user"});
  const thread = newThread();
  const b = bindThread(userId,{...address,instanceId:credentials.botId,threadId:thread,asOwner:true});
  const update = async (enabled:boolean) => (await app.inject({
    method:"PUT",url:"/integrations/pi-channel/wecom/"+robot.id+"/office",
    headers:{authorization:"Bearer "+token},payload:{enabled},
  })).json().data;
  try {
    const view = await update(true);
    console.info("MPC-12 read",view.state,view.version,view.tools);
    expect(view.state).toBe("ready");
    expect(view.tools).toContain("wecom_schedule_free");
    const stamp=(n:number)=>new Date(Date.now()+(480+n)*60000).toISOString().slice(0,19).replace("T"," ");
    const start=calls.length;
    const key="wecom_schedule_free";
    toolPlan.push({name:"tool_search",args:{query:key}},
      {name:externalMcpModelName(officePrefix+key),args:{userids:["self"],begin_time:stamp(20),end_time:stamp(80)}});
    const result=await send("仅查询企微办公授权人一小时内的闲忙");
    const run=agentRunRepository.get(result!.runId!)!;
    await vi.waitFor(async()=>expect((await readDurableChatRun(run,userId)).pendingApproval?.toolId).toBe(officePrefix+key),{timeout:10000});
    const pending=(await readDurableChatRun(run,userId)).pendingApproval!;
    await decideDurableChat(run,userId,pending.id,true);
    await vi.waitFor(()=>expect(hasActiveDurableChat(thread,userId)).toBe(false),{timeout:30000});
    const trace = calls.slice(start).join("");
    expect(trace.includes("wecomcli-contact")).toBe(view.tools.includes("wecom_contact_search"));
    expect(trace.includes("wecomcli-calendar")).toBe(true);
    expect(trace.includes("slots")).toBe(true);
    expect([credentials.secret,"extra_identity_context","security_notice"].some(s=>trace.includes(s))).toBe(false);
    console.info("MPC-12 real CLI approval and read verified, model steps",calls.length-start);
  } finally {
    toolPlan.length=0;
    await cleanup11(thread);
    await update(false);
    await app.close();
    unbindThread(userId,b.id);
    integrationInstancesRepository.delete(instance.id);
  }
},90000);

it("MPC-15 discovers both Feishu Skills and applies host denial, approval and pre-execution revocation", async () => {
  const { OFFICE_SCOPES } = await import("../feishu-office/cli");
  const { officePrefix: prefix } = await import("../feishu-office/operations");
  const appId = "cli_abcd1234abcd1234";
  wecomSettingsRepository.initialize();
  integrationInstancesRepository.initialize();
  integrationCapabilitiesRepository.initialize();
  const instance = integrationInstancesRepository.create({ provider: "lark", name: "Office 15", enabled: true });
  const bot = integrationCapabilitiesRepository.create({
    instanceId: instance.id, provider: "lark", type: "lark.bot", enabled: true,
    config: { appId, appSecret: "fixture-secret-15" },
  });
  let docContent = "old";
  const business = vi.fn(async (method: string, body?: Record<string, unknown>) => {
    if (method === "docs.update") { docContent += "\n" + String(body?.content ?? ""); return {}; }
    return method === "docs.fetch" ?
      { document: { document_id: "docABC", revision_id: 3, content: docContent } } : {};
  });
  const { app, send } = await openHost({ ...config, channel: "feishu", instanceId: appId, credentialRef: bot.id }, undefined, {
    open: async () => ({
      version: "1.0.101", call: business,
      verify: async () => ({ appId, openId: "ou_fixture", domain: "feishu", scopes: new Set(OFFICE_SCOPES) }),
    }),
    login: async () => ({ verificationUrl: "https://accounts.feishu.cn/device", expiresIn: 60, complete: async () => {} }),
  });
  const token = createLocalLoginAccessToken({ id: userId, username: "channel-user", role: "user" });
  const post = (path: string, payload = {}) => app.inject({
    url: "/integrations/pi-channel/feishu/" + bot.id + "/office/" + path,
    headers: { authorization: "Bearer " + token }, method: "POST", payload,
  });
  const threadId = newThread();
  const binding = bindThread(userId, { ...address, instanceId: appId, channel: "feishu", threadId, asOwner: true });
  const tool = "feishu_doc_update";
  const id = prefix + tool;
  const start = calls.length;
  try {
    const flowId = (await post("login")).json().data.flowId;
    await vi.waitFor(async () => expect((await post("login/poll", { flowId })).json().data.status).toBe("ready"));
    for (const content of ["denied", "approved", "revoked"]) {
      const args = { doc: "docABC", revisionId: 2, command: "append", content };
      toolPlan.push({ name: "tool_search", args: { query: tool } }, { name: externalMcpModelName(id), args });
      const result = await send("更新指定飞书文档");
      const run = agentRunRepository.get(result!.runId!)!;
      await vi.waitFor(async () => expect((await readDurableChatRun(run,userId)).pendingApproval?.toolId).toBe(id), { timeout: 5000 });
      const approval = (await readDurableChatRun(run,userId)).pendingApproval!;
      if (content === "revoked") expect((await post("revoke")).statusCode).toBe(200);
      await decideDurableChat(run, userId, approval.id, content !== "denied");
      await settled(threadId);
      expect(business.mock.calls.map(c => c[0])).toEqual(content === "denied" ? [] : ["docs.fetch", "docs.update", "docs.fetch"]);
    }
    expect(calls[start]).toContain("skill://lark-doc/SKILL.md");
    expect(calls[start]).toContain("skill://lark-base/SKILL.md");
    expect(calls.slice(start).join("")).not.toContain("fixture-secret-15");
  } finally {
    toolPlan.length = 0;
    await app.close();
    unbindThread(userId, binding.id);
    integrationInstancesRepository.delete(instance.id);
  }
}, 30000);

it("MPC-17 uses bot identity in a Feishu group and honors denial and disconnection before execution", async () => {
  const { registerBotOffice } = await import("../feishu-office/bot-service");
  const { botPrefix } = await import("../feishu-office/bot-identity");
  const { addShortcuts, shortcutSpec } = await import("../feishu-office/bot-catalog");
  const appId = "cli_1234abcd1234abcd";
  const { app, send } = await openHost({ ...config, channel: "feishu", instanceId: appId });
  const lifetime = new AbortController();
  const method = "docs.+create";
  const catalog = new Map();
  addShortcuts(catalog, "docs", "  +create  Create a document");
  const entry = shortcutSpec(catalog.get(method), "Risk: write\n      --as string   identity type: user | bot\n      --title string    title");
  const business = vi.fn(async () => ({ document_id: "newDoc17" }));
  const office = registerBotOffice((user, id) => user === userId && appId === id
    ? { id, signal: lifetime.signal } : undefined, async () => ({
    catalog, describe: async () => entry, prepare: async () => {}, call: business,
  }));
  const room = { ...address, channel: "feishu" as const, instanceId: appId, kind: "group" as const, chatId: "team17" };
  const threadId = newThread();
  const binding = bindThread(userId, { ...room, threadId });
  const start = calls.length;
  const tool = "feishu_bot_write";
  const id = botPrefix + tool;
  try {
    for (const title of ["denied", "approved", "disconnected"]) {
      toolPlan.push({ name: "tool_search", args: { query: tool } },
        { name: externalMcpModelName(id), args: { method, options: { title } } });
      const result = await send("创建飞书文档 " + title, undefined, { target: { ...target, kind: "group", chatId: room.chatId }, mentioned: true });
      const run = agentRunRepository.get(result!.runId!)!;
      await vi.waitFor(async () => expect((await readDurableChatRun(run, userId)).pendingApproval?.toolId).toBe(id), { timeout: 6000 });
      const approval = (await readDurableChatRun(run, userId)).pendingApproval!;
      if (title === "disconnected") lifetime.abort();
      await decideDurableChat(run, userId, approval.id, title !== "denied");
      await settled(threadId);
      expect(business).toHaveBeenCalledTimes(title === "denied" ? 0 : 1);
    }
    expect(business).toHaveBeenCalledWith({ args: ["docs", "+create", "--title=approved", "--as=bot"], stdin: undefined }, true, expect.any(AbortSignal));
    expect(calls[start]).toContain("skill://lark-bot/SKILL.md");
    expect(calls[start]).not.toContain("skill://lark-doc/SKILL.md");
    expect(calls.slice(start).join("")).toContain("newDoc17");
  } finally {
    toolPlan.length = 0;
    office.close();
    await app.close();
    unbindThread(userId, binding.id);
  }
}, 30000);
