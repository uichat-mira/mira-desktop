import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { beforeEach, afterEach, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  commitTurnToMemory: vi.fn(),
}));

vi.mock("@/memory/runtime.js", () => ({
  memoryService: {
    commitTurn: mocks.commitTurnToMemory,
  },
}));

import { initializeAuthDatabase } from "@/db/auth.db";
import { resetDatabaseClients } from "@/db/index";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { getSqlite } from "@/db/index";
import { hasSqliteColumn } from "@/db/sqlite-utils";
import { threadService } from "@/services/thread.service";
import { privateAgentWorkspaceService } from "@/services/agent-workspace.service.js";
import { configureAgentRunPersistence, agentRunStore } from "../run-store";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { createAgentGoal } from "../run-goal";
import { getAgentRunById } from "../run-read";
import { createInvocationInputHash } from "../approval-fingerprint";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";

const originalDatabaseUrl = process.env.DATABASE_URL;
let activeDbPath: string | null = null;

const createTempDbPath = () =>
  createTimestampedTestArtifactPath(
    "db",
    `agent-persistence-${Math.random().toString(16).slice(2)}`,
    ".sqlite",
  );

const setupDb = () => {
  const dbPath = createTempDbPath();
  process.env.DATABASE_URL = `file:${dbPath}`;
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  configureAgentRunPersistence({
    create: (run) => {
      agentRunRepository.createPersistedRun(run);
    },
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
    addObservation: agentRunRepository.addObservation.bind(agentRunRepository),
    complete: agentRunRepository.complete.bind(agentRunRepository),
  });
  activeDbPath = dbPath;
  return dbPath;
};

beforeEach(() => {
  agentRunStore.clear();
  mocks.commitTurnToMemory.mockResolvedValue(undefined);
});

afterEach(() => {
  configureAgentRunPersistence(undefined);
  agentRunStore.clear();
  resetDatabaseClients();
  if (originalDatabaseUrl) {
    process.env.DATABASE_URL = originalDatabaseUrl;
  } else {
    delete process.env.DATABASE_URL;
  }
  if (activeDbPath) {
    for (const suffix of ["", "-shm", "-wal"]) {
      const candidate = `${activeDbPath}${suffix}`;
      if (fs.existsSync(candidate)) {
        try {
          fs.rmSync(candidate, { force: true });
        } catch {
          // Ignore Windows file lock timing in tests after explicit DB close.
        }
      }
    }
  }
  activeDbPath = null;
  mocks.commitTurnToMemory.mockReset();
});

const createPersistedWaitingApprovalRun = (options?: {
  withRuntimeInput?: boolean;
  pendingToolCall?: Record<string, unknown>;
  pendingApproval?: Record<string, unknown>;
}) => {
  const dbPath = setupDb();
  const thread = threadService.createThread({
    userId: 1,
    title: "agent persistence",
  });
  const workspaceRoot =
    options?.withRuntimeInput === false
      ? undefined
      : privateAgentWorkspaceService.ensure({
          threadId: thread.id,
          userId: 1,
          storageRoot: path.dirname(dbPath),
        });
  const goal = createAgentGoal("answer the user");
  const run = agentRunStore.create({
    threadId: thread.id,
    userId: 1,
    goal,
    assistantMessageId: "assistant-persisted-1",
    assistantParentId: "user-persisted-1",
    ...(options?.withRuntimeInput === false
      ? {}
      : {
          runtimeInput: {
            messages: [
              {
                role: "user",
                content: "hello",
                parts: [{ type: "text", text: "hello" }],
              },
            ],
            params: {},
            workspaceRoot,
          },
        }),
  });

  agentRunStore.update(run.id, {
    status: "waiting_approval",
    selectedToolId: "web-search",
    pendingApproval: {
      id: "approval-1",
      runId: run.id,
      stepId: "approval",
      toolId: "web-search",
      toolCallId: "pending-1",
      reason: "needs approval",
      input: { query: "hello" },
      inputHash: createInvocationInputHash({ query: "hello" }),
      createdAt: "2026-06-28T00:00:00.000Z",
      ...(options?.pendingApproval ?? {}),
    },
    pendingToolCall: {
      id: "pending-1",
      toolId: "web-search",
      args: { query: "hello" },
      inputHash: createInvocationInputHash({ query: "hello" }),
      source: "planner",
      status: "frozen",
      createdAt: "2026-06-28T00:00:00.000Z",
      ...(options?.pendingToolCall ?? {}),
    },
  });

  agentRunStore.clear();
  resetDatabaseClients();
  process.env.DATABASE_URL = `file:${dbPath}`;
  activeDbPath = dbPath;

  return run;
};

