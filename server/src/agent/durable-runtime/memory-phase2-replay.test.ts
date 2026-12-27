import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients, userRepository } from "@/db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { initializeChannelTables, privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { agentLanguageModelBindings } from "@/language-models/repository";
import { handleMemoryAction } from "@/memory/chat-action";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger";
import { MemoryService } from "@/memory/memory.service";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository";
import { submitHostChat } from "@/routes/proxy-provider/host-chat";
import { createThreadMemoryContextPrompt } from "@/services/shared-nodes/thread-request-context-memory.resolver";
import { threadService } from "@/services/thread.service";
import * as selection from "@/memory/memory-selection";
import {
  first, links, internal, external, conclusion, missing, replayPeer, preferenceLines, type ReplayStep,
} from "../../../../scripts/memory-smoke/phase2/host";
import { weeklyTrajectory } from "../../../../scripts/memory-smoke/phase2/cases";
import { scoreEvidence } from "../../../../scripts/memory-smoke/phase2/scoring";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { agentRunStore } from "../run-store";
import { durableChatStorageRoot } from "./chat-transport";
import { openPreparedDurableMain } from "./candidate";
import { resolveDurableMainModel } from "./configured-model";
import { startAgentRunControlLease, finishAgentRunControl } from "../run-control";
import { createAgentGoal } from "../run-goal";
import { exposure, marker, registerDurableFixture } from "./durable-test-fixture";
import { finishPreference, recoverPreferences } from "./preference-task";

const control = "我喜欢代码评审列出风险";
const peer = replayPeer();

let root: string;
let service: MemoryService;
let userId: number;
let endpoint: string;
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() {
    return service;
  },
}));

beforeAll(async () => {
  endpoint = await peer.listen();
});
afterAll(() => peer.close());

