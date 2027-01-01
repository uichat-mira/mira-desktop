import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agentRunStore } from "@/agent/run-store";
import {
  activeTrajectorySource,
  cancelDurableChat,
  decideDurableChat,
  durableChatStorageRoot,
  readDurableChatRun,
  recoverDurableChat,
} from "@/agent/durable-runtime/chat-transport";
import { marker, registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { openTrajectoryReader } from "@/agent/durable-runtime/trajectory-reader";
import { getSqlite, resetDatabaseClients } from "@/db";
import { createLocalLoginAccessToken, verifyScheduleLogin } from "@/db/auth.db";
import { userRepository } from "@/db/repositories";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { ScheduleRepository } from "@/db/repositories/schedule.repository";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { initializeChannelTables } from "@/integrations/pi-channel/bindings";
import { threadService } from "@/services/thread.service";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { readTool } from "@/tools/native/read.tool";
import { readWorkspaceFileView } from "@/services/workspace-files.service";
import { submitHostChat } from "@/routes/proxy-provider/host-chat";
import { definitionSchema, validateSource, type Definition } from "./definition";
import { registerScheduleExecution } from "./execution";
import { monitorCursor } from "./monitor";
import { listScheduleHistory, readScheduleExecution } from "./outcome";
import { ScheduleHost, type LocalSession } from "./host";

const friday = "2026-12-25T18:00:00+08:00";
const at = Date.parse(friday);
const week = 7 * 24 * 3600_000;
let requestRead = false;
let continueRead = false;
let continueCursor = false;
let modelReply: "reject" | Promise<void> | undefined;
const calls: string[] = [];
const errors: unknown[] = [];
// Count every completion, including any unexpected title or retry request.
const model = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  calls.push(body);
  if (modelReply === "reject") {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "fixture rejected" } }));
    return;
  }
  if (!requestRead && modelReply) await modelReply;
  const packet = (delta: object, finish_reason: string | null) =>
    "data: " +
    JSON.stringify({
      id: "schedule-fixture",
      object: "chat.completion.chunk",
      created: 1,
      model: "gpt-4o",
      choices: [{ index: 0, delta, finish_reason }],
    }) +
    "\n\n";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  if (requestRead || continueRead || continueCursor) {
    const offset = requestRead ? 0 : 400;
    const previous = !requestRead && continueCursor
      ? JSON.parse(body).messages.findLast((message: { role: string }) => message.role === "tool")?.content : undefined;
    let cursor: string | undefined;
    if (previous) {
      try { cursor = JSON.parse(previous).nextCursor; } catch { /* An invalid page must fail the test. */ }
    }
    if (!requestRead) continueRead = continueCursor = false;
    requestRead = false;
    const tool = {
      index: 0,
      id: "call-read-" + offset,
      type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "note.txt", ...(cursor ? { cursor } : { offset }) }) },
    };
    res.end(
      packet({ role: "assistant", tool_calls: [tool] }, null) + packet({}, "tool_calls") + "data: [DONE]\n\n",
    );
    return;
  }
  res.end(
    packet({ role: "assistant", content: "Draft " + calls.length }, null) +
      packet({}, "stop") +
      "data: [DONE]\n\n",
  );
});
let endpoint: string, session: LocalSession, userId: number, now: number, host: ScheduleHost;
beforeAll(async () => {
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  endpoint = "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1";
});
afterAll(async () => {
  model.closeAllConnections();
  await new Promise<void>((resolve) => model.close(() => resolve()));
});

let root: string;
registerDurableFixture((dir) => {
  root = dir;
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
});

async function startHost() {
  host = new ScheduleHost({ db: getSqlite, now: () => now, onError: (error) => errors.push(error) });
  registerScheduleExecution(host);
  await host.setSession(session, true);
  await host.start();
}

const createUser = (username: string) =>
  userRepository.create({ username, passwordHash: "x", role: "user", isActive: true });

