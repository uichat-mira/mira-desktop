import assert from "node:assert/strict";
import { test } from "vitest";
import { InMemoryAgentRunStore } from "../run-store";

test("InMemoryAgentRunStore creates and updates agent runs", () => {
  const store = new InMemoryAgentRunStore();
  const run = store.create({
    threadId: "thread-1",
    userId: 1,
    goal: {
      id: "goal-1",
      text: "answer the user",
      successCriteria: ["return an answer"],
      constraints: ["stay safe"],
      riskLevel: "low",
    },
  });

  assert.equal(run.status, "queued");
  assert.ok(run.id);
  assert.ok(run.traceId);

  const updated = store.update(run.id, {
    status: "running",
  });

  assert.equal(updated.status, "running");
  assert.equal(store.get(run.id)?.status, "running");
});

test("InMemoryAgentRunStore starts with no historical executor state", () => {
  const store = new InMemoryAgentRunStore();
  const run = store.create({
    threadId: "thread-1", userId: 1,
    goal: { id: "goal-1", text: "answer", successCriteria: [], constraints: [], riskLevel: "low" },
  });
  assert.deepEqual(run.observations, []);
  assert.equal(run.pendingToolCall, undefined);
  assert.equal(run.lastToolExecution, undefined);
  assert.equal(run.contextBudget, undefined);
});

test("InMemoryAgentRunStore completes runs with final status", () => {
  const store = new InMemoryAgentRunStore();
  const run = store.create({
    threadId: "thread-1",
    userId: 1,
    goal: {
      id: "goal-1",
      text: "answer the user",
      successCriteria: ["return an answer"],
      constraints: ["stay safe"],
      riskLevel: "low",
    },
  });

  const next = store.complete(run.id, {
    status: "blocked",
  });

  assert.equal(next.status, "blocked");
  assert.equal(store.get(run.id)?.status, "blocked");
});

test("InMemoryAgentRunStore sweeps completed runs beyond retention limit", () => {
  const store = new InMemoryAgentRunStore();
  store.configureRetention?.({
    maxEntries: 1,
    ttlMs: 1000 * 60 * 30,
  });

  const first = store.create({
    threadId: "thread-1",
    userId: 1,
    goal: {
      id: "goal-1",
      text: "answer the user",
      successCriteria: ["return an answer"],
      constraints: ["stay safe"],
      riskLevel: "low",
    },
  });
  store.complete(first.id, {
    status: "completed",
  });

  const second = store.create({
    threadId: "thread-2",
    userId: 2,
    goal: {
      id: "goal-2",
      text: "answer the user",
      successCriteria: ["return an answer"],
      constraints: ["stay safe"],
      riskLevel: "low",
    },
  });
  store.complete(second.id, {
    status: "completed",
  });

  store.sweep?.();

  assert.equal(store.get(first.id), undefined);
  assert.ok(store.get(second.id));
});