function reopen() {
  service = new MemoryService(
    new VersionedMemoryRepository(root),
    { async propose() { throw Error("Unexpected background model"); } },
    new FileMemoryTurnLedger(root), privateMemoryAudience,
  );
}
registerDurableFixture((directory) => {
  root = path.join(directory, "memory");
  vi.stubEnv("UI_CHAT_DATABASE_DIR", directory);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", directory);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
  reopen();
});
beforeEach(() => {
  initializeChannelTables();
  initializeHarnessRuntime();
  userId = userRepository.create({
    username: "local", passwordHash: "x", role: "user", isActive: true,
  }).id;
  fixtureMainModel(userId, endpoint, "gpt-4o");
  agentLanguageModelBindings.set(userId, "utility", {
    binding: agentLanguageModelBindings.get(userId).main,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

function current() {
  return service.projectionState(userId).current.map(r => r.content).sort();
}

async function send(text: string, step: ReplayStep = {}) {
  const { action: tool, before503 } = step;
  const threadId = threadService.createThread({ userId, title: "Replay" }).id;
  const before = current();
  const wire = peer.capture(step);
  let admitted = false;
  const { run, stream, settled } = await submitHostChat({
    userId, provider: "default", isRemoteCaller: false,
    body: {
      id: threadId, clientRequestId: randomUUID(),
      messages: [{ role: "user", parts: [{ type: "text", text }] }],
    },
    onAdmitted(id) {
      admitted = !!getSqlite().prepare(
        "SELECT 1 FROM agent_runs WHERE id=? AND preference_grant IS NOT NULL",
      ).get(id);
    },
  });
  const initial = (run.runtimeInput?.requestContextMessages ?? [])
    .filter(message => message.memoryProjection === "memory")
    .map(message => preferenceLines(message.content)).join("\n");
  stream.destroy();
  await settled;
  await finishPreference(run.id, durableChatStorageRoot());
  const persisted = getSqlite().prepare("SELECT status FROM agent_runs WHERE id=?").get(run.id);
  expect(persisted).toMatchObject({ status: "completed" });
  const assistant = threadService.getMessageById(run.assistantMessageId!, userId)!;
  let confirmed: "remember" | "forget" | undefined;
  if (tool) {
    const activity = assistant.parts.flatMap((part) =>
      part.type === "data" && part.name === "durable-activity"
        ? [part.value as { toolId?: string; taskId: number; callId: string; status: string }] : [],
    ).find(item => item.toolId === "memory");
    expect(activity?.status).toBe("completed");
    const target = { threadId, runId: run.id, taskId: activity!.taskId, callId: activity!.callId };
    const choices = await handleMemoryAction(userId, "open", { target });
    if ("action" in tool && tool.action === "remember") {
      // Replay the owner's explicit addition only after the original reply.
      // The unprompted learning turn has no tool or approval.
      expect(choices).toMatchObject({ state: "scope", action: "remember" });
      expect(text).toBe("记住，" + choices.content);
      expect(current()).toEqual(before);
      const result = await handleMemoryAction(userId, "apply", { target, token: choices.token });
      expect(result).toMatchObject({ state: "done", action: "remember" });
      confirmed = tool.action;
    } else if ("action" in tool && tool.action === "forget") {
      const preview = choices.state === "choose" ? await handleMemoryAction(userId, "select", {
        target, token: choices.token, choice: choices.choices!.find(choice => choice.content === links)!.id,
      }) : choices;
      expect(preview.content).toBe(links);
      expect(preview.state).toBe("preview");
      expect(current()).toEqual(before);
      const result = await handleMemoryAction(userId, "confirm", { target, token: preview.token });
      expect(result).toMatchObject({ state: "done", action: "forget" });
      confirmed = tool.action;
    }
  }
  const facts = current();
  const main = wire.filter(call => !call.utility);
  const result = {
    text, admitted, confirmed, initial, wire, answer: assistant.content,
    mainCalls: main.length, utilityCalls: wire.length - main.length,
    memory: main.at(-1)!.memory, facts,
    added: facts.filter(item => !before.includes(item)),
    removed: before.filter(item => !facts.includes(item)),
  };
  expect(main).toHaveLength(tool ? 3 : before503 ? 2 : 1);
  expect(main[0].memory).toBe(initial);
  expect(main[0].question).toContain(text);
  return result;
}

async function configure(arm: string) {
  // Replay the original three-argument selector. Arm C changes only selection.
  if (arm !== "C") {
    const original = selection.selectMemoryContext;
    vi.spyOn(selection, "selectMemoryContext").mockImplementation(
      (records, stamp, historical) => original(records, stamp, historical),
    );
  }
  await service.setAutoRemember(userId, arm !== "A");
}

function trace(arm: string, evidence: object) {
  if (process.env.MIRA_PHASE2_TRACE === "1") console.log(arm, JSON.stringify(evidence));
}

it.each(["A", "B", "C"])("replays the same synthetic timeline on isolated Pi + SQLite (%s)", async (arm) => {
  await configure(arm);
  const timeline = [];
  for (const step of weeklyTrajectory) {
    if (step.id === "w8") {
      agentRunStore.clear();
      resetDatabaseClients();
      reopen();
      await recoverPreferences(durableChatStorageRoot());
    }
    const tool = step.operation === "remember"
      ? { action: "remember", kind: "preference", content: step.message.replace(/^记住，/, "") }
      : step.operation === "forget" ? { action: "forget", query: "周报附上原始链接" } : undefined;
    const sample = await send(step.message, { action: tool });
    if (step.operation === "none") {
      expect(sample.added).toEqual([]);
      expect(sample.removed).toEqual([]);
      expect(sample.utilityCalls).toBe(0);
    }
    timeline.push(sample);
  }
  const [weekly, addition, unprompted, explicit, oneOff, normal, forget, restart] = timeline;
  const learning = await send(control);

  const results = { weekly, addition, unprompted, explicit, oneOff, normal, forget, restart, learning };
  trace(arm, results);
  const scores = weeklyTrajectory.map((step, index) => {
    const sample = timeline[index];
    return [
      step.id,
      scoreEvidence(step.facts, sample.facts.join("\n")),
      scoreEvidence(step.outbound, sample.wire[0].memory),
      step.delivery && scoreEvidence(step.delivery, sample.answer),
    ];
  });
  const confirmations = timeline.flatMap((sample, i) =>
    sample.confirmed ? [[weeklyTrajectory[i].id, sample.confirmed]] : [],
  );
  trace(arm, { scores, confirmations, confirmationCount: confirmations.length });
  expect(confirmations).toEqual([["w1", "remember"], ["w4", "remember"], ["w7", "forget"]]);
  expect(scores.filter(row => row.includes("fail"))).toEqual([
    ["w2", "fail", "pass", null],
    ["w3", "fail", "fail", "fail"],
    ["w4", "pass", "fail", null],
  ]);
  expect(weekly.added).toEqual([first]);
  // B/C previously admitted this bare instruction and blocked it at topic
  // overlap. It now needs owner review before learning. Keep the original
  // timeline and its observed retrieval and delivery failures unchanged.
  expect(addition.admitted).toBe(false);
  expect(addition.utilityCalls).toBe(0);
  expect(addition.added).toEqual([]);
  expect(unprompted.answer).toBe(conclusion);
  expect(explicit.added).toEqual([links]);
  expect(oneOff.memory.includes(links)).toBe(arm !== "C");
  expect(oneOff.answer).toBe(conclusion);
  expect(oneOff.facts).toEqual([first, links].sort());
  expect(normal.answer).toBe(conclusion + missing);
  expect(forget.removed).toEqual([links]);
  expect(restart.facts).toEqual([first]);
  expect(restart.answer).toBe(conclusion);
  expect(restart.memory).toContain(first);
  expect(restart.wire[0].mentionsLinks).toBe(false);
  expect(learning.utilityCalls).toBe(arm === "A" ? 0 : 1);
  expect(learning.added).toEqual(arm === "A" ? [] : [control]);
  if (arm !== "A") expect(learning.wire.at(-1)?.question).toBe(JSON.stringify({ statement: control }));
}, 60_000);

it.each(["A", "B", "C"])("checks explicit owner statements outside the scored timeline (%s)", async arm => {
  await configure(arm);
  const enabled = arm !== "A";
  const original = "我偏好周报先给结论";
  const baseline = await send(original);
  expect(baseline.admitted).toBe(enabled);
  expect(baseline.utilityCalls).toBe(enabled ? 1 : 0);
  expect(baseline.added).toEqual(enabled ? [original] : []);

  // Admission alone still cannot integrate a related addition.
  const supplement = await send("我偏好周报附上原始链接");
  expect(supplement.admitted).toBe(enabled);
  expect(supplement.utilityCalls).toBe(0);
  expect(supplement.facts).toEqual(baseline.facts);
}, 15_000);

const seed = async (content: string) => service.change(userId, {
  action: "create", kind: "preference", operationId: randomUUID(), content,
});

it("detects an incomplete delivered answer even after the right memories reached Pi", async () => {
  await seed(first);
  await seed(links);
  const step = weeklyTrajectory.find(item => item.id === "w6")!;
  const omission = await send(step.message, { forcedAnswer: conclusion });
  trace("control", { omission });
  expect(scoreEvidence(step.facts, omission.facts.join("\n"))).toBe("pass");
  expect(scoreEvidence(step.outbound, omission.memory)).toBe("pass");
  expect(scoreEvidence(step.delivery, omission.answer)).toBe("fail");
}, 15_000);

async function fillWindow() {
  const base = Date.now() - 60_000;
  try {
    // Freeze relative order across arms, including on machines with coarse clocks.
    vi.setSystemTime(base);
    await seed(first);
    vi.setSystemTime(base + 1);
    await seed(links);
    for (let i = 1; i <= 48; i++) {
      vi.setSystemTime(base + 1 + i);
      await seed("展位 " + i + " 采用蓝色标签");
    }
  } finally {
    vi.useRealTimers();
  }
}

it.each(["A", "B", "C"])("probes window pressure and scoped preferences on a clean profile (%s)", async (arm) => {
  await configure(arm);
  await fillWindow();
  const pressure = await send("写周报");
  await seed(internal);
  await seed(external);
  const staff = await send("做内部演示");
  const client = await send("做客户演示");
  const unsure = await send("做演示");
  trace(arm, { pressure, staff, client, unsure });
  expect(pressure.facts).toHaveLength(50);
  if (arm === "C") {
    expect(pressure.memory).toContain(first);
    expect(pressure.memory).toContain(links);
    expect(pressure.answer).toBe(conclusion + missing);
    expect(staff.memory).toContain(internal);
    expect(staff.memory).not.toContain(external);
    expect(staff.answer).toBe(internal);
    expect(client.memory).toContain(external);
    expect(client.memory).not.toContain(internal);
    expect(client.answer).toBe(external);
    expect(unsure.memory).not.toContain(internal);
    expect(unsure.memory).not.toContain(external);
    expect(unsure.answer).toBe("请明确演示对象。");
    return;
  }
  expect(pressure.memory).not.toContain(first);
  expect(pressure.memory).not.toContain(links);
  expect(pressure.answer).toBe("进度正常。");
  for (const sample of [staff, client, unsure]) {
    expect(sample.memory).toContain(internal);
    expect(sample.memory).toContain(external);
    expect(sample.answer).toBe("请明确演示对象。");
  }
}, 60_000);

async function withdrawLinks() {
  const record = service.projectionState(userId).current.find(r => r.content === links)!;
  await service.change(userId, {
    action: "forget", id: record.id, operationId: randomUUID(), expectedVersion: record.version,
  });
}

function checkResend(arm: string, wire: ReturnType<typeof peer.capture>, answer: string) {
  const before = wire[0].memory;
  const after = wire.at(-1)!.memory;
  expect(current()).not.toContain(links);
  expect(current()).toContain(first);
  expect(wire).toHaveLength(2);
  expect(before).not.toBe("");
  expect(after).not.toBe("");
  expect(wire.at(-1)?.mentionsLinks).toBe(false);
  if (arm === "C") {
    expect(before).toContain(first);
    expect(before).toContain(links);
    expect(after).toContain(first);
    expect(answer).toBe(conclusion);
  } else {
    expect(before).not.toContain(first);
    expect(before).not.toContain(links);
    expect(after).not.toContain(first);
    expect(answer).toBe("进度正常。");
  }
}

it.each(["B", "C"])("rebuilds the outgoing context on a native retry (%s)", async arm => {
  await configure(arm);
  await fillWindow();
  const retry = await send("写周报", { before503: withdrawLinks });
  trace(arm, { retry });
  checkResend(arm, retry.wire, retry.answer);
}, 30_000);

it.each(["B", "C"])("reopens the original Pi submission after withdrawal (%s)", async arm => {
  await configure(arm);
  await fillWindow();
  const wire = peer.capture({ editMarker: marker });
  const threadId = threadService.createThread({ userId, title: "Replay after restart" }).id;
  const content = "写周报";
  const messages = [{ role: "user" as const, content }];
  threadService.createMessage(threadId, userId, {
    id: "question", role: "user", content, parts: [{ type: "text", text: content }],
  });
  const runtimeInput = {
    messages, workspaceRoot: path.dirname(root),
    requestContextMessages: [{
      role: "system" as const, memoryProjection: "memory" as const,
      content: createThreadMemoryContextPrompt(service.buildContextSync(userId, content).content),
    }],
    memoryScope: { userId, audience: "desktop" as const, access: service.accessState(userId).access },
  };
  const goal = createAgentGoal(content);
  const owner = agentRunStore.create({ threadId, userId, goal, runtimeInput });
  agentRunStore.update(owner.id, { status: "running" });
  const lease = startAgentRunControlLease(owner.id);
  const open = (approval: "start" | "resume") => openPreparedDurableMain(
    { ...runtimeInput, goal, userId, threadId, runId: owner.id, runControlLeaseId: lease.leaseId },
    { storageRoot: durableChatStorageRoot(), approval, maxTurns: 8, skills: false },
    resolveDurableMainModel(userId, false),
    async () => ({ toolExposure: exposure(["edit"], ["edit"]) }),
  );
  let handle = await open("start");
  try {
    const submission = handle.submissionId;
    const pending = await vi.waitFor(async () => {
      const [approval] = await handle.pending();
      if (!approval) throw Error("Waiting for native approval");
      return approval;
    }, { timeout: 5000 });
    await handle.close();
    await withdrawLinks();
    agentRunStore.evictCachedRun(owner.id);
    resetDatabaseClients();
    reopen();
    handle = await open("resume");
    expect(handle.submissionId).toBe(submission);
    expect(await handle.decide(userId, pending.identity, true)).toBe("delivered");
    const { status, answer } = await handle.wait();
    expect(status).toBe("answered");
    trace(arm, { recovery: { wire, answer, facts: current() } });
    checkResend(arm, wire, answer);
  } finally {
    await handle.close();
    finishAgentRunControl(owner.id, lease.leaseId);
  }
}, 30_000);
