import "@/db";
import { test, expect } from "vitest";
import { createModels } from "pi-ai-durable";
import {
  fauxProvider,
  fauxAssistantMessage,
} from "pi-ai-durable/providers/faux";
import { threadService } from "@/services/thread.service";
import { call, registerDurableFixture, turn } from "../durable-test-fixture";
import { namesOpenCode, teamTasks } from "./admission";
import { withTeamHistory } from "./history";
import { executeTeam } from "./execution";
import {
  controlTeam,
  pendingTeams,
  presentedReports,
  enqueueTeam,
  markPresented,
  pendingWork,
  reports,
  saveProgress,
  type TeamWork,
} from "./store";

let storageRoot: string;
registerDurableFixture((root) => {
  storageRoot = root;
});

function assignment(threadId: string, origin: string, id: string): TeamWork {
  const item = {
    id,
    goal: "assess " + id,
    mode: "blind" as const,
    acceptanceCriteria: ["one finding"],
    reads: [],
    material: "private to " + id,
  };
  return {
    userId: 1,
    model: { provider: "team-test", modelId: "model" },
    turns: 3,
    items: [item],
    request: "Compare the assessments",
    report: {
      id: "run",
      origin,
      threadId,
      createdAt: Date.now(),
      members: [{ id, goal: item.goal, mode: item.mode, state: "queued" }],
      phase: "queued",
    },
  };
}

function group() {
  const thread = threadService.createThread({ userId: 1, title: "Team" });
  const send = (role: "user" | "assistant") =>
    threadService.createMessage(thread.id, 1, {
      role,
      content: "chat",
      parts: [{ type: "text", text: "chat" }],
    });
  const user = send("user");
  const origin = send("assistant");
  const one = assignment(thread.id, origin.id, "A");
  enqueueTeam(one);
  enqueueTeam(one);
  enqueueTeam(assignment(thread.id, origin.id, "B"));
  return { work: pendingWork("run", 1)!, thread, user, send };
}

test("sealed team is account and thread bound, delivery is idempotent and clears the frozen request", () => {
  const { work, thread, user, send } = group();
  expect(work.items).toHaveLength(2);
  expect(pendingWork("run", 2)).toBeUndefined();
  expect(reports(2, thread.id)).toEqual([]);
  expect(markPresented(1, thread.id, "run", work.report.origin)).toBe(false);
  work.report.phase = "running";
  saveProgress(work);
  expect(() =>
    enqueueTeam(assignment(thread.id, work.report.origin, "C")),
  ).toThrow();
  work.report.phase = "ready";
  work.report.body = "report";
  saveProgress(work);
  const after = send("assistant");
  expect(pendingWork("run", 1)).toBeUndefined();
  expect(markPresented(1, thread.id, "run", user.id)).toBe(false);
  expect(markPresented(1, "other", "run", after.id)).toBe(false);
  expect(markPresented(1, thread.id, "run", after.id)).toBe(true);
  expect(markPresented(1, thread.id, "run", work.report.origin)).toBe(false);
  saveProgress(work);
  expect(reports(1, thread.id)[0].deliveredAfter).toBe(after.id);
  const history = [
    {
      role: "assistant" as const,
      id: after.id,
      content: "answer",
      parts: [{ type: "text" as const, text: "answer" }],
    },
  ];
  expect(
    withTeamHistory(1, thread.id, history)[0].parts?.map((p) =>
      p.type === "text" ? p.text : "",
    ),
  ).toEqual(["answer", "report"]);
  expect(withTeamHistory(2, thread.id, history)).toEqual(history);
  expect(withTeamHistory(1, "other", history)).toEqual(history);
  expect(history[0].content).toBe("answer");
});

test("two native member requests overlap, isolated input and one synthesis survive reopening", async () => {
  const { work } = group();
  const models = createModels();
  const llm = fauxProvider({
    provider: "team-test",
    models: [{ id: "model", contextWindow: 65536, maxTokens: 4096 }],
  });
  models.setProvider(llm.provider);
  const calls: string[] = [];
  let unlock!: () => void;
  const both = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  const receive = async (ctx: { messages: unknown }) => {
    calls.push(JSON.stringify(ctx.messages));
    if (calls.length === 2) unlock();
    await both;
    return fauxAssistantMessage("member finding");
  };
  llm.setResponses([
    receive,
    receive,
    (ctx) => {
      calls.push(JSON.stringify(ctx.messages));
      return fauxAssistantMessage("one decision");
    },
  ]);
  const run = () =>
    executeTeam({
      work,
      models,
      model: work.model,
      storageRoot,
      signal: AbortSignal.timeout(9000),
      current: () => true,
      progress: () => {},
    });
  await run();
  expect(work.report.phase).toBe("ready");
  expect(work.report.body).toBe("one decision");
  expect(
    calls
      .slice(0, 2)
      .every((s) => s.includes("private to A") !== s.includes("private to B")),
  ).toBe(true);
  expect(calls[2].match(/member finding/g)).toHaveLength(2);
  expect(calls[2]).not.toContain("private to");
  // Simulate a crash after Pi committed its receipts but before host projection.
  for (const m of work.report.members) {
    delete m.endedAt;
    delete m.text;
  }
  delete work.report.body;
  await run();
  expect(work.report.body).toBe("one decision");
  expect(calls).toHaveLength(3);
}, 15000);

