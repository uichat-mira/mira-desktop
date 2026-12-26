import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterAll, test, vi } from "vitest";
import Fastify from "fastify";
import { initializeAuthDatabase, createLocalLoginAccessToken } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import {
  knowledgeBaseRepository,
  roleRepository,
  threadRepository,
  userRepository,
} from "@/db/repositories";
import threadRoute from "@/routes/thread/index.js";
import { getLoggerConfig } from "@/logger";
import { utilityModel } from "@/language-models/utility-model.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { threadService } from "@/services/thread.service.js";
import * as storageFiles from "@/services/storage-files.js";
import * as attachmentStorage from "@/services/attachment-storage.service.js";
import { registerStorageOwner } from "@/services/storage-expiry.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";

const testDbPath = createTimestampedTestArtifactPath("db", "rag-demo-thread-routes", ".sqlite");

process.env.DATABASE_URL = `file:${testDbPath}`;
resetDatabaseClients();

initializeAuthDatabase();
initializeModelConfigDatabase();
initializeKnowledgeBaseDatabase();
initializeRoleDatabase();
initializeThreadDatabase();

afterAll(() => {
  resetDatabaseClients();
  try {
    fs.rmSync(testDbPath, { force: true });
  } catch {
    // ignore cleanup failure on Windows file locking
  }
});

const createHistoryUser = () =>
  userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });

const historyHeaders = (user: ReturnType<typeof createHistoryUser>) => ({
  authorization: `Bearer ${createLocalLoginAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  })}`,
});

test("temporary threads and their messages stay local even with a known thread ID", async () => {
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async request => {
    if (request.headers["x-test-remote"]) Object.assign(request, { remoteDevice: { id: "paired" } });
    if (request.headers["x-test-cloud"]) Object.assign(request, { cloudRemoteCaller: { id: "cloud" } });
  });
  await app.register(threadRoute);
  try {
    const headers = historyHeaders(createHistoryUser());
    const create = { method: "POST" as const, url: "/threads", payload: { temporary: true } };
    const response = await app.inject({ ...create, headers });
    assert.equal(response.statusCode, 200, response.body);
    const { id, temporary } = response.json().data;
    assert.equal(temporary, true);
    const url = `/threads/${id}`;
    assert.equal((await app.inject({ url, headers })).json().data.temporary, true);
    for (const caller of ["x-test-remote", "x-test-cloud"]) {
      const remote = { ...headers, [caller]: "1" };
      assert.equal((await app.inject({ ...create, headers: remote })).statusCode, 403);
      for (const suffix of ["", "/messages"])
        assert.equal((await app.inject({ url: url + suffix, headers: remote })).statusCode, 404);
    }
  } finally {
    await app.close();
  }
});