test("getAgentRunById reads from repository when in-memory run is missing", () => {
  const run = createPersistedWaitingApprovalRun();

  const restored = getAgentRunById(run.id);

  assert.ok(restored);
  assert.equal(restored?.id, run.id);
  assert.equal(restored?.status, "waiting_approval");
  assert.equal(restored?.pendingApproval?.toolId, "web-search");
});

test("historical Run input is read unchanged without constructing a legacy executor", () => {
  const run = createPersistedWaitingApprovalRun();
  const stored = {
    messages: [{ role: "user", content: "historical request" }],
    workspaceRoot: "/historical/workspace",
    knowledgeBaseId: "historical-kb",
    intentConfig: { topK: 3, minScore: 0.5 },
    workspaceOutputs: [{ sourceRelativePath: "old.txt", lifecycle: "final" }],
    checkpoint: { nextAction: { type: "use_tool", toolId: "read" } },
    progressiveResolution: { budget: { limit: 8, consumed: 2 } },
  };
  const sqlite = getSqlite();
  sqlite.prepare("UPDATE agent_runs SET runtime_input_json = ? WHERE id = ?").run(JSON.stringify(stored), run.id);
  const restored = getAgentRunById(run.id);
  assert.deepEqual(restored?.runtimeInput, stored);
  assert.equal(restored?.pendingToolCall?.source, "planner");
  const row = sqlite.prepare("SELECT runtime_input_json FROM agent_runs WHERE id = ?").get(run.id) as { runtime_input_json: string };
  assert.equal(row.runtime_input_json, JSON.stringify(stored));
});

test("initializeThreadDatabase upgrades legacy agent_runs columns for execution state", () => {
  const dbPath = createTempDbPath();
  process.env.DATABASE_URL = `file:${dbPath}`;
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();

  const sqlite = getSqlite();
  sqlite.exec(`
    CREATE TABLE agent_runs (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      thread_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      goal_json TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      observations_json TEXT NOT NULL DEFAULT '[]',
      trace_id TEXT NOT NULL,
      current_step_id TEXT,
      blocked_reason TEXT,
      terminal_reason TEXT,
      pending_approval_json TEXT,
      approved_tool_ids_json TEXT NOT NULL DEFAULT '[]',
      context_budget_json TEXT,
      selected_capability_id TEXT,
      assistant_message_id TEXT,
      assistant_parent_id TEXT,
      runtime_input_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  initializeThreadDatabase();

  assert.equal(hasSqliteColumn(sqlite, "agent_runs", "pending_tool_call_json"), true);
  assert.equal(hasSqliteColumn(sqlite, "agent_runs", "last_tool_execution_json"), true);
  assert.equal(hasSqliteColumn(sqlite, "agent_runs", "selected_tool_id"), true);
  assert.equal(hasSqliteColumn(sqlite, "agent_runs", "plan_json"), false);
  assert.equal(hasSqliteColumn(sqlite, "agent_runs", "current_step_id"), false);
  assert.equal(hasSqliteColumn(sqlite, "agent_runs", "blocked_reason"), true);
  assert.equal(hasSqliteColumn(sqlite, "agent_runs", "terminal_reason"), true);
  activeDbPath = dbPath;
});
