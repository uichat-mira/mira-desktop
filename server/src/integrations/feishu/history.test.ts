import { getEventListeners } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AgentGoal } from "@/agent/types.js";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { initializeAuthDatabase } from "@/db/auth.db.js";
import { initializeModelConfigDatabase } from "@/db/model-config.db.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db.js";
import { initializeRoleDatabase } from "@/db/role.db.js";
import { initializeThreadDatabase } from "@/db/thread.db.js";
import { agentRunRepository } from "@/db/repositories/agent-run.repository.js";
import { userRepository } from "@/db/repositories/index.js";
import { wecomSettingsRepository } from "@/db/repositories/wecom-settings.repository.js";
import { threadRepository } from "@/db/repositories/thread.repository.js";
import { threadService } from "@/services/thread.service.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { getToolImplementation } from "@/harness/registry.js";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime.js";
import { prepareDurableContext } from "@/agent/durable-runtime/capability-projection.js";
import { getDefinitionBlockReason } from "@/harness/exposure-core/filters.js";
import { validateInvocationArgs } from "@/tools/core/schema.js";
import type { ToolInvocationContext } from "@/tools/core/definitions.js";
import {
  bindThread, channelAccessCurrent, ensureConversationRoot, initializeChannelTables,
  liveBinding, unbindThread, type Binding, type ChannelAccess,
} from "../pi-channel/bindings.js";
import {
  HISTORY_RESULT_CHAR_LIMIT, MAX_HISTORY_PAGES, connectFeishuHistory, feishuHistoryAvailable,
  installFeishuHistoryTools,
} from "./history.js";

const root = createTimestampedTestArtifactPath("feishu", "history-unit");
const APP_ID = "cli_aaaaaaaaaaaaaaaa";
const APP_2 = "cli_bbbbbbbbbbbbbbbb";
const CHAT = "oc_unit_group_main";
const CHAT_2 = "oc_unit_group_other";
const TOPIC = "omt_unit_topic_a";
const ALICE = "ou_aliceunit01";
const NOW = Date.now();
const BASE = NOW - 60 * 60 * 1000; // 1 hour ago

let userId: number;

type PortRecord = { remove: () => void; controller: AbortController };
const activePorts: PortRecord[] = [];

function makePort(appId: string, handler: (opts: Record<string, unknown>) => Promise<unknown>, ready = true) {
  const controller = new AbortController();
  const request = vi.fn(handler);
  const remove = connectFeishuHistory(userId, appId, {
    client: { request } as never,
    signal: controller.signal,
    isReady: () => ready && !controller.signal.aborted,
  });
  activePorts.push({ remove, controller });
  return { request, controller, remove };
}

afterEach(() => {
  while (activePorts.length) {
    const item = activePorts.pop()!;
    item.remove();
    item.controller.abort();
  }
});

beforeAll(() => {
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("DATABASE_URL", "file:" + path.join(root, "history.sqlite"));
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", path.join(root, "ws"));
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", crypto.randomUUID());
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  wecomSettingsRepository.initialize();
  initializeChannelTables();
  initializeHarnessRuntime();
  installFeishuHistoryTools();

  const owner = userRepository.create({ username: "hist-unit-owner", passwordHash: "hash", role: "user", isActive: true });
  userId = owner.id;
});

