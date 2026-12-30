import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { messageRepository, userRepository } from "@/db/repositories";
import {
  agentLanguageModelBindings,
  languageModelProviders,
} from "@/language-models/repository.js";
import { utilityModel } from "@/language-models/utility-model.js";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger.js";
import { MemoryService } from "@/memory/memory.service.js";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository.js";
import * as network from "@/services/model-network.js";
import { threadService } from "@/services/thread.service.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { threadContextSummaryNode } from "./thread-context-summary.node.js";

const root = createTimestampedTestArtifactPath("memory", "summary-759");
process.env.DATABASE_URL = "file:" + root + ".sqlite";
initializeAuthDatabase();
initializeModelConfigDatabase();
initializeKnowledgeBaseDatabase();
initializeRoleDatabase();
initializeThreadDatabase();

const memory = new MemoryService(
  new VersionedMemoryRepository(root),
  { propose: vi.fn() },
  new FileMemoryTurnLedger(root),
);
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() {
    return memory;
  },
}));

const wires: string[] = [];
let duringFetch: () => Promise<void> | void;
let answer: string;

beforeEach(() => {
  wires.length = 0;
  duringFetch = () => {};
  answer = "衣柜需要 23 双鞋";
  vi.spyOn(agentLanguageModelBindings, "get").mockReturnValue({
    main: null,
    utility: { providerId: "fixture", modelId: "model" },
  });
  vi.spyOn(languageModelProviders, "resolve").mockReturnValue({
    id: "fixture",
    name: "Fixture",
    protocol: "openai-completions",
    endpoint: "https://fixture.invalid/v1",
    apiKey: "fixture",
    hasApiKey: true,
    models: [{ id: "model", name: "Fixture" }],
  });
  vi.spyOn(network, "createProxyAwareFetch").mockReturnValue(async (_, init) => {
    wires.push(String(init?.body));
    await duringFetch();
    const chunk = (delta: object, finish_reason: string | null = null) =>
      "data: " +
      JSON.stringify({
        id: "chatcmpl-fixture",
        object: "chat.completion.chunk",
        created: 1,
        model: "model",
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      "\n\n";
    return new Response(
      chunk({ role: "assistant", content: answer }) + chunk({}, "stop") + "data: [DONE]\n\n",
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function conversation() {
  const { id: userId } = userRepository.create({
    username: crypto.randomUUID(),
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });
  const { id } = threadService.createThread({ userId });
  const add = (role: "user" | "assistant", content: string, parentId?: string) =>
    threadService.createMessage(id, userId, {
      id: crypto.randomUUID(),
      role,
      content,
      parts: [{ type: "text", text: content }],
      parentId,
    });
  const source = add("user", "澄灯的规则已经敲定了，照这个执行。");
  const reply = add("assistant", "我会按旧规则安排调用", source.id);
  const [record] = await memory.recordConversation(
    userId,
    memory.admitConversation(userId, {
      type: "conversation",
      threadId: id,
      userMessageId: source.id,
      assistantMessageId: reply.id,
      revision: 1,
    }),
    [{ action: "create", kind: "fact", operationId: "rule", content: "澄灯每分钟 23 次" }],
  );
  add("user", "复制的约定是澄灯每分钟 23 次。");
  add("assistant", "衣柜需要 23 双鞋");
  threadService.updateThread(id, userId, { contextSummary: "原有摘要" });
  return {
    id,
    userId,
    add,
    forget: () =>
      memory.change(userId, {
        action: "forget",
        operationId: "forget",
        id: record.id,
        expectedVersion: record.version,
      }),
    run: () => threadService.generateContextSummary(id, userId),
    saved: () => threadService.getThreadSummaryById(id, userId)?.contextSummary,
  };
}

describe("Host summary publication", () => {
  it("packs the recent complete message and never publishes a partial latest unit", async () => {
    const c = await conversation();
    const recent = "keep-" + "Z".repeat(5400) + "-end";
    c.add("user", "old-" + "X".repeat(40000));
    c.add("assistant", recent);
    await c.run();
    expect(wires).toHaveLength(1);
    expect(wires[0]).toContain(recent);
    expect(wires[0]).not.toContain("old-");
    c.add("user", "Y".repeat(40000));
    await expect(c.run()).rejects.toThrow();
    expect(wires).toHaveLength(1);
    expect(c.saved()).toBe(answer);
  });
  it("filters the original exchange and copies before Pi's actual fetch while preserving unrelated numbers", async () => {
    const c = await conversation();
    await c.forget();
    const before = messageRepository.listByThread(c.id);
    await expect(c.run()).resolves.toMatchObject({ contextSummary: answer });
    expect(wires).toHaveLength(1);
    expect(wires[0]).not.toMatch(/澄灯|旧规则|复制的约定/);
    expect(wires[0]).toContain("衣柜需要 23 双鞋");
    expect(c.saved()).toBe(answer);
    expect(messageRepository.listByThread(c.id)).toEqual(before);
  }, 15_000);

  it("rejects disabled private history without reading the private store, sending or replacing anything", async () => {
    const c = await conversation();
    await memory.setEnabled(c.userId, false);
    const read = vi.spyOn(memory, "projectionState");
    await expect(c.run()).rejects.toMatchObject({ code: "SUMMARY_SOURCE_UNAVAILABLE" });
    expect(read).not.toHaveBeenCalled();
    expect(wires).toHaveLength(0);
    expect(c.saved()).toBe("原有摘要");
  });

  it("rechecks the access generation at transport dispatch, even after immediate re-enable", async () => {
    const c = await conversation();
    const generate = utilityModel.generateText;
    vi.spyOn(utilityModel, "generateText").mockImplementationOnce(async (...args) => {
      await memory.setEnabled(c.userId, false);
      await memory.setEnabled(c.userId, true);
      return generate(...args);
    });
    await expect(c.run()).rejects.toMatchObject({ code: "SUMMARY_SOURCE_UNAVAILABLE" });
    expect(wires).toHaveLength(0);
    expect(c.saved()).toBe("原有摘要");
  });

  it("refuses a late provider result if memory is switched off during generation", async () => {
    const c = await conversation();
    duringFetch = async () => {
      await memory.setEnabled(c.userId, false);
    };
    await expect(c.run()).rejects.toMatchObject({ code: "SUMMARY_SOURCE_UNAVAILABLE" });
    expect(wires).toHaveLength(1);
    expect(c.saved()).toBe("原有摘要");
  });

  it.each(["forget", "edit", "echo"])(
    "discards a late or stale summary on %s",
    async (event) => {
      const c = await conversation();
      if (event === "echo") {
        await c.forget();
        answer = "澄灯每分钟 23 次";
      }
      duringFetch = async () => {
        if (event === "forget") await c.forget();
        if (event === "edit") c.add("user", "新的讨论");
      };
      await expect(c.run()).rejects.toMatchObject({ statusCode: 409, code: "THREAD_SUMMARY_CONFLICT" });
      expect(wires).toHaveLength(1);
      expect(c.saved()).toBe("原有摘要");
    },
  );

  it("rejects a channel summary if its owner switches threads mid-flight", async () => {
    const c = await conversation();
    let bound = true;
    duringFetch = () => {
      bound = false;
    };
    const pending = threadService.generateContextSummary(c.id, c.userId, () => bound);
    await expect(pending).resolves.toBeNull();
    expect(wires).toHaveLength(1);
    expect(c.saved()).toBe("原有摘要");
  });

  it("keeps ordinary nonprivate summaries separate from private memory", async () => {
    const c = await conversation();
    const note = c.add("user", "普通文档节选");
    const read = vi.spyOn(memory, "accessState");
    const result = await threadContextSummaryNode.generate(c.userId, [note], {
      threadId: c.id,
      knowledgeBaseId: "kb",
      current: () => true,
    });
    expect(result?.canPublish()).toBe(true);
    expect(wires[0]).toContain("普通文档节选");
    expect(read).not.toHaveBeenCalled();
  });
});
