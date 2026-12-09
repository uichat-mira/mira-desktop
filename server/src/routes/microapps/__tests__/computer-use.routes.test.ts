import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import { afterAll, test } from "vitest";
import Fastify from "fastify";
import { createAccessToken, initializeAuthDatabase } from "@/db/auth.db";
import { resetDatabaseClients } from "@/db/index.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { userRepository } from "@/db/repositories/index.js";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { getLoggerConfig } from "@/logger";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { sendRouteError } from "@/utils/route-errors.js";
import type { TtsService } from "@/microapps/tts/index.js";
import microappsRoute, {
  type ComfyUiStudioRouteService,
  type ImageGenerationRouteService,
} from "../index.js";

const testDbPath = createTimestampedTestArtifactPath(
  "db",
  "rag-demo-computer-use-routes",
  ".sqlite",
);

process.env.DATABASE_URL = `file:${testDbPath}`;
resetDatabaseClients();

initializeAuthDatabase();
initializeModelConfigDatabase();
initializeKnowledgeBaseDatabase();
initializeThreadDatabase();
initializeRoleDatabase();

afterAll(() => {
  resetDatabaseClients();
  try {
    fs.rmSync(testDbPath, { force: true });
  } catch {
    // ignore cleanup failure on Windows file locking
  }
});

const imageGenerationService: ImageGenerationRouteService = {
  async createGeneration() {
    throw new Error("not used in computer use route tests");
  },
  async getGeneration() {
    throw new Error("not used in computer use route tests");
  },
};

const ttsService = {
  async getOverview() {
    return { providers: [], recentJobs: [] };
  },
  getProvider() {
    return null;
  },
} as unknown as TtsService;

const createApp = async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(microappsRoute, {
    imageGenerationService,
    comfyUiStudioService: {} as ComfyUiStudioRouteService,
    ttsService,
  });
  return app;
};

const createToken = () => {
  const user = userRepository.create({
    username: `computer-use-user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });

  return createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
};

test("retired Manual Debug debugger session routes are not registered", async () => {
  const app = await createApp();
  const token = createToken();

  const retiredRequests = [
    { method: "GET" as const, url: "/microapps/computer-use/runtime" },
    { method: "POST" as const, url: "/microapps/computer-use/runtime/install", payload: {} },
    { method: "GET" as const, url: "/microapps/computer-use/debugger/status" },
    { method: "POST" as const, url: "/microapps/computer-use/sessions", payload: {} },
    { method: "GET" as const, url: "/microapps/computer-use/sessions/session-1" },
    { method: "POST" as const, url: "/microapps/computer-use/sessions/session-1/observe" },
    { method: "POST" as const, url: "/microapps/computer-use/sessions/session-1/action", payload: {} },
    { method: "POST" as const, url: "/microapps/computer-use/sessions/session-1/assert", payload: {} },
    { method: "POST" as const, url: "/microapps/computer-use/sessions/session-1/approval", payload: { invocationId: "invocation-1" } },
    { method: "POST" as const, url: "/microapps/computer-use/sessions/session-1/approval/reject", payload: { invocationId: "invocation-1" } },
    { method: "GET" as const, url: "/microapps/computer-use/sessions/session-1/artifacts/artifact-1/content" },
    { method: "POST" as const, url: "/microapps/computer-use/sessions/session-1/stop" },
  ];

  for (const request of retiredRequests) {
    const response = await app.inject({
      method: request.method,
      url: request.url,
      headers: {
        authorization: `Bearer ${token}`,
        ...(request.payload ? { "content-type": "application/json" } : {}),
      },
      payload: request.payload,
    });
    assert.equal(response.statusCode, 404, `${request.method} ${request.url}: ${response.body}`);
  }

  await app.close();
});

test("retired dedicated computer use task/model routes are not registered", async () => {
  const app = await createApp();
  const token = createToken();

  const retiredRequests = [
    { method: "POST" as const, url: "/microapps/computer-use/tasks", payload: { goal: "Open example.com" } },
    { method: "GET" as const, url: "/microapps/computer-use/tasks/task-1" },
    { method: "POST" as const, url: "/microapps/computer-use/tasks/task-1/start" },
    { method: "POST" as const, url: "/microapps/computer-use/tasks/task-1/approval", payload: { approvalId: "approval-1", decision: "approved" } },
    { method: "POST" as const, url: "/microapps/computer-use/tasks/task-1/cancel", payload: { reason: "done" } },
  ];

  for (const request of retiredRequests) {
    const response = await app.inject({
      method: request.method,
      url: request.url,
      headers: {
        authorization: `Bearer ${token}`,
        ...(request.payload ? { "content-type": "application/json" } : {}),
      },
      payload: request.payload,
    });
    assert.equal(response.statusCode, 404, `${request.method} ${request.url}: ${response.body}`);
  }

  await app.close();
});
