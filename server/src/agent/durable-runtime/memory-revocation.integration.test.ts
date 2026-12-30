import fs from "node:fs";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createModels, type Model } from "pi-ai-durable";
import { fauxProvider, fauxAssistantMessage, fauxText } from "pi-ai-durable/providers/faux";
import { resetDatabaseClients } from "@/db";
import { threadService } from "@/services/thread.service";
import { assertModelSend } from "@/language-models/request-guard";
import { saveGeneralInstructions } from "@/db/repositories/general-instructions";
import { captureRole } from "@/services/role-admission";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { roleService } from "@/services/role.service";
import { compilePersona, type PersonaSnapshot } from "../persona-expression";
import { createThreadContextSummaryPrompt } from "@/services/shared-nodes/thread-context-summary.node";
import { createThreadMemoryContextPrompt } from "@/services/shared-nodes/thread-request-context-memory.resolver";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger";
import { MemoryService } from "@/memory/memory.service";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository";
import { finishAgentRunControl, startAgentRunControlLease } from "../run-control";
import { createAgentGoal } from "../run-goal";
import { agentRunStore } from "../run-store";
import { openPreparedDurableMain } from "./candidate";
import { createDurableHostContext } from "./host-context";
import { memoryModels, projectMemoryContext } from "./memory-models";
import {
  call,
  exposure,
  marker,
  registerDurableFixture,
  turn,
  type Responses,
} from "./durable-test-fixture";

let root: string;
let service: MemoryService;
const userId = 1;
const rule = "澄灯每分钟 23 次";
const correction = "澄灯每分钟 31 次";
const signature = "澄灯每次请求都要签名";
const plan = "澄灯每批排 46 份任务 PLAN_ONLY";
const stale =
  /每分钟 23 次|两分钟最多 46 次|HISTORY_ONLY|REPLY_ONLY|SUMMARY_ONLY|PLAN_ONLY|COMPACTION_ONLY/;
const unrelated = "展会的座位编号为 23";
const question = "当前输入 23 号展位，澄灯的规则是什么？";
const oldSource = {
  type: "conversation",
  userMessageId: "source",
  assistantMessageId: "reply",
} as const;

// Only redirect the app singleton to this fixture's real, per-owner SQLite store.
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() {
    return service;
  },
}));
function reopenStore() {
  const directory = path.join(root, "memory");
  service = new MemoryService(
    new VersionedMemoryRepository(directory),
    {
      async propose() {
        throw new Error("No background model expected");
      },
    },
    new FileMemoryTurnLedger(directory),
  );
}
registerDurableFixture((directory) => {
  root = directory;
  reopenStore();
});

function append(threadId: string, id: string, role: "user" | "assistant", content: string) {
  threadService.createMessage(threadId, userId, {
    id,
    role,
    content,
    parts: [{ type: "text", text: content }],
  });
}

async function setup() {
  const { id: threadId } = threadService.createThread({ userId, title: "Memory regression" });
  append(threadId, "source", "user", rule + "，" + signature + "。仅历史原话标记 HISTORY_ONLY");
  append(threadId, "reply", "assistant", "了解，两分钟最多 46 次。仅回复标记 REPLY_ONLY");
  append(threadId, "planning", "user", "能把它换算成两分钟一批吗？");
  append(threadId, "planned", "assistant", plan);
  append(threadId, "other", "user", unrelated);
  append(threadId, "other-reply", "assistant", "已记录展位。");
  append(threadId, "current", "user", question);
  const admission = service.admitConversation(userId, { ...oldSource, threadId });
  const [quota] = await service.recordConversation(userId, admission, [
    { action: "create", operationId: "limit", kind: "constraint", content: rule },
    { action: "create", operationId: "sign", kind: "constraint", content: signature },
  ]);
  await service.recordConversation(
    userId,
    service.admitConversation(userId, {
      type: "conversation",
      threadId,
      userMessageId: "planning",
      assistantMessageId: "planned",
    }),
    [
      {
        action: "create",
        operationId: "plan",
        kind: "fact",
        content: plan,
        support: [[{ id: quota.id, version: 1 }]],
      },
    ],
  );
  const requestContextMessages = [
    { role: "system" as const, content: "保留全局规则 SYSTEM_KEEP" },
    {
      role: "system" as const,
      content: createThreadContextSummaryPrompt("澄灯按旧限额排程 SUMMARY_ONLY"),
    },
    {
      role: "system" as const,
      content: createThreadMemoryContextPrompt(service.buildContextSync(userId).content),
    },
  ];
  const correct = () =>
    service.change(userId, {
      action: "replace",
      operationId: "correct",
      id: quota.id,
      expectedVersion: 1,
      kind: "constraint",
      content: correction,
    });
  const forget = (expectedVersion = 1) =>
    service.change(userId, {
      action: "forget",
      operationId: "forget",
      id: quota.id,
      expectedVersion,
    });
  return { threadId, requestContextMessages, correct, forget };
}