beforeEach(async () => {
  calls.length = errors.length = 0;
  requestRead = continueRead = continueCursor = false;
  now = at - 3600_000;
  initializeScheduleDatabase();
  initializeChannelTables();
  initializeHarnessRuntime();
  const user = createUser("local");
  userId = user.id;
  session = verifyScheduleLogin(createLocalLoginAccessToken(user))!;
  await startHost();
});
afterEach(() => {
  host.stop();
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

const repository = () => new ScheduleRepository(getSqlite());
function weeklyDefinition(workspace?: Definition["workspace"]) {
  return definitionSchema.parse({
    workspace,
    title: "稳定性周报",
    instructions: "Prepare a private draft",
    purpose: "report",
    rule: { kind: "calendar", frequency: "WEEKLY", weekdays: ["FR"], zone: "Asia/Shanghai", start: friday },
  });
}
const weekly = () => repository().create(userId, randomUUID(), weeklyDefinition(), now);
async function createAuthorizedPlan(definition: Definition) {
  const identity = await validateSource(userId, definition);
  return repository().create(userId, randomUUID(), definition, now, identity);
}
type Binding = { id: string; planId: string; scheduledAt: number; threadId: string; runId: string };
function receipts() {
  return getSqlite()
    .prepare(
      `SELECT id,plan_id AS planId,scheduled_at AS scheduledAt,
    thread_id AS threadId,run_id AS runId FROM schedule_occurrences
    WHERE owner=? AND decision='admitted' ORDER BY scheduled_at`,
    )
    .all(userId) as Binding[];
}
const execution = (b: Binding, owner = userId) => readScheduleExecution(owner, b.planId, b.id);
async function released(binding: Binding) {
  const run = { id: binding.runId, threadId: binding.threadId, userId };
  await vi.waitFor(() => expect(activeTrajectorySource(run)).toBeUndefined(), { timeout: 10000 });
  return agentRunRepository.get(binding.runId)!;
}
async function submission(runId: string) {
  const reader = await openTrajectoryReader(durableChatStorageRoot(), { userId, runId });
  try {
    return await reader.harness.commit(
      (tx) => tx.submissionByRequest(ROOT_CONVERSATION_ID, runId),
      reader.context,
    );
  } finally {
    await reader.close();
  }
}
async function restart() {
  host.stop();
  agentRunStore.clear();
  resetDatabaseClients();
  await startHost();
}

it("delivers an offline reminder without a model, title request or tool invocation", async () => {
  fixtureMainModel(userId, endpoint, "gpt-4o");
  const title = vi.spyOn(await import("@/services/thread-title.service"), "generateFirstTurnTitle");
  const tool = vi.spyOn(await import("@/harness/invocations"), "executeHarnessInvocation");
  try {
    const notify = vi.fn();
    host.setDelivery(notify);
    await host.setOnline(false);
    repository().create(userId, randomUUID(), { ...weeklyDefinition(), purpose: "reminder" }, now);
    now = at;
    await Promise.all([host.wake("resume"), host.wake("timer")]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ event: "reminder" }));
    expect(calls).toHaveLength(0);
    expect(title).not.toHaveBeenCalled();
    expect(tool).not.toHaveBeenCalled();
    expect(receipts()).toHaveLength(0);
  } finally {
    title.mockRestore();
    tool.mockRestore();
  }
});