test("GET /threads/:id pages history in canonical order with whole-thread stats", async () => {
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  const user = createHistoryUser();
  const headers = historyHeaders(user);
  app.addHook("preHandler", async (request) => {
    if (request.headers["x-test-remote"]) {
      request.remoteDevice = {
        id: "test-device",
        userId: user.id,
        name: "test",
        platform: "android",
        publicKey: null,
        tokenHash: "hash",
        permissions: ["threads:read"],
        createdAt: "2026-08-01T00:00:00.000Z",
        lastSeenAt: null,
      };
    }
  });
  await app.register(threadRoute);
  const thread = threadService.createThread({ userId: user.id });
  const read = async (query: string, remote = false) => {
    const response = await app.inject({
      method: "GET",
      url: `/threads/${thread.id}${query}`,
      headers: remote ? { ...headers, "x-test-remote": "1" } : headers,
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().data;
  };

  try {
    const empty = await read("?limit=500");
    assert.deepEqual(empty.messages, []);
    assert.deepEqual(empty.historyPage, { previousMessageId: null });

    // Deliberately disagree with both lexical ID order and insertion order.
    const insert = getSqlite().prepare(
      "INSERT INTO messages(id, thread_id, role, content, parts_json, created_at) VALUES (?, ?, 'assistant', ?, ?, ?)",
    );
    const entries = [
      ["z", "02"],
      ["k", "01"],
      ["a", "02"],
      ["y", "02"],
      ["b", "02"],
    ] as const;
    for (const [id, day] of entries) {
      const parts = [
        { type: "text", text: id },
        { type: "data", name: "durable-activity", value: { kind: "model_thinking" } },
      ];
      insert.run(id, thread.id, id, JSON.stringify(parts), `2026-08-${day}T00:00:00.000Z`);
    }

    const full = await read("");
    assert.equal("historyPage" in full, false);
    assert.deepEqual(full.messages.map(({ id }: { id: string }) => id), ["k", "z", "a", "y", "b"]);
    assert.equal(full.messages[4].parts.length, 2);
    const remoteFull = await read("", true);
    assert.equal("historyPage" in remoteFull, false);
    assert.equal(remoteFull.messages.length, 5);
    assert.equal(remoteFull.messages[4].parts.length, 1);
    const latest = await read("?limit=2");
    const middle = await read("?limit=2&beforeMessageId=y");
    const oldest = await read("?limit=2&beforeMessageId=z");
    assert.deepEqual(latest.historyPage, { previousMessageId: "a" });
    assert.deepEqual(middle.historyPage, { previousMessageId: "k" });
    assert.deepEqual(oldest.historyPage, { previousMessageId: null });
    assert.deepEqual(latest.messages, full.messages.slice(3));
    assert.deepEqual(middle.messages, full.messages.slice(1, 3));
    assert.deepEqual(oldest.messages, full.messages.slice(0, 1));
    const pastStart = await read("?limit=1&beforeMessageId=k");
    assert.deepEqual(pastStart.messages, []);
    assert.deepEqual(pastStart.historyPage, { previousMessageId: null });
    for (const page of [latest, middle, oldest, pastStart]) {
      assert.equal(page.messageCount, 5);
      assert.equal(page.lastMessage, "b");
    }
    const remote = await read("?limit=1", true);
    assert.deepEqual(remote.messages[0].parts, [{ type: "text", text: "b" }]);
  } finally {
    await app.close();
  }
});

test("GET /threads/:id bounds history body size without a full detail read", async () => {
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);
  const user = createHistoryUser();
  const headers = historyHeaders(user);
  const { id } = threadService.createThread({ userId: user.id });
  const sqlite = getSqlite();
  const insert = sqlite.prepare(
    "INSERT INTO messages(id, thread_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)",
  );
  const content = "x".repeat(1024);
  sqlite.transaction(() => {
    for (let i = 0; i < 1000; i++) {
      insert.run(`msg-${i}`, id, content, "2026-12-01T00:00:00.000Z");
    }
  })();

  const fullRead = vi.spyOn(threadRepository, "findByIdWithMessages");
  try {
    const url = `/threads/${id}`;
    const page = await app.inject({ method: "GET", url: `${url}?limit=60`, headers });
    assert.equal(page.statusCode, 200);
    assert.equal(fullRead.mock.calls.length, 0);
    const data = page.json().data;
    assert.equal(data.messageCount, 1000);
    assert.equal(data.messages.length, 60);
    assert.equal(data.historyPage.previousMessageId, "msg-939");
    assert.equal(data.lastMessage, "x".repeat(50) + "...");

    const full = await app.inject({ method: "GET", url, headers });
    assert.equal(full.statusCode, 200);
    assert.equal(full.json().data.messages.length, 1000);
    assert.ok(page.rawPayload.byteLength < full.rawPayload.byteLength / 10);
  } finally {
    fullRead.mockRestore();
    await app.close();
  }
});

test("GET /threads/:id validates history options and scopes thread and cursor to owner", async () => {
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);
  const user = createHistoryUser();
  const headers = historyHeaders(user);
  const thread = threadService.createThread({ userId: user.id });
  const sibling = threadService.createThread({ userId: user.id });
  const foreign = threadService.createThread({ userId: createHistoryUser().id });
  const get = (query: string, id = thread.id) =>
    app.inject({ method: "GET", url: `/threads/${id}?${query}`, headers });

  try {
    for (const query of [
      "limit=0",
      "limit=501",
      "limit=1.5",
      "limit=bad",
      "beforeMessageId=x",
      "limit=1&beforeMessageId=",
    ]) {
      assert.equal((await get(query)).statusCode, 400, query);
    }
    const anonymous = await app.inject(`/threads/${thread.id}?limit=1`);
    assert.equal(anonymous.statusCode, 401);
    assert.equal((await get("limit=1", foreign.id)).statusCode, 404);
    const missing = await get("limit=1&beforeMessageId=missing");
    assert.equal(missing.statusCode, 404);
    const insert = getSqlite().prepare(
      "INSERT INTO messages(id, thread_id, role, content) VALUES (?, ?, 'user', 'private')",
    );
    for (const { id } of [sibling, foreign]) {
      const cursor = crypto.randomUUID();
      insert.run(cursor, id);
      const response = await get(`limit=1&beforeMessageId=${cursor}`);
      assert.equal(response.statusCode, 404);
      assert.equal(response.json().message, missing.json().message);
    }
  } finally {
    await app.close();
  }
});