test("a malformed second assignment or fourth member cannot create a partial batch", () => {
  const first = { goal: "cost", acceptanceCriteria: ["calculate"] };
  const second = { goal: "execution", acceptanceCriteria: ["compare"] };
  expect(teamTasks(first, { parallel: [second] })).toEqual([first, second]);
  expect(() =>
    teamTasks(first, { parallel: [{ goal: "missing criteria" }] }),
  ).toThrow();
  expect(() =>
    teamTasks(first, { parallel: [second, second, second] }),
  ).toThrow();
  const { work, thread } = group();
  const third = assignment(thread.id, work.report.origin, "C");
  const fourth = assignment(thread.id, work.report.origin, "D");
  third.items.push(...fourth.items);
  third.report.members.push(...fourth.report.members);
  expect(() => enqueueTeam(third)).toThrow();
  expect(pendingWork("run", 1)?.items).toHaveLength(2);
});

function teamDriver() {
  const models = createModels();
  const llm = fauxProvider({
    provider: "team-test",
    models: [{ id: "model", contextWindow: 65536, maxTokens: 4096 }],
  });
  models.setProvider(llm.provider);
  const run = async () => {
    const work = pendingWork("run", 1)!;
    await executeTeam({
      work,
      models,
      model: work.model,
      storageRoot,
      signal: AbortSignal.timeout(9000),
      current: () => true,
      progress: () => {
        saveProgress(work);
      },
    });
    expect(saveProgress(work)).toBe(true);
    return work.report;
  };
  return { llm, run };
}

test("reply reopens the original Pi member, consumes the question once and preserves each presented revision", async () => {
  const thread = threadService.createThread({ userId: 1, title: "Follow-up" });
  const { id: origin } = threadService.createMessage(thread.id, 1, {
    role: "assistant",
    content: "Checking",
    parts: [{ type: "text", text: "Checking" }],
  });
  const first = assignment(thread.id, origin, "A");
  first.items[0].mode = first.report.members[0].mode = "conversation";
  enqueueTeam(first);
  const { llm, run } = teamDriver();
  let continuation = "";
  llm.setResponses([
    turn(call("ask", "ask_parent", { message: "Guest count?" })),
    fauxAssistantMessage("How many guests?"),
    (ctx) => {
      continuation = JSON.stringify(ctx.messages);
      return fauxAssistantMessage("Seats for 31.");
    },
    fauxAssistantMessage("Book 31 seats."),
  ]);
  const question = await run();
  expect(question.phase).toBe("needs_input");
  expect(question.members[0].text).toBe("Guest count?");
  expect(pendingTeams(1)).toEqual([]);
  expect(markPresented(1, thread.id, "run", origin, 0)).toBe(true);
  const reply = {
    action: "reply" as const,
    memberId: "A",
    revision: 0,
    text: " 31 guests ",
  };
  const answer = (command: typeof reply) =>
    controlTeam(1, thread.id, "run", command, () => true);
  expect(() => answer({ ...reply, memberId: "other" })).toThrow();
  expect(() => answer({ ...reply, text: " " })).toThrow();
  expect(() => answer({ ...reply, text: "x".repeat(4001) })).toThrow();
  expect(answer(reply)).toMatchObject({
    phase: "queued",
    revision: 1,
    members: [{ state: "queued", followUp: "31 guests" }],
  });
  expect(() => answer(reply)).toThrow();
  const result = await run();
  expect(continuation).toContain("private to A");
  expect(continuation).toContain("31 guests");
  expect(result.phase).toBe("ready");
  expect(result.members[0].text).toBe("Seats for 31.");
  expect(result.deliveredAfter).toBeUndefined();
  expect(markPresented(1, thread.id, "run", origin, 0)).toBe(false);
  expect(markPresented(1, thread.id, "run", origin, 1)).toBe(true);
  expect(presentedReports(1, thread.id)).toEqual([
    { after: origin, body: "How many guests?" },
    { after: origin, body: "Book 31 seats." },
  ]);
}, 15000);