type Scene = Awaited<ReturnType<typeof setup>>;
const address = "PRIVATE-ADDRESS-781";
const style = "FROZEN-STYLE-781";

function bindPersona(scene: Scene, instructions?: { text: string; revision: number }) {
  const role = roleService.createRole({ userId, status: "active", name: "船长", prompt: { style } });
  rolePreferencesService.update(role.id, userId, 0, {
    address: { mode: "custom", text: address }, selfName: "我", tone: "自然",
  });
  threadService.updateThread(scene.threadId, userId, { roleId: role.id });
  const { binding, snapshot, source } = captureRole(userId, scene.threadId, role.id, true);
  return { roleBinding: binding, persona: { ...compilePersona({ ...source!, instructions }, 1200).snapshot, ...snapshot } };
}
type SessionOptions = {
  memoryLimit?: number;
  window?: number;
  disabled?: boolean;
  child?: boolean;
  role?: ReturnType<typeof bindPersona> | { persona: PersonaSnapshot };
};
function run(scene: Scene, responses: Responses, options: SessionOptions = {}) {
  const { threadId, requestContextMessages } = scene;
  const messages = threadService.getMessages(threadId, userId).map(({ role, content, id }) => ({
    id,
    role: role as "user" | "assistant",
    content,
    parts: [{ type: "text" as const, text: content }],
  }));
  const memoryScope = {
    userId,
    audience: "desktop" as const,
    ...(options.disabled ? { disabled: true } : { access: service.accessState(userId).access }),
  };
  const runtimeInput = { messages, requestContextMessages, workspaceRoot: root, memoryScope, ...options.role,
    ...(options.memoryLimit && { contextPreferences: { account: { memory: { maxTokens: options.memoryLimit } }, thread: {} } }),
  };
  const goal = createAgentGoal(messages.at(-1)!.content);
  const owner = agentRunStore.create({ userId, threadId, goal, runtimeInput });
  agentRunStore.update(owner.id, { status: "running" });
  const lease = startAgentRunControlLease(owner.id);
  const input = {
    ...runtimeInput,
    runId: owner.id,
    runControlLeaseId: lease.leaseId,
    goal,
    userId,
    threadId,
  };
  const provider = fauxProvider({
    models: [
      {
        id: "faux-1",
        ...(options.window ? { contextWindow: options.window, maxTokens: 16384 } : {}),
      },
    ],
  });
  const models = createModels();
  models.setProvider(provider.provider);
  const sent: string[] = [];
  provider.setResponses(
    responses.map((step) => (context, ...args) => {
      const request = JSON.stringify(context.messages);
      sent.push(request);
      // Opt-in evidence contains only synthetic marker hits. Never log
      // messages, prompts, tool arguments, credentials or local paths.
      if (process.env.MIRA_MEMORY_TRACE === "1") {
        const markers = {
          rule,
          correction,
          signature,
          plan,
          unrelated,
          total46: "两分钟最多 46 次",
          total62: "两分钟最多 62 次",
          source: "HISTORY_ONLY",
          reply: "REPLY_ONLY",
          summary: "SUMMARY_ONLY",
          compaction: "COMPACTION_ONLY",
          args: "OLD-ARGUMENT-ONLY",
          result: "OLD-RESULT-ONLY",
          private: "PRIVATE-PREFERENCE-ONLY",
        };
        const hits = Object.entries(markers)
          .filter(([, value]) => request.includes(value))
          .map(([id]) => id);
        console.log("MEMORY_PROBE", JSON.stringify({ step: sent.length, hits }));
      }
      return typeof step === "function" ? step(context, ...args) : step;
    }),
  );
  const binding = {
    models,
    model: { provider: "faux", modelId: "faux-1" },
    childModel: { provider: "faux", modelId: "faux-1" },
    sourceModel: {
      ...provider.getModel(),
      api: "openai-completions",
      input: ["text"],
    } as Model<"openai-completions">,
  };
  const prepare = async () => ({
    toolExposure: exposure(["read", "edit", "list"], ["read", "edit"]),
  });
  const open = (approval: "start" | "resume" = "start") =>
    openPreparedDurableMain(
      input,
      { storageRoot: path.join(root, "durable"), maxTurns: 8, approval, child: options.child },
      binding,
      prepare,
    );
  return { open, sent, owner, finish: () => finishAgentRunControl(owner.id, lease.leaseId) };
}

