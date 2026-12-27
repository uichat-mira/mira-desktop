import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import {
  initializeAuthDatabase,
  createLocalLoginAccessToken,
  verifyScheduleLogin,
} from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories/user.repository";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { sendRouteError } from "@/utils/route-errors";

import memoryRoute from "@/routes/memory";
import { MemoryService } from "@/memory/memory.service";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger";
import { discardMemoryIndex } from "@/memory/recall";

export function account() {
  const user = userRepository.create({
    username: randomUUID(),
    passwordHash: "x",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken(user);
  const login = verifyScheduleLogin(token)!;
  return { login, headers: { authorization: "Bearer " + token } };
}

export function openMemoryService(root: string) {
  return new MemoryService(
    new VersionedMemoryRepository(root),
    { propose: vi.fn() },
    new FileMemoryTurnLedger(root),
  );
}

export async function openMemoryRoutes(suite: string) {
  vi.stubEnv("SETTINGS_SECRET", randomUUID());
  const root = createTimestampedTestArtifactPath("memory", suite);
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("JWT_SECRET", randomUUID());
  vi.stubEnv("DATABASE_URL", "file:" + path.join(root, "app.sqlite"));
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  const user = account();
  const owner = user.login.owner;
  const service = openMemoryService(root);
  getSqlite()
    .prepare("INSERT INTO threads(id,user_id,title) VALUES('thread',?,'周报')")
    .run(owner);
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(memoryRoute);
  return { app, root, owner, user, service };
}

export async function closeMemoryRoutes(app: FastifyInstance, root: string) {
  await app.close();
  resetDatabaseClients();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  discardMemoryIndex();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
}

export function seedTurn(owner: number, service: MemoryService, content: string, overrides: Record<string, unknown> = {}) {
  const db = getSqlite(),
    runId = randomUUID(),
    assistant = randomUUID(),
    parent = randomUUID();
  const target = { threadId: "thread", runId, taskId: 6, callId: "a".repeat(64) };
  const { access, writeBarrier } = service.accessState(owner);
  const memoryScope = {
    userId: owner,
    audience: "desktop",
    access, writeBarrier,
    ...overrides,
  };
  const runtime = {
    durableCandidate: true,
    memoryScope,
    messages: [{ role: "user", content, id: parent }],
  };
  db.prepare(
    "INSERT INTO agent_runs(id,user_id,thread_id,goal_json,status,trace_id,assistant_parent_id,assistant_message_id,runtime_input_json) VALUES (?,?,'thread','{}','running',?,?,?,?)",
  ).run(runId, owner, runId, parent, assistant, JSON.stringify(runtime));
  db.prepare(
    "INSERT INTO messages(id,thread_id,role,content) VALUES (?,'thread','user',?)",
  ).run(parent, content);
  const parts = [
    {
      type: "data",
      name: "durable-activity",
      value: {
        kind: "tool",
        toolId: "memory",
        status: "completed",
        taskId: target.taskId,
        callId: target.callId,
        id: "tool:6",
        conversationId: 1,
      },
    },
  ];
  db.prepare(
    "INSERT INTO messages(id,thread_id,role,content,metadata,parts_json) VALUES(?,'thread','assistant','',?,?)",
  ).run(assistant, JSON.stringify({ agent: { runId } }), JSON.stringify(parts));
  return { parent, assistant, target };
}