afterAll(async () => {
  resetHarnessRuntime();
  resetDatabaseClients();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

const goal: AgentGoal = { id: "g1", text: "summarize group history", successCriteria: [], constraints: [], riskLevel: "low" };

function setupRun(opts: {
  appId?: string; chatId?: string; topicId?: string; audience?: "group" | "owner" | "guest";
  threadId?: string; bind?: boolean; runStatus?: string; withChannelAccess?: boolean;
  durableCandidate?: boolean; workspaceRootOverride?: string;
} = {}) {
  const appId = opts.appId ?? APP_ID;
  const chatId = opts.chatId ?? CHAT;
  const threadId = opts.threadId ?? threadService.createThread({ userId, title: "hist " + chatId + " " + Math.random() }).id;
  const kind = opts.audience === "owner" ? "direct" : "group";
  const addressChatId = kind === "direct" ? ALICE : chatId;
  let binding: Binding | undefined;
  if (opts.bind !== false) {
    binding = bindThread(userId, {
      channel: "feishu", instanceId: appId, kind, chatId: addressChatId,
      ...(kind === "group" && opts.topicId ? { topicId: opts.topicId } : {}),
      senderId: kind === "direct" ? ALICE : ALICE, threadId, asOwner: opts.audience === "owner",
    });
  }
  const access: ChannelAccess | undefined = (opts.withChannelAccess ?? true) && binding
    ? { id: binding.id, audience: binding.audience } : undefined;
  const wsRoot = opts.workspaceRootOverride ?? ensureConversationRoot(userId, threadId, access) ?? undefined;
  const created = agentRunRepository.create({
    threadId, userId, goal,
    runtimeInput: {
      messages: [], workspaceRoot: wsRoot, durableCandidate: opts.durableCandidate ?? true,
      ...(access ? { channelAccess: access } : {}),
    },
  });
  const run = agentRunRepository.update(created.id, { status: (opts.runStatus ?? "running") as "running" });
  return { run, binding, access, threadId, appId, chatId: addressChatId, workspaceRoot: wsRoot };
}

function toolContext(run: { id: string; userId: number; threadId: string }, args: Record<string, unknown>, signal?: AbortSignal): ToolInvocationContext {
  return {
    invocationId: crypto.randomUUID(), args, userId: run.userId, threadId: run.threadId, turnId: run.id,
    signal: signal ?? new AbortController().signal,
    pushEvent() {}, addArtifact: a => ({ ...a, id: "a1" } as never),
    trace: { startSpan: () => ({ spanId: "s1", end() {} }) },
  } as ToolInvocationContext;
}

async function callTool(ctx: ToolInvocationContext) {
  const tool = getToolImplementation("channel_history");
  expect(tool).toBeDefined();
  const res = await tool!.execute(ctx);
  const text = res.content?.map(c => ("text" in c ? c.text : "")).join("") ?? "";
  return { res, text, body: JSON.parse(text) as Record<string, any> };
}

function rawMsg(id: string, ms: number, text: string, extra: Record<string, unknown> = {}) {
  const chatId = typeof extra.chat_id === "string" ? extra.chat_id : CHAT;
  const { chat_id: _chatId, ...rest } = extra;
  return {
    message_id: id, chat_id: chatId, msg_type: "text", create_time: String(ms),
    update_time: String(ms), deleted: false, updated: false,
    sender: { id: ALICE, sender_type: "user", id_type: "open_id" },
    body: { content: JSON.stringify({ text }) },
    ...rest,
  };
}

function listPage(items: unknown[], hasMore = false, pageToken?: string) {
  return { code: 0, msg: "success", data: { items, has_more: hasMore, ...(pageToken ? { page_token: pageToken } : {}) } };
}

describe("Feishu channel_history unit contract (MPC-14)", () => {
  it("detaches the abort listener on manual disconnect without affecting a newer port", () => {
    const first = makePort(APP_ID, async () => listPage([]));
    const next = makePort(APP_ID, async () => listPage([]));
    expect(getEventListeners(first.controller.signal, "abort")).toHaveLength(1);
    first.remove();
    first.remove();
    expect(getEventListeners(first.controller.signal, "abort")).toHaveLength(0);
    expect(getEventListeners(next.controller.signal, "abort")).toHaveLength(1);
    next.controller.abort();
    expect(getEventListeners(next.controller.signal, "abort")).toHaveLength(0);
  });

  it("registers a read-only internal network tool and allows only native pi_channel exposure", () => {
    installFeishuHistoryTools();
    const def = getToolImplementation("channel_history")!.definition;
    expect(def).toMatchObject({
      id: "channel_history", domain: "pi_channel", source: "internal",
      behavior: { readOnly: true, openWorld: true },
      capabilities: { sideEffect: "network", networkAccess: true, requiresApproval: false },
    });
    expect(getDefinitionBlockReason(def, { nativeAgent: true, sharedWorkspace: true })).toBeUndefined();
    expect(getDefinitionBlockReason(def, { nativeAgent: false })).toBeTruthy();
  });

  it("discloses channel_history through prepareDurableContext only for a live bound Feishu group", async () => {
    const group = setupRun({});
    expect(feishuHistoryAvailable(userId, group.threadId, group.access)).toBe(false); // no port yet
    makePort(APP_ID, async () => listPage([]));
    expect(feishuHistoryAvailable(userId, group.threadId, group.access)).toBe(true);

    const baseState = { userId, runId: group.run.id, goal, messages: [] };
    const groupCtx = await prepareDurableContext({ ...baseState, threadId: group.threadId, channelAccess: group.access });
    expect(groupCtx.toolExposure?.eligibleTools).toContain("channel_history");
    expect(groupCtx.toolExposure?.exposedTools).not.toContain("channel_history");

    const noAccess = await prepareDurableContext({ ...baseState, threadId: group.threadId, channelAccess: undefined });
    expect(noAccess.toolExposure?.eligibleTools).not.toContain("channel_history");

    const ownerDm = setupRun({ audience: "owner", chatId: ALICE, appId: APP_2 });
    makePort(APP_2, async () => listPage([]));
    const ownerCtx = await prepareDurableContext({ ...baseState, threadId: ownerDm.threadId, channelAccess: ownerDm.access });
    expect(ownerCtx.toolExposure?.eligibleTools).not.toContain("channel_history");

    const desktopThread = threadService.createThread({ userId, title: "desktop thread" }).id;
    const desktopCtx = await prepareDurableContext({ ...baseState, threadId: desktopThread, channelAccess: undefined });
    expect(desktopCtx.toolExposure?.eligibleTools).not.toContain("channel_history");

    // Topic binding also gets history availability when its port is live.
    const topic = setupRun({ topicId: TOPIC });
    expect(feishuHistoryAvailable(userId, topic.threadId, topic.access)).toBe(true);

    // Unbinding immediately revokes disclosure.
    unbindThread(userId, group.binding!.id);
    expect(feishuHistoryAvailable(userId, group.threadId, group.access)).toBe(false);
  });

  it("rejects forged container/page params at schema level and ignores them at execution level", async () => {
    const s = setupRun({});
    const schema = getToolImplementation("channel_history")!.definition.inputSchema;
    for (const forged of [
      { chatId: CHAT_2 }, { topicId: TOPIC }, { threadId: TOPIC }, { container_id: CHAT_2 },
      { container_id_type: "chat" }, { page_token: "evil" }, { pageToken: "evil" }, { limit: "5" },
    ]) {
      expect(() => validateInvocationArgs(forged, schema)).toThrow();
    }
    validateInvocationArgs({ startTime: "2026-01-01T00:00:00Z", endTime: "2026-01-02T00:00:00Z", limit: 10 }, schema);

    const port = makePort(APP_ID, async opts => {
      const params = (opts as { params: Record<string, unknown> }).params;
      expect(params.container_id_type).toBe("chat");
      expect(params.container_id).toBe(CHAT);
      expect("page_token" in params).toBe(false);
      return listPage([
        rawMsg("om_bound_1", BASE + 5000, "bound message"),
        rawMsg("om_foreign", BASE + 6000, "FOREIGN CHAT SECRET", { chat_id: CHAT_2 }),
      ]);
    });
    const { res, text, body } = await callTool(toolContext(s.run, {
      chatId: CHAT_2, topicId: "omt_evil", page_token: "forged-token", limit: 10,
      startTime: String(BASE), endTime: String(BASE + 3600_000),
    }));
    expect(res.isError).toBe(false);
    expect(body.status).toBe("partial");
    expect(body.scope).toMatchObject({ chatId: CHAT, containerType: "chat", containerId: CHAT, bindingId: s.binding!.id });
    expect(body.messages.map((m: { messageId: string }) => m.messageId)).toEqual(["om_bound_1"]);
    expect(text).not.toContain("FOREIGN CHAT SECRET");
    expect(body.partial.outOfScopeCount).toBe(1);
    expect(body.partial.reasons).toContain("out_of_scope_items");
    expect(port.request).toHaveBeenCalledTimes(1);
  });

  it("validates time range and limit bounds in code before any network call", async () => {
    const s = setupRun({});
    const port = makePort(APP_ID, async () => listPage([]));
    for (const args of [
      { startTime: "not-a-time" }, { endTime: "not-a-time" },
      { startTime: String(BASE + 10_000), endTime: String(BASE + 5_000) },
      { startTime: String(BASE), endTime: String(BASE) },
      { limit: 0 }, { limit: 51 }, { limit: 2.5 }, { limit: -3 }, { limit: "20" },
      { startTime: 123 as unknown as string },
    ]) {
      const { res, body } = await callTool(toolContext(s.run, args));
      expect(res.isError).toBe(true);
      expect(body).toMatchObject({ status: "error", error: "invalid_parameters", retryable: false });
      expect(body).not.toHaveProperty("messages");
    }
    expect(port.request).not.toHaveBeenCalled();
  });

  it("defaults to a 24h window for chat and omits server time params for thread containers with client-side filtering", async () => {
    const chatRun = setupRun({});
    const chatPort = makePort(APP_ID, async opts => {
      const params = (opts as { params: Record<string, unknown> }).params;
      expect(params.container_id_type).toBe("chat");
      const start = Number(params.start_time), end = Number(params.end_time);
      expect(end - start).toBeGreaterThanOrEqual(24 * 3600 - 1);
      expect(end - start).toBeLessThanOrEqual(24 * 3600 + 1);
      expect(typeof params.start_time).toBe("string");
      return listPage([]);
    });
    const emptyRes = await callTool(toolContext(chatRun.run, {}));
    expect(emptyRes.res.isError).toBe(false);
    expect(emptyRes.body).toMatchObject({ status: "empty", count: 0, messages: [] });
    expect(emptyRes.body).not.toHaveProperty("partial");
    expect(emptyRes.body.note).toBeTruthy();
    expect(chatPort.request).toHaveBeenCalledTimes(1);

    const topicRun = setupRun({ topicId: TOPIC });
    const inThread = rawMsg("om_thread_in", BASE + 10_000, "inside window", { thread_id: TOPIC, root_id: "om_troot", parent_id: "om_troot" });
    const outOlder = rawMsg("om_thread_old", BASE - 60_000, "older than start", { thread_id: TOPIC, root_id: "om_troot", parent_id: "om_troot" });
    let page = 0;
    makePort(APP_ID, async opts => {
      const params = (opts as { params: Record<string, unknown> }).params;
      expect(params.container_id_type).toBe("thread");
      expect(params.container_id).toBe(TOPIC);
      expect("start_time" in params).toBe(false);
      expect("end_time" in params).toBe(false);
      expect(params.sort_type).toBe("ByCreateTimeDesc");
      page += 1;
      if (page === 1) return listPage([
        rawMsg("om_thread_root", BASE + 20_000, "topic root body", { thread_id: TOPIC }),
        inThread,
        rawMsg("om_other_thread_leak", BASE + 15_000, "OTHER TOPIC SECRET", { thread_id: "omt_other_topic" }),
      ], true, "tp2");
      // Older than startTime -> stops paging without treating as truncation.
      return listPage([outOlder], true, "tp3");
    });
    const tRes = await callTool(toolContext(topicRun.run, {
      startTime: new Date(BASE).toISOString(), endTime: new Date(BASE + 3600_000).toISOString(),
    }));
    expect(tRes.res.isError).toBe(false);
    expect(page).toBe(2);
    expect(tRes.body.status).toBe("partial");
    expect(tRes.body.partial.truncated).toBe(false); // reaching startTime is full window coverage, not truncation
    expect(tRes.body.messages.map((m: { messageId: string; kind: string }) => [m.messageId, m.kind])).toEqual([
      ["om_thread_in", "topic_reply"], ["om_thread_root", "topic_root"],
    ]);
    expect(tRes.text).not.toContain("OTHER TOPIC SECRET");
    expect(tRes.body.partial.outOfScopeCount).toBe(1);
    expect(tRes.body.scope).toMatchObject({ containerType: "thread", containerId: TOPIC, topicId: TOPIC });
  });

  it("parses provenance, relation kinds, mentions and same-name authors without fabricating missing bodies", async () => {
    const s = setupRun({});
    makePort(APP_ID, async () => listPage([
      // Desc order intentionally interleaved; result must be ascending.
      rawMsg("om_normal", BASE + 9000, "@_user_1 同意方案，@_user_2 请知悉", {
        mentions: [
          { key: "@_user_1", id: "ou_same_person_b", id_type: "open_id", name: "小王" },
          { key: "@_user_2", id: "ou_botopen123", id_type: "open_id", name: "Mira" },
        ],
      }),
      rawMsg("om_quote", BASE + 7000, "引用补充", { root_id: "om_q_root", parent_id: "om_q_parent" }),
      rawMsg("om_same_name", BASE + 8000, "我是另一个小王", {
        sender: { id: "ou_same_person_b", sender_type: "user", id_type: "open_id" },
      }),
      rawMsg("om_bot_said", BASE + 6000, "机器人先前回复", {
        sender: { id: APP_ID, sender_type: "app", id_type: "app_id" },
      }),
      rawMsg("om_recalled", BASE + 5000, "This message was recalled", { deleted: true }),
      rawMsg("om_image", BASE + 4000, "", { msg_type: "image", body: { content: JSON.stringify({ image_key: "img_k" }) } }),
      rawMsg("om_file", BASE + 3000, "", { msg_type: "file", body: { content: JSON.stringify({ file_key: "fk_secret", file_name: "预算.xlsx" }) } }),
      rawMsg("om_bad_json", BASE + 2000, "", { body: { content: "{broken" } }),
      rawMsg("om_edited", BASE + 1000, "已修改内容", { updated: true }),
    ]));
    const { res, text, body } = await callTool(toolContext(s.run, { startTime: String(BASE - 1000), endTime: String(BASE + 3600_000) }));
    expect(res.isError).toBe(false);
    expect(body.status).toBe("partial");
    const byId = new Map(body.messages.map((m: { messageId: string }) => [m.messageId, m as Record<string, any>]));
    const times = body.messages.map((m: { createTime: string }) => Number(m.createTime));
    expect(times).toEqual([...times].sort((a: number, b: number) => a - b));

    const normal = byId.get("om_normal")!;
    expect(normal).toMatchObject({
      chatId: CHAT, kind: "normal", msgType: "text",
      author: { id: ALICE, type: "user", idType: "open_id" },
      text: "@小王 同意方案，@Mira 请知悉",
      time: new Date(BASE + 9000).toISOString(),
    });
    expect(normal.mentions).toEqual([
      { id: "ou_same_person_b", name: "小王" }, { id: "ou_botopen123", name: "Mira" },
    ]);
    expect(byId.get("om_same_name")!.author.id).toBe("ou_same_person_b");
    expect(normal.author.id).not.toBe(byId.get("om_same_name")!.author.id);
    expect(byId.get("om_quote")).toMatchObject({ kind: "quote", rootId: "om_q_root", parentId: "om_q_parent", text: "引用补充" });
    expect(byId.get("om_bot_said")!.author).toEqual({ id: APP_ID, type: "app", idType: "app_id" });

    const recalled = byId.get("om_recalled")!;
    expect(recalled.deleted).toBe(true);
    expect(recalled).not.toHaveProperty("text");
    expect(text).not.toContain("This message was recalled");

    expect(byId.get("om_image")).not.toHaveProperty("text");
    expect(byId.get("om_file")).toMatchObject({ fileName: "预算.xlsx" });
    expect(byId.get("om_file")).not.toHaveProperty("text");
    expect(text).not.toContain("fk_secret");
    expect(byId.get("om_bad_json")).not.toHaveProperty("text");
    expect(byId.get("om_edited").updated).toBe(true);

    expect(body.partial).toMatchObject({
      truncated: false, recalledCount: 1, nonTextCount: 2, textClippedCount: 0, invisibleCount: 1,
    });
    expect(body.partial.nonTextTypes).toEqual(["file", "image"]);
    expect(body.partial.reasons).toEqual(expect.arrayContaining([
      "recalled_messages", "non_text_messages", "unreadable_body",
    ]));
  });

  it("clips oversized text and enforces total character budget by omitting oldest messages", async () => {
    const s = setupRun({});
    const big = "长".repeat(1300);
    const many = Array.from({ length: 40 }, (_, i) => rawMsg("om_big_" + String(i).padStart(2, "0"), BASE + i * 1000, big + i));
    makePort(APP_ID, async () => listPage(many.reverse()));
    const { text, body } = await callTool(toolContext(s.run, { limit: 50 }));
    expect(text.length).toBeLessThanOrEqual(HISTORY_RESULT_CHAR_LIMIT);
    expect(body.status).toBe("partial");
    expect(body.partial.truncated).toBe(true);
    expect(body.partial.reasons).toContain("char_budget");
    expect(body.partial.budgetOmittedCount).toBeGreaterThan(0);
    expect(body.partial.textClippedCount).toBeGreaterThan(0);
    expect(body.messages.every((m: { text?: string; textClipped?: boolean }) => (m.text?.length ?? 0) <= 1200 && m.textClipped === true)).toBe(true);
    const ids = body.messages.map((m: { messageId: string }) => m.messageId);
    expect(ids.at(-1)).toBe("om_big_39");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("dedupes overlapping pages, never refetches repeated tokens and bounds pages and limit", async () => {
    const s = setupRun({});
    // Overlap between page 1 and page 2: m4 appears twice, counted once.
    const port = makePort(APP_ID, async opts => {
      const p = (opts as { params: Record<string, unknown> }).params;
      if (!p.page_token) return listPage([rawMsg("om_m3", BASE + 3000, "三"), rawMsg("om_m4", BASE + 4000, "四")], true, "tok_1");
      expect(p.page_token).toBe("tok_1");
      expect(p.page_token).not.toBeUndefined();
      return listPage([rawMsg("om_m4", BASE + 4000, "四"), rawMsg("om_m5", BASE + 5000, "五")], false);
    });
    const ok = await callTool(toolContext(s.run, { limit: 10 }));
    expect(ok.body.status).toBe("ok");
    expect(ok.body.pagination).toEqual({ pagesFetched: 2, pageSize: 50, hasMore: false, duplicatesSkipped: 1 });
    expect(ok.body.messages.map((m: { messageId: string }) => m.messageId)).toEqual(["om_m3", "om_m4", "om_m5"]);
    expect(port.request).toHaveBeenCalledTimes(2);
    expect(port.remove).toBeTypeOf("function");

    // Page 2 repeats page 1's token while has_more stays true and limit is high -> stop, never refetch token.
    activePorts.pop()!.remove();
    const tokens: Array<string | undefined> = [];
    makePort(APP_ID, async opts => {
      const p = (opts as { params: Record<string, unknown> }).params;
      tokens.push(p.page_token as string | undefined);
      if (p.page_token === undefined) return listPage([rawMsg("om_a", BASE + 1000, "a"), rawMsg("om_b", BASE + 2000, "b")], true, "repeat_tok");
      return listPage([rawMsg("om_c", BASE + 3000, "c"), rawMsg("om_a", BASE + 1000, "a")], true, "repeat_tok");
    });
    const rep = await callTool(toolContext(s.run, { limit: 50 }));
    expect(rep.body.status).toBe("partial");
    expect(rep.body.partial.truncated).toBe(true);
    expect(rep.body.partial.reasons).toContain("repeated_page_token");
    expect(tokens).toEqual([undefined, "repeat_tok"]); // never sends repeat_tok twice
    expect(rep.body.messages.map((m: { messageId: string }) => m.messageId)).toEqual(["om_a", "om_b", "om_c"]);
    expect(rep.body.partial.duplicatesSkipped).toBe(1);

    // Missing page_token with has_more=true.
    makePort(APP_2, async () => listPage([rawMsg("om_one", BASE + 1000, "one")], true, undefined));
    const s2 = setupRun({ appId: APP_2 });
    const missing = await callTool(toolContext(s2.run, { limit: 50 }));
    expect(missing.body.partial.reasons).toContain("missing_page_token");
    expect(missing.body.partial.truncated).toBe(true);

    // MAX_HISTORY_PAGES bound: many pages with 1 item each and distinct tokens.
    let calls = 0;
    makePort("cli_cccccccccccccccc", async opts => {
      const idx = calls++;
      const tok = (opts as { params: Record<string, unknown> }).params.page_token;
      return listPage([rawMsg("om_pg_" + idx, BASE + idx * 1000, "page " + idx)], true, "next_" + (tok ? String(tok).length : 1) + "_" + idx);
    });
    const s3 = setupRun({ appId: "cli_cccccccccccccccc" });
    const capped = await callTool(toolContext(s3.run, { limit: 50 }));
    expect(calls).toBe(MAX_HISTORY_PAGES);
    expect(capped.body.partial.reasons).toContain("max_pages");
    expect(capped.body.partial.pagesFetched).toBe(MAX_HISTORY_PAGES);
    expect(capped.body.partial.truncated).toBe(true);

    // limit keeps newest N in ascending order and reports omittedByLimit.
    const limitPort = makePort("cli_dddddddddddddddd", async () => listPage(
      Array.from({ length: 50 }, (_, i) => rawMsg("om_lim_" + i, BASE + i * 1000, "m" + i)).reverse(),
    ));
    const s4 = setupRun({ appId: "cli_dddddddddddddddd" });
    const limited = await callTool(toolContext(s4.run, { limit: 5 }));
    expect(limitPort.request).toHaveBeenCalledTimes(1);
    expect(limited.body.messages.map((m: { messageId: string }) => m.messageId)).toEqual([
      "om_lim_45", "om_lim_46", "om_lim_47", "om_lim_48", "om_lim_49",
    ]);
    expect(limited.body.partial.omittedByLimit).toBe(45);
    expect(limited.body.partial.reasons).toContain("limit");
    expect(limited.body.partial.truncated).toBe(true);
  });

  it("classifies permission, scope, membership, rate limit, unauthorized and interruption errors without messages or secret leaks", async () => {
    const cases: Array<{ name: string; reply?: unknown; throw?: unknown; error: string; reason?: string; retryable: boolean; extraDetail?: string }> = [
      {
        name: "missing scope returned", reply: { code: 99991672, msg: "permission denied" },
        error: "forbidden", reason: "missing_scope", retryable: false, extraDetail: "im:message.group_msg",
      },
      {
        name: "missing scope thrown http 403", throw: { response: { status: 403, data: { code: 99991679, msg: "TOP_SECRET_SHOULD_NOT_LEAK" } } },
        error: "forbidden", reason: "missing_scope", retryable: false, extraDetail: "im:message.group_msg",
      },
      { name: "permission denied 230027", reply: { code: 230027, msg: "lack perm" }, error: "forbidden", reason: "permission_denied", retryable: false },
      { name: "thread invisible 230073", reply: { code: 230073 }, error: "forbidden", reason: "thread_invisible", retryable: false },
      { name: "secret group 231203", reply: { code: 231203 }, error: "forbidden", reason: "chat_restricted", retryable: false },
      { name: "http 403 generic", throw: { response: { status: 403, data: {} } }, error: "forbidden", reason: "permission_denied", retryable: false },
      { name: "bot outside group 230002", reply: { code: 230002 }, error: "not_in_chat", reason: "bot_not_in_group", retryable: false },
      { name: "rate limit 230020", reply: { code: 230020 }, error: "rate_limited", retryable: true },
      { name: "rate limit 99991400", reply: { code: 99991400 }, error: "rate_limited", retryable: true },
      { name: "http 429", throw: { response: { status: 429, data: {} } }, error: "rate_limited", retryable: true },
      { name: "unauthorized 99991661", reply: { code: 99991661 }, error: "unauthorized", retryable: false },
      { name: "unauthorized http 401", throw: { response: { status: 401, data: { code: 10014 } } }, error: "unauthorized", retryable: false },
      { name: "invalid param 230001", reply: { code: 230001 }, error: "invalid_parameters", reason: "feishu_invalid_request", retryable: false },
      { name: "network reset", throw: Object.assign(new Error("connect ECONNRESET https://open.feishu.cn/...?token=TOP_SECRET_TOKEN"), { code: "ECONNRESET" }), error: "interrupted", reason: "network", retryable: true },
      { name: "http 502", throw: { response: { status: 502, data: {} } }, error: "interrupted", reason: "network", retryable: true },
      { name: "abort error", throw: Object.assign(new Error("canceled"), { name: "CanceledError", code: "ERR_CANCELED" }), error: "interrupted", reason: "aborted", retryable: true },
    ];

    for (const tc of cases) {
      const s = setupRun({});
      makePort(APP_ID, async () => {
        if (tc.throw !== undefined) throw tc.throw;
        return tc.reply;
      });
      const { res, text, body } = await callTool(toolContext(s.run, {}));
      expect(res.isError, tc.name).toBe(true);
      expect(body.status, tc.name).toBe("error");
      expect(body.error, tc.name).toBe(tc.error);
      expect(body.retryable, tc.name).toBe(tc.retryable);
      if (tc.reason) expect(body.reason, tc.name).toBe(tc.reason);
      if (tc.extraDetail) expect(body.detail, tc.name).toContain(tc.extraDetail);
      expect(body, tc.name).not.toHaveProperty("messages");
      expect(text, tc.name).not.toContain("TOP_SECRET");
      expect(text, tc.name).not.toContain("open.feishu.cn");
    }

    // Malformed success envelopes fail closed.
    for (const bad of [{ code: 0, data: null }, { code: 0, data: { items: "nope" } }, { data: { items: [] } }, null]) {
      const s = setupRun({});
      makePort(APP_ID, async () => bad);
      const { res, body } = await callTool(toolContext(s.run, {}));
      expect(res.isError).toBe(true);
      expect(body).toMatchObject({ status: "error", error: "feishu_error", reason: "malformed_response" });
      expect(body).not.toHaveProperty("messages");
    }
  });

  it("discards page-1 buffer when a later page loses permission, bot membership or connection", async () => {
    const s = setupRun({});
    let call = 0;
    makePort(APP_ID, async () => {
      call += 1;
      if (call === 1) {
        return listPage(Array.from({ length: 20 }, (_, i) => rawMsg("om_buf_" + i, BASE + i * 1000, "PAGE_ONE_BUFFERED_SECRET_" + i)), true, "p2");
      }
      return { code: 99991672, msg: "scope revoked mid-pagination" };
    });
    const { res, text, body } = await callTool(toolContext(s.run, { limit: 50 }));
    expect(call).toBe(2);
    expect(res.isError).toBe(true);
    expect(body).toMatchObject({ status: "error", error: "forbidden", reason: "missing_scope" });
    expect(body).not.toHaveProperty("messages");
    expect(text).not.toContain("PAGE_ONE_BUFFERED_SECRET");

    // Bot removed from the group mid-read (退群 / 被移出群, 230002 on page 2): page-1 buffer also discarded.
    const kicked = setupRun({ chatId: "oc_unit_bot_kicked_p2" });
    let kickCalls = 0;
    makePort(APP_ID, async () => {
      kickCalls += 1;
      if (kickCalls === 1) {
        return listPage(Array.from({ length: 20 }, (_, i) => rawMsg("om_kick_" + i, BASE + i * 1000, "PAGE_ONE_KICK_SECRET_" + i, { chat_id: "oc_unit_bot_kicked_p2" })), true, "kick_p2");
      }
      return { code: 230002, msg: "bot has been removed from the group RAW_MSG" };
    });
    const kickedRes = await callTool(toolContext(kicked.run, { limit: 50 }));
    expect(kickCalls).toBe(2);
    expect(kickedRes.res.isError).toBe(true);
    expect(kickedRes.body).toMatchObject({ status: "error", error: "not_in_chat", reason: "bot_not_in_group", retryable: false });
    expect(kickedRes.body).not.toHaveProperty("messages");
    expect(kickedRes.text).not.toContain("PAGE_ONE_KICK_SECRET");
    expect(kickedRes.text).not.toContain("RAW_MSG");
  });

  it("enforces live run, verified channelAccess and live Feishu group port on entry", async () => {
    // No run / non-running run / non-durableCandidate.
    makePort(APP_ID, async () => listPage([rawMsg("om_live", BASE + 1000, "live")]));
    const running = setupRun({});
    const notRunning = setupRun({ runStatus: "completed" });
    const notDurable = setupRun({ durableCandidate: false });
    const noAccess = setupRun({ withChannelAccess: false });
    const ownerDm = setupRun({ audience: "owner", appId: APP_2 });

    for (const bad of [
      toolContext(running.run, { limit: 5 }, new AbortController().signal),
      toolContext(notRunning.run, {}),
      toolContext(notDurable.run, {}),
      toolContext(noAccess.run, {}),
      toolContext(ownerDm.run, {}),
      { ...toolContext(running.run, {}), turnId: undefined },
      { ...toolContext(running.run, {}), userId: running.run.userId + 999 },
      { ...toolContext(running.run, {}), threadId: "thread_other" },
    ]) {
      const { res, body } = await callTool(bad as ToolInvocationContext);
      expect(res.isError).toBe(true);
      expect(body.error).toBe("unavailable");
      expect(body).not.toHaveProperty("messages");
    }

    // Port not ready or disconnected port signal -> unavailable.
    const ctrl = new AbortController();
    connectFeishuHistory(userId, APP_2, {
      client: { request: vi.fn(async () => listPage([rawMsg("om_x", BASE, "x", { chat_id: CHAT_2 })])) } as never,
      signal: ctrl.signal,
      isReady: () => false,
    });
    const offlineRun = setupRun({ appId: APP_2, chatId: CHAT_2 });
    const offline = await callTool(toolContext(offlineRun.run, {}));
    expect(offline.body.error).toBe("unavailable");

    // Workspace root mismatch at entry is rejected.
    const badRoot = setupRun({ workspaceRootOverride: root });
    const rootRes = await callTool(toolContext(badRoot.run, {}));
    expect(rootRes.res.isError).toBe(true);
  });

  it("revokes mid-flight results on rebind, unbind, access revocation, run completion, workspace root tamper, abort or port replacement", async () => {
    // Rebind (换绑) to a new thread after page 1 -> binding id changes, nothing from page 1 returned, page 2 never fetched.
    const s = setupRun({});
    const otherThread = threadService.createThread({ userId, title: "rebound destination" }).id;
    let pages = 0;
    makePort(APP_ID, async () => {
      pages += 1;
      if (pages === 1) {
        bindThread(userId, {
          channel: "feishu", instanceId: APP_ID, kind: "group", chatId: CHAT, senderId: ALICE, threadId: otherThread,
        });
        return listPage(Array.from({ length: 20 }, (_, i) => rawMsg("om_old_" + i, BASE + i * 1000, "OLD_BINDING_SECRET_" + i)), true, "next_after_rebind");
      }
      throw new Error("should never fetch page 2 after rebind");
    });
    const rebindRes = await callTool(toolContext(s.run, { limit: 50 }));
    expect(rebindRes.res.isError).toBe(true);
    expect(rebindRes.body).toMatchObject({ status: "error", error: "revoked" });
    expect(rebindRes.body).not.toHaveProperty("messages");
    expect(rebindRes.text).not.toContain("OLD_BINDING_SECRET");
    expect(pages).toBe(1);
    expect(channelAccessCurrent(userId, s.threadId, s.access!)).toBe(false);

    // Unbind (退群/解绑) after page 1 -> revoked.
    const s2 = setupRun({});
    let s2Pages = 0;
    makePort(APP_ID, async () => {
      s2Pages += 1;
      unbindThread(userId, s2.binding!.id);
      return listPage([rawMsg("om_pre_unbind", BASE + 1000, "PRE_UNBIND_SECRET")], true, "p_after_unbind");
    });
    const unbindRes = await callTool(toolContext(s2.run, { limit: 50 }));
    expect(unbindRes.body).toMatchObject({ error: "revoked" });
    expect(unbindRes.text).not.toContain("PRE_UNBIND_SECRET");
    expect(s2Pages).toBe(1);

    // Run status flips to cancelled mid-fetch -> revoked.
    const s3 = setupRun({});
    makePort(APP_ID, async () => {
      agentRunRepository.update(s3.run.id, { status: "cancelled" });
      return listPage([rawMsg("om_pre_cancel", BASE + 1000, "CANCEL_SECRET")]);
    });
    const cancelRes = await callTool(toolContext(s3.run, {}));
    expect(cancelRes.body.error).toBe("revoked");
    expect(cancelRes.text).not.toContain("CANCEL_SECRET");

    // Run cancelled via AbortSignal during page 1 fetch -> interrupted/aborted.
    const s4 = setupRun({});
    const runAbort = new AbortController();
    makePort(APP_ID, async () => {
      runAbort.abort();
      return listPage([rawMsg("om_abort_1", BASE + 1000, "ABORT_BUFFER")]);
    });
    const abortRes = await callTool(toolContext(s4.run, {}, runAbort.signal));
    expect(abortRes.body).toMatchObject({ error: "interrupted", reason: "aborted" });
    expect(abortRes.text).not.toContain("ABORT_BUFFER");

    // Port replaced (adapter reconnect) mid-fetch without old signal aborting -> revoked.
    const s5 = setupRun({});
    makePort(APP_ID, async () => {
      makePort(APP_ID, async () => listPage([])); // replaces ports entry
      return listPage([rawMsg("om_stale_port", BASE + 1000, "STALE_PORT_SECRET")]);
    });
    const portRes = await callTool(toolContext(s5.run, {}));
    expect(portRes.body.error).toBe("revoked");
    expect(portRes.text).not.toContain("STALE_PORT_SECRET");

    // Thread/channel authorization revoked (撤权 -> archived) after page 1: buffered page discarded, page 2 never fetched.
    const s6 = setupRun({ chatId: "oc_unit_archive_mid" });
    let s6Pages = 0;
    makePort(APP_ID, async () => {
      s6Pages += 1;
      getSqlite().prepare("UPDATE threads SET status='archived' WHERE id=?").run(s6.threadId);
      return listPage([rawMsg("om_pre_archive", BASE + 1000, "ARCHIVE_BUFFER_SECRET", { chat_id: "oc_unit_archive_mid" })], true, "p_archive");
    });
    const archiveRes = await callTool(toolContext(s6.run, { limit: 50 }));
    expect(archiveRes.res.isError).toBe(true);
    expect(archiveRes.body).toMatchObject({ error: "revoked", retryable: false });
    expect(archiveRes.body).not.toHaveProperty("messages");
    expect(archiveRes.text).not.toContain("ARCHIVE_BUFFER_SECRET");
    expect(s6Pages).toBe(1);
  });

  it("keeps binding resolution intact against archived threads", () => {
    const s = setupRun({});
    expect(liveBinding(userId, s.binding!.id)?.id).toBe(s.binding!.id);
    getSqlite().prepare("UPDATE threads SET status='archived' WHERE id=?").run(s.threadId);
    expect(channelAccessCurrent(userId, s.threadId, s.access!)).toBe(false);
    expect(liveBinding(userId, s.binding!.id)).toBeUndefined();
    expect(feishuHistoryAvailable(userId, s.threadId, s.access)).toBe(false);
    expect(threadRepository.findById(s.threadId, userId)?.status).toBe("archived");
  });
});
