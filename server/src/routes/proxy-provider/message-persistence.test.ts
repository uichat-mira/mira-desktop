import assert from "node:assert/strict";
import fs from "node:fs";
import { afterAll, test, vi } from "vitest";
import {
  initializeAuthDatabase,
} from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories";
import { threadService } from "@/services/thread.service.js";
import {
  persistVisibleUserMessage,
} from "./message-persistence.js";
import { generateFirstTurnTitle, generateThreadTitleFromQuestion, getFallbackThreadTitle, getUserTitleSeed, shouldGenerateTitle } from "@/services/thread-title.service.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";

const testDbPath = createTimestampedTestArtifactPath(
  "db",
  "message-persistence",
  ".sqlite",
);

process.env.DATABASE_URL = `file:${testDbPath}`;

initializeAuthDatabase();
initializeModelConfigDatabase();
initializeKnowledgeBaseDatabase();
initializeRoleDatabase();
initializeThreadDatabase();

afterAll(() => {
  for (const suffix of ["", "-shm", "-wal"]) {
    try {
      fs.rmSync(`${testDbPath}${suffix}`, { force: true });
    } catch {
      // Ignore Windows file locking during test teardown.
    }
  }
});

test.each([
  [{type: "image", image: "data:image/png;base64,AAAA"}],
  [{type: "text", text: "question"}, {type: "image", image: "data:image/png;base64,AAAA"}],
  [{type: "file", filename: "example.txt", data: "data:text/plain;base64,QQ==", mimeType: "text/plain"}],
] as const)("persists canonical parts with root lineage for %j", (...parts) => {
  const user = userRepository.create({
    username: crypto.randomUUID(), passwordHash: "hash", role: "user", isActive: true,
  });
  const thread = threadService.createThread({userId: user.id});
  const id = crypto.randomUUID();
  persistVisibleUserMessage({
    threadId: thread.id, userId: user.id, userMessageId: id,
    messages: [{id, role: "user", content: "", parts: [...parts]}],
  });
  const stored = threadService.getMessageById(id, user.id);
  assert.deepEqual(stored?.metadata, {lineage: {parentId: null}});
  assert.deepEqual(stored?.parts, parts);
});

test("persistVisibleUserMessage persists latest user message and parent lineage", () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
  });
  const seed = threadService.createMessage(thread.id, user.id, {
    id: `seed-${crypto.randomUUID()}`,
    role: "assistant",
    content: "seed",
    parts: [{ type: "text", text: "seed" }],
  });

  const userMessageId = crypto.randomUUID();
  persistVisibleUserMessage({
    threadId: thread.id,
    userId: user.id,
    userMessageId,
    messages: [
      {
        id: seed.id,
        role: "assistant",
        content: "seed",
        parts: [{ type: "text", text: "seed" }],
      },
      {
        id: `user-${crypto.randomUUID()}`,
        role: "user",
        content: "hello lineage",
        parts: [{ type: "text", text: "hello lineage" }],
      },
    ],
  });

  const persistedMessage = threadService.getThreadById(thread.id, user.id)?.messages.at(-1);
  assert.equal(persistedMessage?.id, userMessageId);
  assert.equal(persistedMessage?.role, "user");
  assert.deepEqual(persistedMessage?.metadata, {
    lineage: {
      parentId: seed.id,
    },
  });
});