async function execute(scene: Scene, responses: Responses, options?: SessionOptions) {
  const fixture = run(scene, responses, options);
  const handle = await fixture.open();
  try {
    const result = await handle.wait();
    expect(result.status).toBe("answered");
    return { result, sent: fixture.sent };
  } finally {
    await handle.close();
    fixture.finish();
  }
}

function assertCurrent(request: string) {
  expect(request).toContain(signature);
  expect(request).toContain("SYSTEM_KEEP");
  expect(request).toContain(unrelated);
  expect(request).toContain(question);
  expect(request.match(stale)?.[0]).toBeUndefined();
}

test("a reopened thread refreshes the current rule, then suppresses all versions without editing the transcript", async () => {
  const scene = await setup();
  const original = threadService.getMessages(scene.threadId, userId);
  const corrected = await scene.correct();
  const total = "澄灯两分钟最多 62 次";
  const calculation = threadService.createThread({ userId, title: "New calculation" });
  append(calculation.id, "calc-user", "user", "换算新限额");
  append(calculation.id, "calc-reply", "assistant", "按新限额计算，" + total);
  await service.recordConversation(
    userId,
    service.admitConversation(userId, {
      type: "conversation",
      threadId: calculation.id,
      userMessageId: "calc-user",
      assistantMessageId: "calc-reply",
    }),
    [
      {
        action: "create",
        operationId: "recalculated",
        content: total,
        kind: "fact",
        support: [[{ id: corrected.id, version: corrected.version }]],
      },
    ],
  );
  reopenStore();
  const updated = await execute(scene, [fauxAssistantMessage("Corrected.")]);
  expect(updated.sent).toHaveLength(1);
  assertCurrent(updated.sent[0]);
  expect(updated.sent[0]).toContain(correction);
  expect(updated.sent[0]).toContain(total);
  await scene.forget(2);
  reopenStore();
  const removed = await execute(scene, [fauxAssistantMessage("Unknown.")]);
  assertCurrent(removed.sent[0]);
  expect(removed.sent[0]).not.toContain(correction);
  expect(removed.sent[0]).not.toContain(total);
  expect(threadService.getMessages(scene.threadId, userId)).toEqual(original);
}, 20000);

test("a native transport retry revalidates the same Run after a withdrawal", async () => {
  const scene = await setup();
  const { sent } = await execute(scene, [
    async () => {
      await scene.forget();
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "fetch failed" });
    },
    fauxAssistantMessage("Recovered."),
  ]);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toContain(rule);
  expect(sent[0]).toContain(plan);
  assertCurrent(sent[1]);
}, 20000);