test("stop and resume fence old writers, preserve completed peers and reject stale or unowned controls", () => {
  const { work, thread } = group();
  work.report.phase = "running";
  Object.assign(work.report.members[0], {
    state: "returned",
    text: "keep",
    endedAt: 1,
  });
  Object.assign(work.report.members[1], { state: "running", startedAt: 2 });
  expect(saveProgress(work)).toBe(true);
  const stop = { action: "stop" as const, revision: 0 };
  expect(() => controlTeam(2, thread.id, "run", stop, () => true)).toThrow();
  expect(() => controlTeam(1, "wrong", "run", stop, () => true)).toThrow();
  expect(() => controlTeam(1, thread.id, "run", stop, () => false)).toThrow();
  expect(controlTeam(1, thread.id, "run", stop, () => true)).toMatchObject({
    phase: "stopped",
    revision: 1,
  });
  expect(pendingTeams(1)).toEqual([]);
  expect(pendingWork("run", 1)).toBeUndefined();
  work.report.phase = "ready";
  work.report.body = "late answer";
  expect(saveProgress(work)).toBe(false);
  const resumed = controlTeam(
    1,
    thread.id,
    "run",
    { action: "resume", revision: 1 },
    () => true,
  );
  expect(resumed.revision).toBe(2);
  expect(resumed.members[0]).toEqual(work.report.members[0]);
  expect(resumed.members[1]).toMatchObject({ state: "queued" });
  expect(resumed.members[1].startedAt).toBeUndefined();
  expect(resumed.members[1].endedAt).toBeUndefined();
  expect(() => controlTeam(1, thread.id, "run", stop, () => true)).toThrow();
  expect(saveProgress(work)).toBe(false);
  expect(pendingTeams(1)).toEqual(["run"]);
  expect(reports(1, thread.id)[0]).toEqual(resumed);
});

test("recovery never relaunches an unconfirmed CLI and still delivers the native receipt", async () => {
  const thread = threadService.createThread({ userId: 1, title: "Recovery" });
  const origin = threadService.createMessage(thread.id, 1, {
    role: "assistant",
    content: "Checking",
    parts: [{ type: "text", text: "Checking" }],
  });
  const external = assignment(thread.id, origin.id, "cli");
  external.items[0].executor = "opencode";
  external.report.members[0].executor = "opencode";
  enqueueTeam(external);
  enqueueTeam(assignment(thread.id, origin.id, "native"));
  const work = pendingWork("run", 1)!;
  work.report.phase = "running";
  work.report.members[0].state = "running";
  work.report.members[0].startedAt = Date.now();
  expect(saveProgress(work)).toBe(true);
  const { llm, run } = teamDriver();
  llm.setResponses([
    fauxAssistantMessage("native review"),
    fauxAssistantMessage("Only the native review was returned."),
  ]);
  const result = await run();
  expect(result.phase).toBe("partial");
  expect(result.members[0]).toMatchObject({
    state: "failed",
    issue: "unconfirmed",
  });
  expect(result.members[1]).toMatchObject({
    state: "returned",
    text: "native review",
  });
  expect(result.body).toContain("Only the native review");
});

test("resuming does not requeue a started CLI without a receipt", () => {
  const { work, thread } = group();
  work.report.phase = "running";
  Object.assign(work.report.members[0], {
    executor: "opencode",
    state: "running",
    startedAt: 1,
  });
  expect(saveProgress(work)).toBe(true);
  controlTeam(1, thread.id, "run", { action: "stop", revision: 0 }, () => true);
  const resumed = controlTeam(
    1,
    thread.id,
    "run",
    { action: "resume", revision: 1 },
    () => true,
  );
  expect(resumed.members[0]).toMatchObject({
    state: "failed",
    issue: "unconfirmed",
  });
  expect(resumed.members[0].endedAt).toBeDefined();
  expect(resumed.members[1].state).toBe("queued");
});

test("retry only invokes synthesis and never presents an unacknowledged partial report", async () => {
  const { work, thread } = group();
  for (const member of work.report.members)
    Object.assign(member, {
      state: "returned",
      text: "evidence " + member.id,
      endedAt: 1,
    });
  Object.assign(work.report, {
    phase: "partial",
    body: "unconfirmed preview",
    retryable: true,
  });
  expect(saveProgress(work)).toBe(true);
  const retry = { action: "retry" as const, revision: 0 };
  const queued = controlTeam(1, thread.id, "run", retry, () => true);
  expect(queued.retryable).toBeUndefined();
  expect(queued.members).toEqual(work.report.members);
  expect(() => controlTeam(1, thread.id, "run", retry, () => true)).toThrow();
  const { llm, run } = teamDriver();
  const calls: string[] = [];
  llm.setResponses([
    (ctx) => {
      calls.push(JSON.stringify(ctx.messages));
      return fauxAssistantMessage("reconciled");
    },
  ]);
  const report = await run();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain("evidence A");
  expect(calls[0]).toContain("evidence B");
  expect(report.body).toBe("reconciled");
  expect(report.phase).toBe("ready");
  expect(presentedReports(1, thread.id)).toEqual([]);
}, 15000);

test("only a named OpenCode peer enables mixed team instructions", () => {
  expect(namesOpenCode("请两名内置成员独立比较。")).toBe(false);
  expect(namesOpenCode("OpenCodeX")).toBe(false);
  expect(namesOpenCode("请本机ＯｐｅｎＣｏｄｅ和内置成员联合评估")).toBe(true);
});