test("persistVisibleUserMessage rejects missing user content", () => {
  const user = userRepository.create({
    username: `user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const thread = threadService.createThread({
    userId: user.id,
  });

  assert.throws(
    () =>
      persistVisibleUserMessage({
        threadId: thread.id,
        userId: user.id,
        userMessageId: crypto.randomUUID(),
        messages: [],
      }),
    /Latest user message is missing/,
  );
});

test("shouldGenerateTitle and generateThreadTitleFromQuestion clean and trim model output", async () => {
  assert.equal(shouldGenerateTitle(undefined), true);
  assert.equal(shouldGenerateTitle("  新对话  "), true);
  assert.equal(shouldGenerateTitle("已有标题"), false);

  const title = await generateThreadTitleFromQuestion({
    question: "问",
    generateText: async () => '  "标题"  继续',
  });

  assert.equal(title, '标题"  继续');
});

test("getUserTitleSeed falls back to image and file labels when text is empty", () => {
  assert.equal(
    getUserTitleSeed({
      role: "user",
      content: "",
      parts: [
        {
          type: "image",
          image: "/attachments/photo.webp",
          filename: "photo.webp",
          mediaType: "image/webp",
        },
        {
          type: "file",
          filename: "report.pdf",
          data: "/attachments/report.pdf",
          mimeType: "application/pdf",
        },
      ],
    }),
    "[图片: photo.webp]\n[文件: report.pdf]",
  );
});

test("getFallbackThreadTitle prefers the user's first sentence", () => {
  assert.equal(
    getFallbackThreadTitle("第一句。第二句继续解释"),
    "第一句。",
  );
  assert.equal(
    getFallbackThreadTitle("   "),
    "新对话",
  );
  assert.equal(
    getFallbackThreadTitle("[图片: title-only.webp]"),
    "[图片: title-only.webp]",
  );
});

test("SMOKE-02 preserves a manual title written during the LLM request", async () => {
  const { utilityModel } = await import("@/language-models/utility-model.js");
  const user = userRepository.create({ username: "title-race-" + Date.now(), passwordHash: "hash", role: "user", isActive: true });
  const thread = threadService.createThread({ userId: user.id, title: "新对话" });
  const first = threadService.createMessage(thread.id, user.id, { role: "user", content: "问题", parts: [{ type: "text", text: "问题" }] });
  let resolveTitle!: (value: string) => void;
  const model = vi.spyOn(utilityModel, "generateText").mockImplementation(
    async () => new Promise<string>(resolve => { resolveTitle = resolve; }),
  );
  try {
    const pending = generateFirstTurnTitle({ threadId: thread.id, userId: user.id, userMessageId: first.id });
    const duplicate = generateFirstTurnTitle({ threadId: thread.id, userId: user.id, userMessageId: first.id });
    assert.equal(duplicate, pending);
    assert.equal(model.mock.calls.length, 1);
    assert.equal(model.mock.calls[0]?.[0], user.id);
    threadService.updateThread(thread.id, user.id, { title: "手动命名" });
    resolveTitle("自动命名");
    await Promise.all([pending, duplicate]);
    assert.equal(threadService.getThreadSummaryById(thread.id, user.id)?.title, "手动命名");
    await generateFirstTurnTitle({ threadId: thread.id, userId: user.id, userMessageId: first.id });
    assert.equal(model.mock.calls.length, 1);
  } finally {
    model.mockRestore();
  }
});

test("only the first committed user can request a title; deleting the thread during naming cannot resurrect it", async () => {
  const { utilityModel } = await import("@/language-models/utility-model.js");
  const user = userRepository.create({ username: "title-delete-" + Date.now(), passwordHash: "hash", role: "user", isActive: true });
  const thread = threadService.createThread({ userId: user.id, title: "新对话" });
  const first = threadService.createMessage(thread.id, user.id, { role: "user", content: "First", parts:[{type:"text",text:"First"}] });
  const second = threadService.createMessage(thread.id, user.id, { role: "user", content: "Second", parts:[{type:"text",text:"Second"}] });
  let resolveTitle!: (value: string) => void;
  const model = vi.spyOn(utilityModel, "generateText").mockImplementation(async () => new Promise<string>(resolve => { resolveTitle = resolve; }));
  try {
    await generateFirstTurnTitle({ threadId: thread.id, userId: user.id, userMessageId: second.id });
    assert.equal(model.mock.calls.length, 0);
    const pending = generateFirstTurnTitle({ threadId: thread.id, userId: user.id, userMessageId: first.id });
    assert.equal(model.mock.calls.length, 1);
    assert.equal(threadService.deleteThread(thread.id,user.id),true);
    resolveTitle("Late title");
    await pending;
    assert.equal(threadService.getThreadSummaryById(thread.id,user.id),null);
  } finally {model.mockRestore();}
});

test("an approval placeholder turn never becomes a conversation title", async () => {
  const { utilityModel } = await import("@/language-models/utility-model.js");
  const user = userRepository.create({ username: "title-approval-" + Date.now(), passwordHash: "hash", role: "user", isActive: true });
  const thread = threadService.createThread({ userId: user.id, title: "新对话" });
  const first = threadService.createMessage(thread.id, user.id, {
    role: "user", content: "帮我打开网易看看今天讲了啥",
    parts: [{ type: "text", text: "帮我打开网易看看今天讲了啥" }],
  });
  // A Run paused on an approval writes its own placeholder turn. Naming must
  // read the first user turn, so the placeholder can never supply the seed.
  const notice = threadService.createMessage(thread.id, user.id, {
    role: "assistant", content: "审批中，请稍候",
    parts: [{ type: "text", text: "审批中，请稍候" }],
  });
  const prompts: string[] = [];
  const model = vi.spyOn(utilityModel, "generateText").mockImplementation(async (_userId, messages) => {
    prompts.push(messages.map(message => message.content).join("\n"));
    return "网易新闻速览";
  });
  try {
    await generateFirstTurnTitle({ threadId: thread.id, userId: user.id, userMessageId: notice.id });
    assert.equal(model.mock.calls.length, 0);
    assert.equal(threadService.getThreadSummaryById(thread.id, user.id)?.title, "新对话");

    await generateFirstTurnTitle({ threadId: thread.id, userId: user.id, userMessageId: first.id });
    assert.equal(threadService.getThreadSummaryById(thread.id, user.id)?.title, "网易新闻速览");
    assert.equal(prompts.length, 1);
    assert.match(prompts[0]!, /帮我打开网易/);
    assert.doesNotMatch(prompts[0]!, /审批中/);
  } finally {model.mockRestore();}
});