test("approval reopens the exact native call after forgetting, but its next request excludes stale tool arguments and results", async () => {
  const scene = await setup();
  const queryMarker = "OLD-ARGUMENT-ONLY";
  const resultMarker = "OLD-RESULT-ONLY";
  fs.writeFileSync(path.join(root, "facts.txt"), resultMarker);
  const edit = { path: "note.txt", edits: [{ oldText: marker, newText: "APPLIED-ONCE" }] };
  const fixture = run(scene, [
    turn(
      call("search-original", "tool_search", { query: queryMarker }),
      call("read-original", "read", { path: "facts.txt" }),
    ),
    turn(call("effect", "edit", edit)),
    fauxAssistantMessage("Settled."),
  ]);
  let handle = await fixture.open();
  try {
    let pending = (await handle.pending())[0];
    for (let attempt = 0; !pending && attempt < 300; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      pending = (await handle.pending())[0];
    }
    expect(pending.approval.input).toEqual(edit);
    const submission = handle.submissionId;
    await handle.close();
    const second = JSON.parse(fixture.sent[1]) as { role: string }[];
    const carrying = (value: string) =>
      second
        .filter((message) => JSON.stringify(message).includes(value))
        .map((message) => message.role);
    expect(carrying(queryMarker)).toEqual(["assistant"]);
    expect(carrying(resultMarker)).toEqual(["toolResult"]);
    const { id: otherThread } = threadService.createThread({
      userId,
      title: "Memory management",
    });
    append(otherThread, "tools", "user", queryMarker + " and " + resultMarker);
    append(otherThread, "tool-answer", "assistant", "Recorded.");
    const records = await service.recordConversation(
      userId,
      service.admitConversation(userId, {
        type: "conversation",
        threadId: otherThread,
        userMessageId: "tools",
        assistantMessageId: "tool-answer",
      }),
      [queryMarker, resultMarker].map((content, i) => ({
        action: "create" as const,
        kind: "fact" as const,
        operationId: "artifact-" + i,
        content,
      })),
    );

    await scene.forget();
    for (const item of records)
      await service.change(userId, {
        action: "forget",
        id: item.id,
        operationId: "drop-" + item.id,
        expectedVersion: 1,
      });
    agentRunStore.evictCachedRun(fixture.owner.id);
    resetDatabaseClients();
    reopenStore();
    handle = await fixture.open("resume");
    expect(handle.submissionId).toBe(submission);
    expect(await handle.decide(userId, pending.identity, true)).toBe("delivered");
    expect(await handle.decide(userId, pending.identity, true)).not.toBe("delivered");
    const result = await handle.wait();
    expect(result.status).toBe("answered");
    expect(fixture.sent).toHaveLength(3);
    assertCurrent(fixture.sent[2]);
    expect(fixture.sent[2]).not.toContain(queryMarker);
    expect(fixture.sent[2]).not.toContain(resultMarker);
    expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe("APPLIED-ONCE");
    expect(
      result.entries
        .flatMap((e) => e.model ?? [])
        .filter((m) => m.role === "toolResult" && m.toolCallId === "effect"),
    ).toHaveLength(1);
    await handle.close();
    handle = await fixture.open("resume");
    expect((await handle.wait()).status).toBe("answered");
    expect(fixture.sent).toHaveLength(3);
  } finally {
    await handle.close();
    fixture.finish();
  }
}, 30000);

test.each(["correct", "reset", "tamper"])(
  "the native approval reopens the original persona and current authority after SQLite restart (%s)",
  async action => {
    const scene = await setup();
    const role = bindPersona(scene);
    const edit = { path: "note.txt", edits: [{ oldText: marker, newText: "ONCE" }] };
    const fixture = run(scene, [
      turn(call("apply", "edit", edit)), fauxAssistantMessage("Settled."),
    ], { role });
    let handle = await fixture.open();
    try {
      const [pending] = await vi.waitFor(async () => {
        const approvals = await handle.pending();
        expect(approvals).toHaveLength(1);
        return approvals;
      }, { timeout: 4000 });
      const submission = handle.submissionId;
      await handle.close();
      expect(fixture.sent[0]).toContain(rule);
      expect(fixture.sent[0]).toContain(address);
      await scene.correct();
      const roleId = role.roleBinding.roleId;
      threadService.updateThread(scene.threadId, userId, { roleId: null });
      if (action === "tamper") {
        const original = agentRunStore.get(fixture.owner.id)!.runtimeInput!;
        agentRunStore.update(fixture.owner.id, {
          runtimeInput: { ...original, persona: { ...role.persona, text: "REPLACEMENT" } },
        });
      } else if (action === "reset") {
        rolePreferencesService.update(roleId, userId, 1, { address: { mode: "none" } });
      } else {
        rolePreferencesService.update(roleId, userId, 1, { tone: "UPDATED-TONE-781" });
      }
      agentRunStore.evictCachedRun(fixture.owner.id);
      resetDatabaseClients();
      reopenStore();
      if (action === "tamper") {
        await expect(fixture.open("resume")).rejects.toThrow("binding mismatch");
        expect(fixture.sent).toHaveLength(1);
        expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe(marker);
        return;
      }
      handle = await fixture.open("resume");
      expect(handle.submissionId).toBe(submission);
      if (action === "reset") {
        expect(await handle.decide(userId, pending.identity, true)).not.toBe("delivered");
        expect(await handle.wait()).toMatchObject({ status: "blocked", blockedReason: expect.stringContaining("相处设置") });
        expect(fixture.sent).toHaveLength(1);
        expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe(marker);
        return;
      }
      expect(await handle.decide(userId, pending.identity, true)).toBe("delivered");
      const result = await handle.wait();
      expect(result.status).toBe("answered");
      expect(fixture.sent).toHaveLength(2);
      assertCurrent(fixture.sent[1]);
      expect(fixture.sent[1]).toContain(correction);
      expect(fixture.sent[1]).toContain(address);
      for (const request of fixture.sent) expect(request).toContain(JSON.stringify(role.persona.text).slice(1, -1));
      expect(fixture.sent[1]).not.toContain("UPDATED-TONE-781");
      expect(JSON.stringify(result.entries)).not.toContain(address);
      expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe("ONCE");
    } finally {
      await handle.close();
      fixture.finish();
    }
  }, 20000,
);