test("PATCH /threads/:id returns 200 when unbinding knowledgeBaseId to null", async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);

  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const knowledgeBase = knowledgeBaseRepository.create({
    name: `KB-${crypto.randomUUID()}`,
    description: "",
    status: "active",
    chunkingConfigJson: "{}",
    metadataJson: "{}",
  });
  const thread = threadService.createThread({
    userId: user.id,
  });
  (await import("@/db")).getSqlite().prepare("UPDATE threads SET knowledge_base_id=? WHERE id=?").run(knowledgeBase.id,thread.id);

  const response = await app.inject({
    method: "PATCH",
    url: `/threads/${thread.id}`,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload: {
      knowledgeBaseId: null,
    },
  });

  assert.equal(response.statusCode, 200, response.body);

  const body = response.json() as {
    success: boolean;
    data: {
      id: string;
      knowledgeBaseId: string | null;
    };
  };

  assert.equal(body.success, true);
  assert.equal(body.data.id, thread.id);
  assert.equal(body.data.knowledgeBaseId, null);

  await app.close();
});

test("thread create and patch preserve image authorization without exposing the retired speech switch", async () => {
  const app = Fastify({ logger: getLoggerConfig(), serializerOpts: { encoding: "utf8" } });
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken({ id: user.id, username: user.username, role: user.role });
  const created = await app.inject({
    method: "POST",
    url: "/threads",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    payload: { ttsEnabled: true, imageEnabled: true },
  });
  assert.equal(created.statusCode, 200, created.body);
  const createdThread = created.json().data as { id: string; imageEnabled: boolean };
  assert.ok(!("ttsEnabled" in createdThread));
  assert.equal(createdThread.imageEnabled, true);
  const legacyAttach = await app.inject({
    method: "POST",
    url: "/threads/" + createdThread.id + "/media",
    headers: { authorization: "Bearer " + token },
    payload: { messageId: "m", taskId: "old", mediaType: "image", absolutePath: "/old.png", mimeType: "image/png" },
  });
  assert.equal(legacyAttach.statusCode, 400);

  const updated = await app.inject({
    method: "PATCH",
    url: `/threads/${createdThread.id}`,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    payload: { ttsEnabled: false, imageEnabled: false },
  });
  assert.equal(updated.statusCode, 200, updated.body);
  assert.ok(!("ttsEnabled" in updated.json().data));
  assert.equal(updated.json().data.imageEnabled, false);
  await app.close();
});

