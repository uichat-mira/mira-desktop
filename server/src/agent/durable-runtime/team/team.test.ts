import "@/db";
import { test, expect } from "vitest";
import { createModels } from "pi-ai-durable";
import {
  fauxProvider,
  fauxAssistantMessage,
} from "pi-ai-durable/providers/faux";
import { threadService } from "@/services/thread.service";
import { registerDurableFixture } from "../durable-test-fixture";
import { teamTasks } from "./admission";
import { withTeamHistory } from "./history";
import { executeTeam } from "./execution";
import {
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