test("a cleared setting is checked again at provider dispatch", async () => {
  const scene = await setup();
  const role = bindPersona(scene);
  let sends = 0;
  const fixture = run(scene, [
    (_context, options) => {
      rolePreferencesService.reset(role.roleBinding.roleId, userId, 1);
      assertModelSend(options);
      sends++;
      return fauxAssistantMessage("Unexpected.");
    },
  ], { role });
  const handle = await fixture.open();
  try {
    expect(await handle.wait()).toMatchObject({ status: "blocked" });
    expect(fixture.sent).toHaveLength(1);
    expect(sends).toBe(0);
  } finally {
    await handle.close();
    fixture.finish();
  }
}, 15000);

test("Main keeps its expression across delegation while Child receives neither the section nor copied settings", async () => {
  const scene = await setup();
  const instructions = saveGeneralInstructions(userId, 0, "GENERAL-PRIVATE-LINE")!;
  const role = bindPersona(scene, instructions);
  const task = { goal: "替我自然地核对 note.txt", acceptanceCriteria: ["Return the text."] };
  const { sent, result } = await execute(scene, [
    turn(call("private", "delegate_task", { ...task, acceptanceCriteria: ["Use " + address] })),
    turn(call("real", "delegate_task", task)),
    turn(call("read-child", "read", { path: "note.txt" })),
    fauxAssistantMessage("Read it."),
    fauxAssistantMessage("Done."),
  ], { role, child: true });
  expect(sent).toHaveLength(5);
  expect(sent[1]).toContain("Omit private interaction settings");
  for (const request of [sent[0], sent[1], sent[4]]) {
    expect(request).toContain("当前对话身份");
    expect(request).toContain(style);
    expect(request).toContain(address);
    expect(request).toContain(instructions.text);
  }
  for (const request of [sent[2], sent[3]]) {
    expect(request).toContain(task.goal);
    for (const value of [instructions.text, address, style, "当前对话身份", "<persona>", "[[mira:persona:", signature]) {
      expect(request).not.toContain(value);
    }
  }
  expect(sent[3]).toContain(marker);
  expect(result.accounting.perConversation).toHaveLength(2);
}, 15000);