async function cleanupFixture(logRequests = false) {
  const base = fs.mkdtempSync(createTimestampedTestArtifactPath("storage", "routes"));
  const roots = {
    attachment: path.join(base, "attachments"), image: path.join(base, "images"),
    audio: path.join(base, "tts"), private: path.join(base, "private"), log: path.join(base, "logs"),
  };
  for (const dir of Object.values(roots)) fs.mkdirSync(dir);
  const log = path.join(roots.log, "server.log");
  fs.writeFileSync(log, "diagnostic");
  const dirs = vi.spyOn(storageFiles, "storageRoots").mockReturnValue(roots);
  const logs = vi.spyOn(storageFiles, "logFiles").mockReturnValue([log]);
  const uploads = vi.spyOn(attachmentStorage, "attachmentStorageRoot", "get").mockReturnValue(roots.attachment);
  const user = createHistoryUser();
  const headers = historyHeaders(user);
  const app = Fastify({
    logger: logRequests ? { level: "info", stream: { write: (line: string) => fs.appendFileSync(log, line) } } : false,
  });
  app.setErrorHandler(sendRouteError);
  app.addHook("preHandler", async request => {
    if (request.headers["x-test-remote"]) Object.assign(request, { remoteDevice: { id: "paired" } });
    if (request.headers["x-test-cloud"]) Object.assign(request, { cloudRemoteCaller: { id: "cloud" } });
  });
  await app.register(threadRoute);
  const post = async (
    endpoint: "preview" | "execute", payload: Record<string, unknown>, expected = 200,
    auth: Record<string, string> = headers,
  ) => {
    const response = await app.inject({ method: "POST", url: "/threads/cleanup/" + endpoint, headers: auth, payload });
    assert.equal(response.statusCode, expected, response.body);
    assert.ok(!response.body.includes(base));
    return response.json().data;
  };
  return {
    app, base, roots, log, user, headers, post,
    async close() {
      await app.close();
      uploads.mockRestore();
      logs.mockRestore();
      dirs.mockRestore();
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

test("log preview and confirmation do not invalidate their own file snapshot", async () => {
  const { post, log, close } = await cleanupFixture(true);
  try {
    const preview = await post("preview", { categories: ["logs"], olderThanDays: 30 });
    assert.equal(preview.estimatedBytes, 10);
    const result = await post("execute", { token: preview.token });
    assert.equal(result.releasedBytes, 10);
    assert.equal(fs.statSync(log).size, 0);
  } finally {
    await close();
  }
});

test("cleanup requires a local single-use confirmation bound to the preview owner and selection", async () => {
  const { app, user, headers, post, log, close } = await cleanupFixture();
  try {
    const thread = threadService.createThread({ userId: user.id });
    const selection = { categories: ["history"], olderThanDays: 0 };
    await post("preview", { ...selection, olderThanDays: 7 }, 400);
    await post("preview", { ...selection, categories: ["media", "media"] }, 400);
    await post("preview", { ...selection, path: "forbidden" }, 400);
    await post("preview", selection, 401, {});
    const empty = await post("preview", { categories: ["history"], olderThanDays: 30 });
    assert.equal(empty.selectedCount, 0);
    await post("execute", { token: empty.token }, 409);
    const { token } = await post("preview", selection);
    const legacy = await app.inject({ method: "DELETE", url: "/threads/history", headers });
    assert.equal(legacy.statusCode, 410);
    for (const edge of ["x-test-remote", "x-test-cloud"]) {
      const remote = { ...headers, [edge]: "1" };
      await post("preview", selection, 403, remote);
      await post("execute", { token }, 403, remote);
    }
    await post("execute", { token }, 409, historyHeaders(createHistoryUser()));
    await post("execute", { token, categories: ["logs"] }, 400);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    try {
      await post("execute", { token }, 409);
    } finally {
      clock.mockRestore();
    }
    assert.ok(threadService.getThreadById(thread.id, user.id));
    const fresh = await post("preview", selection);
    const added = threadService.createThread({ userId: user.id });
    const result = await post("execute", { token: fresh.token });
    assert.equal(result.deletedThreads, 1);
    assert.equal(threadService.getThreadById(thread.id, user.id), null);
    assert.ok(threadService.getThreadById(added.id, user.id));
    await post("execute", { token: fresh.token }, 409);
    assert.equal(fs.readFileSync(log, "utf8"), "diagnostic");
  } finally {
    await close();
  }
});

test("cleanup keeps other accounts, shared uploads, workspaces, unselected logs and protected history", async () => {
  const { user, roots, log, base, post, close } = await cleanupFixture();
  try {
    const other = createHistoryUser();
    const workspaceRoot = path.join(base, "workspace");
    fs.mkdirSync(workspaceRoot);
    const source = path.join(workspaceRoot, "source.txt");
    fs.writeFileSync(source, "original");
    const workspace = threadService.createChatWorkspace({ userId: user.id, name: "Keep me", rootPath: workspaceRoot });
    const archived = threadService.createThread({ userId: user.id, workspaceId: workspace.id });
    const foreign = threadService.createThread({ userId: other.id });
    const active = threadService.createThread({ userId: user.id });
    const busy = threadService.createThread({ userId: user.id });
    getSqlite().prepare(`INSERT INTO agent_runs(thread_id,user_id,status,goal_json,trace_id)
      VALUES (?,?,'waiting_approval','{}','guard')`).run(busy.id, user.id);
    const name = crypto.randomUUID() + ".txt";
    const shared = path.join(roots.attachment, name);
    fs.writeFileSync(shared, "shared");
    await registerStorageOwner(user.id, "attachment", name);
    for (const id of [archived.id, foreign.id]) {
      const parts = [{ type: "file", filename: "input.txt", data: "/attachments/" + name, mimeType: "text/plain" }];
      getSqlite().prepare("INSERT INTO messages(thread_id,role,content,parts_json) VALUES (?,'user','',?)")
        .run(id, JSON.stringify(parts));
    }
    threadService.archiveThread(archived.id, user.id);
    threadService.archiveThread(foreign.id, other.id);
    const view = await post("preview", { categories: ["history","archived"], olderThanDays: 0 });
    assert.equal(view.selectedCount, 2);
    assert.equal(view.categories.history.protectedCount, 1);
    assert.equal(view.categories.archived.count, 1);
    assert.equal(view.estimatedBytes, 0);
    assert.ok(threadService.getThreadById(archived.id, user.id));
    assert.equal(fs.readFileSync(shared, "utf8"), "shared");
    const result = await post("execute", { token: view.token });
    assert.deepEqual(result, {
      cleaned: 2, skipped: 0, failed: 0, releasedBytes: 0, deletedThreads: 2, deletedMessages: 1,
    });
    assert.equal(threadService.getThreadById(archived.id, user.id), null);
    assert.equal(threadService.getThreadById(active.id, user.id), null);
    assert.ok(threadService.getThreadById(foreign.id, other.id));
    assert.ok(threadService.getThreadById(busy.id, user.id));
    assert.equal(threadService.listChatWorkspaces(user.id)[0].id, workspace.id);
    assert.equal(fs.readFileSync(source, "utf8"), "original");
    assert.equal(fs.readFileSync(shared, "utf8"), "shared");
    assert.equal(fs.readFileSync(log, "utf8"), "diagnostic");
  } finally {
    await close();
  }
});

test("a busy private file yields a retry scoped to the remaining file, without clearing logs", async () => {
  const { user, roots, log, post, close } = await cleanupFixture();
  try {
    const thread = threadService.createThread({ userId: user.id });
    const dir = storageFiles.privateDirectory(roots, user.id, thread.id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "busy");
    fs.writeFileSync(file, "pending");
    const view = await post("preview", { categories: ["history"], olderThanDays: 0 });
    assert.equal(view.estimatedBytes, 7);
    const unlink = fs.unlinkSync;
    const busy = vi.spyOn(fs, "unlinkSync").mockImplementation(target => {
      if (target === file) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      unlink(target);
    });
    const result = await post("execute", { token: view.token }).finally(() => busy.mockRestore());
    assert.equal(result.failed, 1);
    assert.equal(result.deletedThreads, 1);
    assert.equal(result.releasedBytes, 0);
    assert.equal(fs.readFileSync(file, "utf8"), "pending");
    assert.equal(fs.readFileSync(log, "utf8"), "diagnostic");
    const later = threadService.createThread({ userId: user.id });
    await post("execute", { token: result.retryToken }, 409);
    const retry = await post("preview", { retryToken: result.retryToken });
    assert.equal(retry.selectedCount, 1);
    const retried = await post("execute", { token: retry.token });
    assert.equal(retried.failed, 0);
    assert.equal(retried.deletedThreads, 0);
    assert.equal(retried.releasedBytes, 7);
    assert.equal(fs.existsSync(dir), false);
    assert.ok(threadService.getThreadById(later.id, user.id));
    assert.equal(fs.readFileSync(log, "utf8"), "diagnostic");
  } finally {
    await close();
  }
});

test("PATCH /threads/:id persists roleId and allows clearing it", async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);

  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const role = roleRepository.create({
    userId: user.id,
    name: "Programmer",
    summary: "Writes and verifies code carefully",
    avatarId: "pilot-helper",
    status: "active",
    tagsJson: "[]",
    promptJson: JSON.stringify({
      description: "A programmer role",
      worldview: "",
      persona: "",
      scenario: "",
      exampleDialogues: "",
      style: "",
      constraints: "",
    }),
  });
  const token = createLocalLoginAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const thread = threadService.createThread({
    userId: user.id,
  });

  const bindResponse = await app.inject({
    method: "PATCH",
    url: `/threads/${thread.id}`,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload: {
      roleId: role.id,
    },
  });
  assert.equal(bindResponse.statusCode, 200, bindResponse.body);
  assert.equal(
    (bindResponse.json() as { data: { roleId: string | null } }).data.roleId,
    role.id,
  );

  const clearResponse = await app.inject({
    method: "PATCH",
    url: `/threads/${thread.id}`,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload: {
      roleId: null,
    },
  });
  assert.equal(clearResponse.statusCode, 200, clearResponse.body);
  assert.equal(
    (clearResponse.json() as { data: { roleId: string | null } }).data.roleId,
    null,
  );

  await app.close();
});

test("POST /threads/:id/messages accepts pure image message parts with empty content", async () => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);

  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const thread = threadService.createThread({
    userId: user.id,
  });

  const response = await app.inject({
    method: "POST",
    url: `/threads/${thread.id}/messages`,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload: {
      role: "user",
      content: "",
      parts: [
        {
          type: "image",
          image: "/attachments/thread-only.webp",
          filename: "thread-only.webp",
          fileId: "thread-image-1",
          mediaType: "image/webp",
        },
      ],
    },
  });

  assert.equal(response.statusCode, 200, response.body);

  const body = response.json() as {
    success: boolean;
    data: {
      id: string;
      content: string;
      parts: Array<{ type: string }>;
    };
  };

  assert.equal(body.success, true);
  assert.equal(body.data.content, "");
  assert.equal(body.data.parts.length, 1);
  assert.equal(body.data.parts[0]?.type, "image");

  await app.close();
});

