import assert from "node:assert/strict";
import fs from "node:fs";
import { afterAll, test } from "vitest";
import Fastify from "fastify";
import { createLocalLoginAccessToken, initializeAuthDatabase } from "@/db/auth.db";
import { resetDatabaseClients } from "@/db/index.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { userRepository } from "@/db/repositories/index.js";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { getLoggerConfig } from "@/logger";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { sendRouteError } from "@/utils/route-errors.js";
import microappsRoute from "./index.js";

const testDbPath = createTimestampedTestArtifactPath(
  "db",
  "rag-demo-microapps-routes",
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

const createApp = async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(microappsRoute);
  return app;
};

const createToken = () => {
  const user = userRepository.create({
    username: `image-generation-user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });

  return createLocalLoginAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
};

test("retired image studio has no execution or configuration routes", async () => {
  const app = await createApp();
  try {
    const headers = {authorization: "Bearer " + createToken()};
    for (const suffix of ["", "/job", "/job/progress", "/job/events", "/job/artifacts/id/content"]) {
      const response = await app.inject({method: suffix ? "GET" : "POST", url: "/microapps/image-generation/generations" + suffix, headers});
      assert.equal(response.statusCode, 404);
    }
    for (const [method, url] of [
      ["GET", "/microapps/image-generation/readiness"],
      ["PUT", "/microapps/image-generation/enabled"],
      ["GET", "/microapps/provider-config/image_generation"],
      ["PUT", "/microapps/provider-config/image_generation"],
    ] as const) {
      assert.equal((await app.inject({ method, url, headers })).statusCode, 404);
    }
  } finally { await app.close(); }
});

test("retired ComfyUI routes are unavailable even to an authenticated caller", async () => {
  const app = await createApp();
  try {
    const headers = { authorization: "Bearer " + createToken() };
    for (const [method, path] of [
      ["GET", "connections"], ["POST", "connections"], ["PATCH", "connections/old"],
      ["POST", "connections/old/test"], ["GET", "flows"], ["POST", "flows"], ["PATCH", "flows/old"],
    ] as const) {
      const response = await app.inject({ method, url: "/microapps/image-generation/comfyui/" + path, headers });
      assert.equal(response.statusCode, 404, response.body);
    }
  } finally {
    await app.close();
  }
});

test("retired external expert endpoints are not registered", async () => {
  const app = await createApp();
  try {
    const headers = { authorization: "Bearer " + createToken() };
    for (const { method, url } of [
      { method: "GET", url: "/microapps/external-experts" },
      { method: "POST", url: "/microapps/external-experts" },
      { method: "POST", url: "/microapps/external-experts/legacy/connect" },
      { method: "POST", url: "/microapps/external-experts/legacy/consult" },
    ] as const) {
      const response = await app.inject({ method, url, headers });
      assert.equal(response.statusCode, 404, response.body);
    }
  } finally {
    await app.close();
  }
});

test("retired News Hub and Mail Center endpoints are not registered", async () => {
  const app = await createApp();
  for (const url of ["/microapps/news-hub/overview", "/microapps/news-hub/config", "/microapps/news-hub/feeds", "/microapps/mail-center/overview", "/microapps/mail-center/accounts/legacy/messages/legacy", "/microapps/codegraph/report"]) {
    const response = await app.inject({ method: "GET", url, headers: { authorization: "Bearer " + createToken() } });
    assert.equal(response.statusCode, 404, response.body);
  }
  await app.close();
});

test("retired speech paths cannot access speech settings or synthesize", async () => {
  const app = await createApp();
  const headers = { authorization: "Bearer " + createToken() };
  for (const url of ["/microapps/tts/overview", "/microapps/capabilities", "/microapps/tts/gpt-sovits/catalog"]) {
    assert.equal((await app.inject({ method: "GET", url, headers })).statusCode, 404);
  }
  assert.equal((await app.inject({ method: "POST", url: "/microapps/tts/syntheses", headers, payload: { text: "test" } })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/microapps/provider-config/tts", headers })).statusCode, 404);
  await app.close();
});

test("retired capture and knowledge routes are absent after login", async () => {
  const app = await createApp();
  try {
    const headers = { authorization: "Bearer " + createToken() };
    for (const [method, path] of [
      ["POST", "captures"],
      ["GET", "captures/c"],
      ["DELETE", "captures/c"],
      ["POST", "query"],
      ["POST", "rebuild"],
    ] as const) {
      const url = "/microapps/evolving-knowledge/" + path;
      assert.equal((await app.inject({ method, url, headers })).statusCode, 404);
    }
  } finally {
    await app.close();
  }
});

test("Skill catalog stays authenticated after retiring the Office workbench", async () => {
  const app = await createApp();
  try {
    const headers = { authorization: "Bearer " + createToken() };
    const url = "/skills/catalog";
    assert.equal((await app.inject({ method: "GET", url })).statusCode, 401);
    assert.equal((await app.inject({ method: "GET", url, headers })).statusCode, 200);
    for (const route of [
      "skills/catalog", "capability-pack/status", "runtime/status",
      "skills/import", "capability-pack/install", "inspect", "create", "skill-task",
      "document/verification-copy", "document/review-copy", "spreadsheet/verification-copy",
    ]) {
      const method = /\/(catalog|status)$/.test(route) ? "GET" : "POST";
      const response = await app.inject({ method, url: "/microapps/office-suite/" + route, headers });
      assert.equal(response.statusCode, 404, route);
    }
  } finally {
    await app.close();
  }
});