test("native compaction cannot republish a summary made stale while the summarizer was running", async () => {
  const scene = await setup();
  let rounds = 0;
  let switchAt = 0;
  let summaries = 0;
  const step: Extract<Responses[number], Function> = async (context, _options, state) => {
    const summary = context.messages.some(
      (message) =>
        message.role === "system" &&
        typeof message.content === "string" &&
        message.content.includes("context summarization assistant"),
    );
    if (summary) {
      summaries++;
      if (!switchAt) {
        switchAt = state.callCount;
        await scene.correct();
      }
      return fauxAssistantMessage("COMPACTION_ONLY 废弃排程，" + rule);
    }
    rounds++;
    if (rounds <= 5)
      return fauxAssistantMessage(
        [
          fauxText(address + ("Synthetic local reasoning " + rounds + " ").repeat(1450)),
          call("read-" + rounds, "read", { path: "note.txt" }),
        ],
        { stopReason: "toolUse" },
      );
    return fauxAssistantMessage("Done.");
  };
  const { result, sent } = await execute(
    scene,
    Array.from({ length: 22 }, () => step),
    { window: 64000, role: bindPersona(scene) },
  );
  for (const request of sent) {
    if (request.includes("context summarization assistant")) {
      expect(request).not.toContain(address);
      expect(request).not.toContain(style);
    } else {
      expect(request.split(style)).toHaveLength(2);
    }
  }
  expect(summaries).toBeGreaterThan(0);
  expect(result.accounting.perConversation[0].compactionEntries).toBeGreaterThan(0);
  expect(switchAt).toBeGreaterThan(0);
  expect(sent.length).toBeGreaterThan(switchAt);
  const afterward = sent.slice(switchAt);
  for (const request of afterward) {
    expect(request.match(stale)?.[0]).toBeUndefined();
  }
  // A background summary can finish after the last owner generation.
  // The withdrawal above applies to *all* requests. Only the owner
  // generation is entitled to the private replacement.
  const ownerRequests = afterward.filter(request => !request.includes("context summarization assistant"));
  expect(ownerRequests.length).toBeGreaterThan(0);
  for (const request of ownerRequests) {
    expect(request).toContain(signature);
    expect(request).toContain(correction);
  }
}, 30000);

test("closing memory before a retry discards the private system projection even if enabled again", async () => {
  const scene = await setup();
  const preference = "PRIVATE-PREFERENCE-ONLY";
  await service.change(userId, {
    action: "create",
    operationId: "private",
    kind: "preference",
    content: preference,
  });
  scene.requestContextMessages[2].content = createThreadMemoryContextPrompt(
    service.buildContextSync(userId).content,
  );
  const { sent } = await execute(scene, [
    async () => {
      await service.setEnabled(userId, false);
      await service.setEnabled(userId, true);
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "fetch failed" });
    },
    fauxAssistantMessage("Resumed without the old authorization."),
  ]);
  expect(sent).toHaveLength(2);
  expect(sent[0]).toContain(preference);
  expect(sent[1]).not.toContain(preference);
  expect(sent[1]).toContain(question);
  expect(
    (await service.getOverview(userId)).records.some((record) => record.content === preference),
  ).toBe(true);
}, 20000);

test("a disabled thread keeps unrelated history without reading private memory or replaying forgotten turns", async () => {
  const scene = await setup();
  await scene.forget();
  await service.setEnabled(userId, false);
  reopenStore();
  const projection = vi.spyOn(service, "projectionState");
  try {
    const fresh = "我回到了 23 号展位，继续讲澄灯的限额。";
    append(scene.threadId, "ack", "assistant", "请继续。");
    append(scene.threadId, "fresh", "user", fresh);
    const { sent } = await execute(
      { ...scene, requestContextMessages: [scene.requestContextMessages[0]] },
      [fauxAssistantMessage("No memory available.")],
      { disabled: true },
    );
    expect(projection).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("SYSTEM_KEEP");
    expect(sent[0]).toContain(unrelated);
    expect(sent[0]).toContain(fresh);
    expect(sent[0]).not.toContain(signature);
    expect(sent[0].match(stale)?.[0]).toBeUndefined();
  } finally {
    projection.mockRestore();
  }
}, 20000);