test("POST /threads/:id/context-summary generates and persists thread context summary", async () => {
  const generateSpy = vi
    .spyOn(utilityModel, "generateText")
    .mockResolvedValue("用户偏好简洁回答；当前正在继续后端改造。");
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);

  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
  const thread = threadService.createThread({
    userId: user.id,
  });
  threadService.createMessage(thread.id, user.id, {
    role: "user",
    content: "请以后回答更简洁一些",
    parts: [{ type: "text", text: "请以后回答更简洁一些" }],
  });

  const response = await app.inject({
    method: "POST",
    url: `/threads/${thread.id}/context-summary`,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload: {},
  });

  assert.equal(response.statusCode, 200, response.body);

  const body = response.json() as {
    success: boolean;
    data: {
      contextSummary: string | null;
      contextSummaryUpdatedAt: string | null;
    };
  };

  assert.equal(body.success, true);
  assert.equal(
    body.data.contextSummary,
    "用户偏好简洁回答；当前正在继续后端改造。",
  );
  assert.ok(body.data.contextSummaryUpdatedAt);
  assert.equal(generateSpy.mock.calls.length, 1);

  await app.close();
});

test("G09-D upgrades an existing thread table and retains unrelated data",async()=>{
  const {getSqlite}=await import("@/db");
  const db=getSqlite();
  const user=userRepository.create({username:"strength-migration-"+crypto.randomUUID(),passwordHash:"hash",role:"user",isActive:true});
  const thread=threadService.createThread({userId:user.id,title:"Legacy thread"});
  db.exec("ALTER TABLE threads DROP COLUMN agent_execution_strength");
  db.exec("ALTER TABLE threads DROP COLUMN tool_approval_threshold");
  initializeThreadDatabase();
  const migrated=threadService.getThreadById(thread.id,user.id);
  assert.equal(migrated?.title,"Legacy thread");assert.equal(migrated?.agentExecutionStrength,null);
  assert.equal(migrated?.toolApprovalThreshold,null);
  threadService.updateThread(thread.id,user.id,{agentExecutionStrength:"high",toolApprovalThreshold:"medium"});
  initializeThreadDatabase();
  assert.equal(threadService.getThreadById(thread.id,user.id)?.agentExecutionStrength,"high");
  assert.equal(threadService.getThreadById(thread.id,user.id)?.toolApprovalThreshold,"medium");
  assert.throws(()=>db.prepare("UPDATE threads SET agent_execution_strength=? WHERE id=?").run("invalid",thread.id),/CHECK/);
});