it("coalesces Friday's late report and isolates the next period without naming calls", async () => {
  fixtureMainModel(userId, endpoint, "gpt-4o");
  const untouched = threadService.createThread({ userId, title: "Manual" });
  const plan = weekly();
  now = at + 19 * 3600_000;
  await Promise.all([host.wake("resume"), host.wake("timer")]);
  expect(errors).toEqual([]);
  expect(receipts()).toMatchObject([{ planId: plan.id, scheduledAt: at }]);
  const [first] = receipts();
  expect((await released(first)).status).toBe("completed");
  expect((await submission(first.runId))?.id).toBeDefined();
  const detail = await execution(first);
  expect(detail).toMatchObject({
    id: first.id,
    threadId: first.threadId,
    runId: first.runId,
    assistantMessageId: threadService.getMessages(first.threadId, userId)[1].id,
    scheduledAt: at,
    startedAt: expect.any(Number),
    cutoffAt: at,
    nextAt: at + week,
    source: { purpose: "report" },
    status: "completed",
    threadAvailable: true,
    messageAvailable: true,
    artifactStatus: "available",
    reportedUsageTokens: null,
    cost: null,
  });
  expect(JSON.stringify(detail)).not.toMatch(/Draft 1|private draft|sessionId|runtimeInput/);
  await expect(execution(first, userId + 1)).rejects.toThrow(/not found/);
  expect(calls).toHaveLength(1);
  for (const text of [
    "原定截止",
    new Date(at).toISOString(),
    "实际取数",
    new Date(now).toISOString(),
    "无法回溯",
  ]) {
    expect(calls[0]).toContain(text);
  }
  now = at + week;
  await host.wake("timer");
  expect(errors).toEqual([]);
  expect(receipts()).toMatchObject([first, { planId: plan.id, scheduledAt: now }]);
  const second = receipts()[1];
  expect(second.threadId).not.toBe(first.threadId);
  expect(second.runId).not.toBe(first.runId);
  expect((await released(second)).status).toBe("completed");
  expect((await submission(second.runId))?.id).toBeDefined();
  expect(calls).toHaveLength(2);
  expect(calls[1]).not.toContain("Draft 1");
  expect(calls[1]).toContain("统计区间");
  expect(calls[1]).toContain(new Date(at).toISOString());
  expect(calls[1]).toContain(new Date(at + week).toISOString());
  expect(threadService.getMessages(untouched.id, userId)).toEqual([]);
  for (const { threadId, runId } of [first, second]) {
    const history = threadService.getMessages(threadId, userId);
    expect(history.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(history[1].metadata?.agent).toMatchObject({ runId });
    expect(threadService.getThreadSummaryById(threadId, userId)?.title).toContain(plan.definition.title);
  }
  const page = await listScheduleHistory(userId, plan.id, { limit: 10, filter: "all" });
  expect(page.results).toMatchObject([second, first]);
  const original = await execution(second);
  expect(original.assistantMessageId).not.toBe(detail.assistantMessageId);
  const before = repository().get(userId, plan.id);
  const previous = threadService.getMessages(first.threadId, userId);
  const followup = await submitHostChat({
    userId,
    provider: "default",
    isRemoteCaller: false,
    body: {
      id: original.threadId!,
      messageId: randomUUID(),
      appendAtTail: { expectedTailMessageId: original.assistantMessageId! },
      messages: [{ role: "user", parts: [{ type: "text", text: "Explain this report" }] }],
    },
  });
  followup.stream.destroy();
  await followup.settled;
  expect(agentRunRepository.get(followup.run.id)?.status).toBe("completed");
  expect(calls).toHaveLength(3);
  expect(calls[2]).toContain("Draft 2");
  expect(calls[2]).not.toContain("Draft 1");
  expect(threadService.getMessages(second.threadId, userId)).toHaveLength(4);
  expect(threadService.getMessages(first.threadId, userId)).toEqual(previous);
  expect(repository().get(userId, plan.id)).toEqual(before);
  expect(receipts()).toEqual([first, second]);

  getSqlite().prepare("DELETE FROM messages WHERE id=?").run(detail.assistantMessageId);
  expect(await execution(first)).toMatchObject({
    messageAvailable: false, threadAvailable: true, artifactStatus: "missing", reason: expect.stringContaining("消息"),
  });
  getSqlite().prepare("UPDATE threads SET status='deleted' WHERE id=?").run(first.threadId);
  expect(await execution(first)).toMatchObject({ threadAvailable: false, reason: expect.stringContaining("线程") });
  expect(await execution(second)).toEqual(original);
  expect(calls).toHaveLength(3);
}, 20000);

it("leaves no thread, messages or Run after a missing model or late SQLite rollback", async () => {
  const plan = weekly();
  const state = () =>
    ["threads", "messages", "agent_runs", "schedule_occurrences"].map((table) =>
      getSqlite()
        .prepare("SELECT count(*) FROM " + table)
        .pluck()
        .get(),
    );
  const before = state();
  now = at;
  await host.wake("timer");
  expect(errors).toHaveLength(1);
  expect(state()).toEqual(before);
  expect(repository().get(userId, plan.id).nextAt).toBe(at);
  fixtureMainModel(userId, endpoint, "gpt-4o");
  getSqlite().exec(`CREATE TEMP TRIGGER reject_cursor BEFORE UPDATE OF next_at ON schedule_plans
    BEGIN SELECT RAISE(ABORT,'injected cursor failure'); END`);
  await host.wake("resume");
  expect(errors).toHaveLength(2);
  expect(String(errors[1])).toContain("injected cursor failure");
  expect(state()).toEqual(before);
  expect(repository().get(userId, plan.id).nextAt).toBe(at);
  expect(calls).toHaveLength(0);
  getSqlite().exec("DROP TRIGGER reject_cursor");
  await host.wake("resume");
  expect(receipts()).toHaveLength(1);
  expect((await released(receipts()[0])).status).toBe("completed");
  expect(calls).toHaveLength(1);
}, 15000);

it("blocks unresolved native storage and never resubmits after a confirmed absence", async () => {
  fixtureMainModel(userId, endpoint, "gpt-4o");
  weekly();
  // Make the native directory unavailable after SQL admission without replacing the native driver.
  const root = durableChatStorageRoot();
  fs.writeFileSync(root, "unavailable");
  now = at;
  await host.wake("timer");
  expect(receipts()).toHaveLength(1);
  const [binding] = receipts();
  expect((await released(binding)).status).toBe("running");
  await restart();
  const run = agentRunRepository.get(binding.runId)!;
  await expect(recoverDurableChat(run, userId)).rejects.toThrow(/could not be recovered/);
  expect((await released(binding)).status).toBe("running");
  expect(await execution(binding)).toMatchObject({ status: "needs_recovery", runId: binding.runId });
  fs.unlinkSync(root);
  await expect(recoverDurableChat(run, userId)).rejects.toThrow(/never admitted/);
  expect(await released(binding)).toMatchObject({ status: "failed", terminalReason: "durable_not_admitted" });
  expect(await execution(binding)).toMatchObject({ status: "failed", reason: expect.any(String) });
  expect(await submission(binding.runId)).toBeUndefined();
  await host.wake("resume");
  expect(receipts()).toEqual([binding]);
  expect(calls).toHaveLength(0);
}, 15000);

it("recovers the original durable Submission if the application missed native settlement", async () => {
  fixtureMainModel(userId, endpoint, "gpt-4o");
  weekly();
  getSqlite().exec(`CREATE TEMP TRIGGER reject_completion BEFORE UPDATE OF status ON agent_runs
    WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'injected settlement failure'); END`);
  now = at;
  await host.wake("timer");
  expect(receipts()).toHaveLength(1);
  const [binding] = receipts();
  expect((await released(binding)).status).toBe("running");
  expect(await execution(binding)).toMatchObject({ status: "needs_recovery", runId: binding.runId });
  const original = await submission(binding.runId);
  expect(original?.id).toBeDefined();
  expect(calls).toHaveLength(1);
  // A new app connection removes the temporary trigger. Pi retains its original receipt.
  await restart();
  const stream = await recoverDurableChat(agentRunRepository.get(binding.runId)!, userId);
  stream.resume();
  expect((await released(binding)).status).toBe("completed");
  expect((await submission(binding.runId))?.id).toBe(original!.id);
  expect(await execution(binding)).toMatchObject({
    status: "completed",
    runId: binding.runId,
    delivery: { event: "result", status: "unavailable" },
  });
  expect(receipts()).toEqual([binding]);
  expect(calls).toHaveLength(1);
}, 15000);

it.each(["allow", "cancel"])(
  "preserves the original approval across overlap, pause and manual chat (%s)",
  async (action) => {
    fixtureMainModel(userId, endpoint, "gpt-4o");
    const workspace = threadService.createChatWorkspace({ userId, name: "Local", rootPath: root });
    const thread = threadService.createThread({ userId, title: "Manual", workspaceId: workspace.id });
    const { target } = await readWorkspaceFileView({ userId, source: { threadId: thread.id } }, "metadata");
    const definition = weeklyDefinition({ ...target, relativePath: "note.txt" });
    const plan = await createAuthorizedPlan(definition);
    const capabilities = readTool.definition.capabilities;
    const original = capabilities.requiresApproval;
    // Simulate a stricter tool contract without replacing the registered implementation or approval gate.
    capabilities.requiresApproval = true;
    requestRead = true;
    try {
      now = at;
      await host.wake("timer");
      expect(errors).toEqual([]);
      expect(receipts()).toHaveLength(1);
      const [binding] = receipts();
      const run = agentRunRepository.get(binding.runId)!;
      const status = () => readDurableChatRun(run, userId);
      await vi.waitFor(async () => expect((await status()).pendingApproval?.toolId).toBe("read"), {
        timeout: 8000,
      });
      const pending = (await status()).pendingApproval!;
      const location = {
        status: "waiting_approval",
        runId: run.id,
        assistantMessageId: run.assistantMessageId,
        threadId: run.threadId,
        approvalId: pending.id,
        toolCallId: createHash("sha256").update("call-read-0").digest("hex"),
        source: { purpose: "report", relativePath: "note.txt" },
        delivery: { event: "approval", status: "unavailable" },
      };
      const detail = await execution(binding);
      expect(detail).toMatchObject(location);
      expect(JSON.stringify(detail)).not.toMatch(/call-read-0|sessionId|workspaceRoot|inputHash/);
      expect(calls).toHaveLength(1);
      now += week;
      await host.wake("timer");
      expect(
        getSqlite()
          .prepare("SELECT decision FROM schedule_occurrences WHERE plan_id=? AND scheduled_at=?")
          .pluck()
          .get(plan.id, now),
      ).toBe("overlap");
      expect(receipts()).toEqual([binding]);
      const page = await listScheduleHistory(userId, plan.id, { limit: 1, filter: "pending" });
      expect(page).toMatchObject({ results: [location], nextCursor: null });
      repository().change(userId, plan.id, plan.version, "pause", now);
      await host.wake("change");
      expect((await status()).pendingApproval?.id).toBe(pending.id);
      const chat = await submitHostChat({
        userId,
        provider: "default",
        isRemoteCaller: false,
        body: {
          id: thread.id,
          clientRequestId: randomUUID(),
          messages: [{ role: "user", parts: [{ type: "text", text: "Separate manual chat" }] }],
        },
      });
      chat.stream.destroy();
      await chat.settled;
      expect(agentRunRepository.get(chat.run.id)?.status).toBe("completed");
      expect(calls).toHaveLength(2);
      expect((await status()).pendingApproval?.id).toBe(pending.id);
      if (action === "allow") {
        await decideDurableChat(run, userId, pending.id, true);
        expect((await released(binding)).status).toBe("completed");
        expect(calls).toHaveLength(3);
        expect(calls[2]).toContain(marker);
      } else {
        expect((await cancelDurableChat(run, userId)).status).toBe("cancelled");
        expect(await execution(binding)).toMatchObject({ status: "cancelled", runId: run.id });
        expect(calls).toHaveLength(2);
      }
      expect(repository().get(userId, plan.id).state).toBe("paused");
      expect((await listScheduleHistory(userId, plan.id, { limit: 1, filter: "pending" })).results).toEqual([]);
    } finally {
      capabilities.requiresApproval = original;
      requestRead = false;
    }
  },
  20000,
);

describe("one authorized text monitor", () => {
  const notified = vi.fn();
  const digest = (text: string) => createHash("sha256").update(text).digest("hex");
  const initial = "fixture-original";
  const update = "fixture-changed";
  let planId: string, threadId: string, file: string;
  const cursor = () => monitorCursor(userId, planId);
  const decisions = () =>
    getSqlite()
      .prepare("SELECT decision FROM schedule_occurrences WHERE plan_id=? ORDER BY recorded_at,rowid")
      .pluck()
      .all(planId);
  function count(table: "threads" | "schedule_deliveries") {
    return getSqlite().prepare(`SELECT count(*) FROM ${table}`).pluck().get();
  }
  function holdReply() {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { wait, release };
  }
  async function tick(index: number) {
    now = at + index * 60_000;
    await host.wake("timer");
  }
  async function completed(index: number, content = update) {
    const item = receipts()[index];
    expect(item).toBeDefined();
    expect((await released(item)).status).toBe("completed");
    expect((await submission(item.runId))?.id).toBeDefined();
    expect(calls.at(-2)).not.toContain(content);
    expect(calls.at(-1)).toContain(content);
  }

  beforeEach(async () => {
    notified.mockClear();
    host.setDelivery(notified);
    const folder = path.join(root, "source");
    fs.mkdirSync(folder);
    file = path.join(folder, "note.txt");
    fs.writeFileSync(file, initial);
    const workspace = threadService.createChatWorkspace({ userId, name: "Monitor", rootPath: folder });
    threadId = threadService.createThread({ userId, title: "Source", workspaceId: workspace.id }).id;
    const { target } = await readWorkspaceFileView({ userId, source: { threadId } }, "metadata");
    const definition = definitionSchema.parse({
      title: "监测文件",
      purpose: "monitor",
      instructions: "Summarize new text.",
      rule: { kind: "interval", start: friday, zone: "Asia/Shanghai", everyMs: 60_000 },
      workspace: { ...target, relativePath: "note.txt" },
    });
    planId = (await createAuthorizedPlan(definition)).id;
    fixtureMainModel(userId, endpoint, "gpt-4o");
    await host.setOnline(false);
    await tick(0);
    expect(decisions()).toEqual(["baseline"]);
    expect(cursor()).toBe(digest(initial));
    expect(calls).toHaveLength(0);
  });

  it("stays silent offline, coalesces missed checks, and never reports a completed digest again", async () => {
    await tick(1);
    fs.writeFileSync(file, initial);
    await tick(2);
    expect(decisions()).toEqual(["baseline", "unchanged", "unchanged"]);
    expect(count("threads")).toBe(1);
    expect(count("schedule_deliveries")).toBe(0);
    expect(notified).not.toHaveBeenCalled();
    fs.writeFileSync(file, update);
    await tick(3);
    await tick(8);
    const manual = { id: planId, version: repository().get(userId, planId).version, requestId: randomUUID() };
    await expect(host.runNow(userId, manual)).rejects.toThrow();
    expect(calls).toHaveLength(0);
    expect(cursor()).toBe(digest(initial));
    expect(repository().get(userId, planId).nextAt).toBe(at + 3 * 60_000);
    requestRead = true;
    await host.setOnline(true);
    await completed(0);
    expect(receipts()).toMatchObject([{ planId, scheduledAt: now }]);
    expect(cursor()).toBe(digest(update));
    expect(calls).toHaveLength(2);
    expect(count("threads")).toBe(2);
    expect(notified).toHaveBeenCalledTimes(1);
    await restart();
    host.setDelivery(notified);
    await tick(9);
    expect(decisions()).toEqual(["baseline", "unchanged", "unchanged", "admitted", "unchanged"]);
    expect(calls).toHaveLength(2);
    expect(count("schedule_deliveries")).toBe(1);
    expect(notified).toHaveBeenCalledTimes(1);
  }, 15000);

  it("confirms consecutive pages only after the last authorized read", async () => {
    const large = "line\n".repeat(405) + "tail-final";
    fs.writeFileSync(file, large);
    requestRead = true;
    continueRead = true;
    await host.setOnline(true);
    await tick(1);
    const [item] = receipts();
    expect((await released(item)).status).toBe("completed");
    expect(calls).toHaveLength(3);
    expect(calls[1]).not.toContain("tail-final");
    expect(calls[2]).toContain("tail-final");
    expect(cursor()).toBe(digest(large));
    expect(notified).toHaveBeenCalledOnce();
  }, 15000);

  it("keeps the old baseline when a long single line was only partly delivered", async () => {
    fs.writeFileSync(file, "A".repeat(48000) + "-tail");
    requestRead = true;
    await host.setOnline(true);
    await tick(1);
    const [first] = receipts();
    expect((await released(first)).status).toBe("completed");
    expect(calls[1]).not.toContain("-tail");
    expect((await execution(first)).status).toBe("source_unread");
    expect(cursor()).toBe(digest(initial));
  }, 15000);

  it("continues a multibyte line with the cursor that actually reached Pi", async () => {
    const text = "测".repeat(22_000) + "-end-of-long-line";
    fs.writeFileSync(file, text);
    requestRead = continueCursor = true;
    await host.setOnline(true);
    await tick(1);
    const [first] = receipts();
    expect((await released(first)).status).toBe("completed");
    expect(calls).toHaveLength(3);
    expect(calls[1]).not.toContain("-end-of-long-line");
    expect(calls[2]).toContain("-end-of-long-line");
    expect(cursor()).toBe(digest(text));
  }, 15000);

  it("does not set source_read while the provider has not returned", async () => {
    const { wait, release } = holdReply();
    fs.writeFileSync(file, update);
    requestRead = true;
    modelReply = wait;
    await host.setOnline(true);
    await tick(1);
    const [first] = receipts();
    try {
      await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 5000 });
      expect(calls[1]).toContain(update);
      expect(getSqlite().prepare("SELECT source_offset,source_read FROM schedule_occurrences WHERE run_id=?")
        .get(first.runId)).toEqual({ source_offset: 0, source_read: null });
    } finally {
      release();
    }
    expect((await released(first)).status).toBe("completed");
    expect(cursor()).toBe(digest(update));
  }, 15000);

  it("does not confirm a partial native read even when the model answers", async () => {
    fs.writeFileSync(file, "line\n".repeat(405) + "tail-not-yet-read");
    requestRead = true;
    await host.setOnline(true);
    await tick(1);
    const [first] = receipts();
    expect((await released(first)).status).toBe("completed");
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toContain("tail-not-yet-read");
    expect((await execution(first)).status).toBe("source_unread");
    expect(cursor()).toBe(digest(initial));
    expect(notified).toHaveBeenCalledWith(expect.objectContaining({ event: "failure" }));
  }, 15000);

  it.each(["failed", "cancelled", "unread"])(
    "keeps the change eligible after reopening (%s)",
    async (state) => {
      await host.setOnline(true);
      fs.writeFileSync(file, update);
      const { wait, release } = holdReply();
      modelReply = state === "failed" ? "reject" : state === "cancelled" ? wait : undefined;
      try {
        await tick(1);
        await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 5000 });
        const [first] = receipts();
        if (state === "cancelled") await cancelDurableChat(agentRunRepository.get(first.runId)!, userId);
        expect((await released(first)).status).toBe(state === "unread" ? "completed" : state);
        expect((await execution(first)).status).toBe(state === "unread" ? "source_unread" : state);
        expect(notified.mock.calls.map(([notice]) => notice.event)).toEqual(
          state === "cancelled" ? [] : ["failure"],
        );
      } finally {
        modelReply = undefined;
        release();
      }
      expect(cursor()).toBe(digest(initial));
      await restart();
      host.setDelivery(notified);
      requestRead = true;
      await tick(2);
      await completed(1);
      expect(cursor()).toBe(digest(update));
      expect(calls).toHaveLength(3);
      expect(count("threads")).toBe(3);
      expect(notified).toHaveBeenLastCalledWith(expect.objectContaining({ event: "result" }));
    },
    20000,
  );

  it("never confirms a newer version with a late response to the previous snapshot", async () => {
    await host.setOnline(true);
    fs.writeFileSync(file, update);
    const { wait, release } = holdReply();
    modelReply = wait;
    const latest = "fixture-current";
    requestRead = true;
    try {
      await tick(1);
      await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 5000 });
      fs.writeFileSync(file, "intermediate");
      fs.writeFileSync(file, latest);
      await tick(2);
      expect(cursor()).toBe(digest(initial));
      expect(decisions()).toEqual(["baseline", "admitted", "overlap"]);
    } finally {
      modelReply = undefined;
      release();
    }
    await completed(0);
    expect(cursor()).toBe(digest(update));
    requestRead = true;
    await tick(3);
    await completed(1, latest);
    expect(cursor()).toBe(digest(latest));
    expect(calls).toHaveLength(4);
  }, 20000);

  it("distinguishes an incomplete or invalid read from identical input", async () => {
    await host.setOnline(true);
    fs.writeFileSync(file, Buffer.alloc(256 * 1024 + 1, 65));
    await tick(1);
    fs.writeFileSync(file, Buffer.from([0xff]));
    await tick(2);
    expect(decisions()).toEqual(["baseline", "source_failed", "source_failed"]);
    expect(notified).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
    expect(cursor()).toBe(digest(initial));
    fs.writeFileSync(file, update);
    requestRead = true;
    await tick(3);
    await completed(0);
    expect(cursor()).toBe(digest(update));
  }, 15000);

  it.each(["file", "root", "owner", "hardlink"])(
    "rejects lost authorization or resource identity (%s)",
    async (which) => {
      await host.setOnline(true);
      if (which === "owner") {
        const other = createUser("other");
        await host.setSession(verifyScheduleLogin(createLocalLoginAccessToken(other)));
        await tick(1);
        expect(decisions()).toEqual(["baseline"]);
        expect(threadService.deleteThread(threadId, userId)).toBe(true);
        await host.setSession(session);
      } else {
        const target = which === "root" ? path.dirname(file) : file;
        fs.renameSync(target, target + ".original");
        if (which === "root") fs.mkdirSync(target);
        if (which === "hardlink") fs.linkSync(path.join(root, "note.txt"), file);
        else fs.writeFileSync(file, initial);
        await tick(1);
      }
      expect(decisions()).toEqual(["baseline", "source_invalid"]);
      expect(calls).toHaveLength(0);
      expect(receipts()).toEqual([]);
    },
  );
});