test("a fresh thread gets dated superseded evidence only on an explicit history question and never after forgetting", async () => {
  // Make the prior rule date distinguishable from a clock in the system prompt.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2025-03-11T08:00:00Z") });
  let scene: Scene;
  try {
    scene = await setup();
  } finally {
    vi.useRealTimers();
  }
  const prior = service
    .projectionState(userId)
    .current.find((record) => record.content === rule)!;
  await scene.correct();
  const otherLimit = "青汀每分钟 11 次";
  const otherCurrent = "青汀每分钟 17 次";
  const other = await service.change(userId, {
    action: "create",
    operationId: "other-limit",
    kind: "constraint",
    content: otherLimit,
  });
  await service.change(userId, {
    action: "replace",
    operationId: "correct-other",
    id: other.id,
    expectedVersion: 1,
    kind: "constraint",
    content: otherCurrent,
  });
  const query = async (content: string) => {
    const thread = threadService.createThread({ userId, title: "New private conversation" });
    append(thread.id, crypto.randomUUID(), "user", content);
    const now = createThreadMemoryContextPrompt(service.buildContextSync(userId).content);
    const { sent } = await execute(
      {
        ...scene,
        threadId: thread.id,
        requestContextMessages: [{ role: "system", content: now }],
      },
      [fauxAssistantMessage("Checked.")],
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(content);
    expect(sent[0]).toContain(signature);
    return sent[0];
  };
  const current = await query("澄灯两分钟能发几次？");
  expect(current).toContain(correction);
  expect(current.match(stale)?.[0]).toBeUndefined();
  expect(current).toContain(otherCurrent);
  expect(current).not.toContain(otherLimit);
  const history = "澄灯之前的限额是多少？";
  const dated = await query(history);
  expect(dated).toContain(rule);
  expect(dated).toContain(prior.updatedAt.slice(0, 10));
  expect(dated).not.toContain(otherLimit);
  const perMinute = "澄灯之前每分钟能发几次？";
  const sameUnit = await query(perMinute);
  expect(sameUnit).toContain(rule);
  expect(sameUnit).not.toContain(otherLimit);
  const separate = await query("青汀之前的限额是多少？");
  expect(separate).toContain(otherLimit);
  expect(separate).not.toContain(rule);
  await scene.forget(2);
  reopenStore();
  const forgotten = await query(history);
  expect(forgotten.match(stale)?.[0]).toBeUndefined();
  expect(forgotten).not.toContain(correction);
  expect(forgotten).not.toContain(otherLimit);
  const noMatch = await query(perMinute);
  expect(noMatch.match(stale)?.[0]).toBeUndefined();
  expect(noMatch).not.toContain(correction);
  expect(noMatch).not.toContain(otherLimit);
  const quotation = "我正在输入：" + rule + "。不要存入记忆。";
  const quoted = await query(quotation);
  expect(quoted.split(rule)).toHaveLength(2);
  expect(service.projectionState(userId).current.some((item) => item.content === rule)).toBe(
    false,
  );
}, 20000);

test.each([false, true])("only complete private records survive budgeting and a retry closes the entire projection (persona=%s)", async (withRole) => {
  const scene = await setup();
  const role = withRole ? bindPersona(scene) : undefined;
  if (withRole) Object.assign(scene.requestContextMessages[2], { memoryProjection: "memory" });
  const long = Array.from({ length: 6 }, (_, i) =>
    `偏好起点${i}：` + "装订要求".repeat(78) + `\n偏好终点${i}`,
  );
  for (const [i, content] of long.entries()) {
    await service.change(userId, { action: "create", operationId: "binding-" + i, kind: "preference", content });
  }
  scene.requestContextMessages[2].content = createThreadMemoryContextPrompt(service.buildContextSync(userId).content);
  const { sent, result } = await execute(scene, [
    async () => {
      await service.setEnabled(userId, false);
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "fetch failed" });
    },
    fauxAssistantMessage("Closed."),
  ], { role, memoryLimit: 1050 });
  expect(sent).toHaveLength(2);
  for (const request of sent) expect(request.includes("当前对话身份")).toBe(withRole);
  const seen = long.filter((_, i) => sent[0].includes("偏好起点" + i));
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.length).toBeLessThan(long.length);
  for (const content of seen) expect(sent[0]).toContain(JSON.stringify(content).slice(1, -1));
  expect(sent[1]).not.toMatch(/偏好起点|装订要求|偏好终点|SUMMARY_ONLY/);
  expect(sent[1]).toContain("SYSTEM_KEEP");
  expect(sent[1]).toContain(question);
  const persisted = result.entries.flatMap(e => e.model ?? []).filter(m => m.role === "system");
  expect(persisted.length).toBeGreaterThan(0);
  expect(JSON.stringify(persisted)).not.toMatch(/偏好起点|装订要求|偏好终点|SUMMARY_ONLY/);
}, 20000);

test("a clipped summary never enters native instructions, even when the memory view is live", async () => {
  const scene = await setup();
  scene.requestContextMessages[1].content = createThreadContextSummaryPrompt("摘要裁剪标记".repeat(350));
  const wide = await execute(scene, [fauxAssistantMessage("ok")]);
  expect(wide.sent[0]).toContain("摘要裁剪标记".repeat(350));
  const { sent } = await execute(scene, [fauxAssistantMessage("ok")], { memoryLimit: 1050 });
  expect(sent[0]).not.toContain("摘要裁剪标记");
  expect(sent[0]).toContain(signature);
  expect(sent[0]).toContain("SYSTEM_KEEP");
});