test("a retry cannot truncate a running Durable reply before chat admission", async () => {
  const { agentRunRepository } = await import("@/db/repositories/agent-run.repository");
  const { createAgentGoal } = await import("@/agent/run-goal");
  const { DEFAULT_NATIVE_EXECUTION } = await import("@/agent/execution-settings");
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);
  const user = userRepository.create({username: crypto.randomUUID(), passwordHash: "hash", role: "user", isActive: true});
  const token = createLocalLoginAccessToken({id: user.id, username: user.username, role: user.role});
  const thread = threadService.createThread({userId: user.id});
  const parent = threadService.createMessage(thread.id, user.id, {role:"user",content:"Question",parts:[{type:"text",text:"Question"}]});
  const assistant = threadService.createMessage(thread.id, user.id, {role:"assistant",parentId:parent.id,content:"Working",parts:[{type:"text",text:"Working"}]});
  const run = agentRunRepository.create({threadId:thread.id,userId:user.id,goal:createAgentGoal("Question"),
    assistantMessageId:assistant.id,assistantParentId:parent.id,
    runtimeInput:{messages:[{role:"user",content:"Question"}],durableCandidate:true,nativeExecution:DEFAULT_NATIVE_EXECUTION}});
  agentRunRepository.update(run.id,{status:"running"});
  try {
    const response = await app.inject({method:"POST",url:"/threads/"+thread.id+"/messages",
      headers:{authorization:"Bearer "+token},payload:{role:"user",id:parent.id,content:"Question?",parts:[{type:"text",text:"Question?"}],parentId:null}});
    assert.equal(response.statusCode,409);
    assert.deepEqual(threadService.getMessages(thread.id,user.id).map(m=>m.content),["Question","Working"]);
  } finally { await app.close(); }
});
