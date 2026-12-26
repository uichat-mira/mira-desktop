import assert from "node:assert/strict";
import fs from "node:fs";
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
import { managedMediaCleanupService } from "@/services/managed-media-cleanup.service.js";
import { logFilesService } from "@/services/log-files.service.js";
import { privateAgentWorkspaceService } from "@/services/agent-workspace.service.js";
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

test("DELETE /threads/history removes all user threads and keeps workspaces", async () => {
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
  const otherUser = userRepository.create({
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
  const workspace = threadService.createChatWorkspace({
    userId: user.id,
    name: "Keep me",
    rootPath:
      process.platform === "win32"
        ? "D:\\workspace\\keep-me"
        : "/workspace/keep-me",
  });
  const archived = threadService.createThread({
    userId: user.id,
    workspaceId: workspace.id,
  });
  threadService.createMessage(archived.id, user.id, {
    role: "user",
    content: "history",
    parts: [{ type: "text", text: "history" }],
  });
  threadService.archiveThread(archived.id, user.id);
  const active = threadService.createThread({ userId: user.id });
  const otherArchived = threadService.createThread({ userId: otherUser.id });
  threadService.archiveThread(otherArchived.id, otherUser.id);

  const mediaCleanupSpy = vi
    .spyOn(managedMediaCleanupService, "clear")
    .mockResolvedValue({
      attachments: { files: 1, bytes: 100 },
      generatedImages: { files: 1, bytes: 200 },
      generatedAudio: { files: 1, bytes: 300 },
      generatedVideos: { files: 0, bytes: 0 },
    });

  const response = await app.inject({
    method: "DELETE",
    url: "/threads/history",
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(response.statusCode, 200, response.body);
  const cleanupData = response.json() as {
    data: {
      deletedThreads: number;
      deletedMessages: number;
      failedThreads: number;
      failedAgentWorkspaces: number;
      clearedLogBytes: number;
      media: unknown;
    };
  };
  assert.deepEqual(
    {
      deletedThreads: cleanupData.data.deletedThreads,
      deletedMessages: cleanupData.data.deletedMessages,
      failedThreads: cleanupData.data.failedThreads,
      failedAgentWorkspaces: cleanupData.data.failedAgentWorkspaces,
    },
    { deletedThreads: 2, deletedMessages: 1, failedThreads: 0, failedAgentWorkspaces: 0 },
  );
  assert.equal(typeof cleanupData.data.clearedLogBytes, "number");
  assert.deepEqual(cleanupData.data.media, {
    attachments: { files: 1, bytes: 100 },
    generatedImages: { files: 1, bytes: 200 },
    generatedAudio: { files: 1, bytes: 300 },
    generatedVideos: { files: 0, bytes: 0 },
  });
  assert.equal(threadService.getThreadById(archived.id, user.id), null);
  assert.equal(threadService.getThreadById(active.id, user.id), null);
  assert.ok(threadService.getThreadById(otherArchived.id, otherUser.id));
  assert.equal(threadService.listChatWorkspaces(user.id).length, 1);

  mediaCleanupSpy.mockRestore();
  await app.close();
});

test("DELETE /threads/history returns private Agent workspace cleanup failures and still clears logs/media", async () => {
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
  const thread = threadService.createThread({ userId: user.id });
  const privateRoot = privateAgentWorkspaceService.ensure({ threadId: thread.id, userId: user.id });
  const logSpy = vi.spyOn(logFilesService, "clearLogs").mockResolvedValue({ directory: "test", clearedFiles: [] });
  const mediaSpy = vi.spyOn(managedMediaCleanupService, "clear").mockResolvedValue({
    attachments: { files: 0, bytes: 0 },
    generatedImages: { files: 0, bytes: 0 },
    generatedAudio: { files: 0, bytes: 0 },
    generatedVideos: { files: 0, bytes: 0 },
  });
  const rmSpy = vi.spyOn(fs, "rmSync").mockImplementation(() => {
    throw Object.assign(new Error("busy"), { code: "EBUSY" });
  });

  try {
    const response = await app.inject({
      method: "DELETE",
      url: "/threads/history",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().data, {
      deletedThreads: 0,
      deletedMessages: 0,
      failedThreads: 0,
      failedAgentWorkspaces: 1,
      clearedLogBytes: 0,
      media: {
        attachments: { files: 0, bytes: 0 },
        generatedImages: { files: 0, bytes: 0 },
        generatedAudio: { files: 0, bytes: 0 },
        generatedVideos: { files: 0, bytes: 0 },
      },
    });
    assert.ok(threadService.getThreadById(thread.id, user.id));
    assert.equal(fs.existsSync(privateRoot), true);
    assert.equal(logSpy.mock.calls.length, 1);
    assert.equal(mediaSpy.mock.calls.length, 1);
  } finally {
    rmSpy.mockRestore();
    logSpy.mockRestore();
    mediaSpy.mockRestore();
    privateAgentWorkspaceService.cleanup({ threadId: thread.id, userId: user.id });
    await app.close();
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