test("only the admitted Main session expands its host preface, with the original budget", async () => {
  const { threadId, requestContextMessages } = await setup();
  const state = createDurableHostContext({
    userId, threadId, runId: "private-preface", goal: createAgentGoal(question),
    messages: [{ role: "user", content: question }],
    requestContextMessages,
    memoryScope: { userId, audience: "desktop", access: service.accessState(userId).access },
  });
  const provider = fauxProvider({ models: [{ id: "preface-test" }] });
  const models = createModels();
  models.setProvider(provider.provider);
  const model = provider.getModel();
  const { systemPrompt, prefaceBudget } = projectMemoryContext(state, { ...model, maxTokens: 256, contextWindow: 620 });
  const slot = `<instructions>\n${systemPrompt}\n</instructions>`;
  const scoped = memoryModels(state, models);
  async function send(sessionId: string, instructions = slot) {
    let seen = "";
    provider.setResponses([(ctx) => {
      seen = JSON.stringify(ctx.messages);
      return fauxAssistantMessage("ok");
    }]);
    await scoped.completeSimple(model, { messages: [
      { role: "system", content: "base", sections: { instructions, environment: slot }, timestamp: 1 },
      { role: "user", content: slot, timestamp: 2 },
    ] }, { sessionId });
    return seen;
  }
  const narrow = projectMemoryContext(state, { ...model, maxTokens: 256, contextWindow: 340 });
  state.memoryPreface = { sessionId: "main", budget: narrow.prefaceBudget };
  const limited = await send("main");
  expect(limited).toContain("SYSTEM_KEEP");
  expect(limited).not.toContain(signature);
  state.memoryPreface = { sessionId: "main", budget: prefaceBudget };
  const current = await send("main");
  expect(current).toContain(signature);
  expect(current.split(signature)).toHaveLength(2);
  expect(current.split(systemPrompt)).toHaveLength(3); // user text and unrelated environment
  expect(await send("child")).not.toContain(signature);
  expect(await send("child", "independent delegation")).toContain("independent delegation");
  await service.change(userId, {
    action: "create", operationId: "after-admission", kind: "preference", content: "新增材料".repeat(82),
  });
  const changed = await send("main");
  expect(changed).not.toContain("新增材料");
  expect(changed).toContain(signature);
  state.memoryPreface = { sessionId: "main" };
  expect(await send("main")).not.toContain(signature);
  const legacy = "<instructions>\n" + requestContextMessages[1].content.slice(0, -8) + "\n</instructions>";
  await service.setEnabled(userId, false);
  expect(await send("main", legacy)).not.toContain(requestContextMessages[1].content.slice(0, 10));
});

test("unbound desktop instructions reach Main without memory or a role binding", async () => {
  const scene = await setup();
  const instructions = saveGeneralInstructions(userId, 0, "GENERAL-ALONE")!;
  const role = { persona: compilePersona({ prompt: {}, instructions }, 1200).snapshot };
  const { sent } = await execute({ ...scene, requestContextMessages: [] }, [fauxAssistantMessage("OK")],
    { disabled: true, role });
  expect(sent[0].split(instructions.text)).toHaveLength(2);
  expect(sent[0]).not.toContain("<memory>");
}, 15000);

test("clearing instructions revokes the pending send even after re-entering the same text", async () => {
  const scene = await setup();
  const instructions = saveGeneralInstructions(userId, 0, "GENERAL-REVOKE")!;
  const role = { persona: compilePersona({ prompt: {}, instructions }, 1200).snapshot };
  let sent = false;
  const fixture = run(scene, [(_context, options) => {
    saveGeneralInstructions(userId, 1, "");
    saveGeneralInstructions(userId, 2, instructions.text);
    assertModelSend(options);
    sent = true;
    return fauxAssistantMessage("Unexpected.");
  }], { role });
  const handle = await fixture.open();
  try {
    expect(await handle.wait()).toMatchObject({ status: "blocked" });
    expect(fixture.sent).toHaveLength(1);
    expect(sent).toBe(false);
  } finally {
    await handle.close();
    fixture.finish();
  }
}, 15000);
