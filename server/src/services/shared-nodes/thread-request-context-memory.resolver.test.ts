import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";
import { memoryService } from "@/memory/runtime.js";
import {
  createThreadMemoryContextPrompt,
  resolveMemoryContext,
} from "./thread-request-context-memory.resolver.js";

const scope = { userId: 1, audience: "desktop", access: "live" } as const;
const state = { enabled: true, autoRemember: false, access: "live" };

describe("resolveMemoryContext", () => {
  afterEach(() => vi.restoreAllMocks());
  it("does not read or disclose anything for a denied scope or an explicit suppression", () => {
    const access = vi.spyOn(memoryService, "accessState").mockReturnValue(state);
    const read = vi.spyOn(memoryService, "buildContextSync").mockImplementation(() => {
      throw Error("must not load");
    });
    const thread = { roleId: null, contextSummary: null, contextSummaryUpdatedAt: null };
    for (const options of [
      {},
      { memoryScope: { ...scope, userId: 2 } },
      { memoryScope: { ...scope, audience: "unknown" } },
      { memoryScope: { ...scope, audience: "shared" } },
      { memoryScope: { ...scope, scheduled: true } },
      { memoryScope: { ...scope, temporary: true } },
      { memoryScope: { ...scope, disabled: true } },
      { memoryScope: scope, knowledgeBaseId: "kb" },
    ] as const) {
      for (const memoryContext of [undefined, null, " ", "untrusted"]) {
        assert.equal(
          resolveMemoryContext({ thread: { ...thread, ...options, memoryContext }, userId: 1 }),
          null,
        );
      }
    }
    for (const memoryContext of [null, " "]) {
      assert.equal(
        resolveMemoryContext({
          thread: { ...thread, memoryScope: scope, memoryContext },
          userId: 1,
        }),
        null,
      );
    }
    assert.equal(access.mock.calls.length, 0);
    assert.equal(read.mock.calls.length, 0);
  });

  it("rechecks the live settings before accepting even an explicit projection", () => {
    const access = vi.spyOn(memoryService, "accessState");
    const thread = {
      roleId: null,
      contextSummary: null,
      contextSummaryUpdatedAt: null,
      memoryScope: scope,
      memoryContext: "old projection",
    };
    for (const current of [
      { ...state, enabled: false },
      { ...state, access: "new" },
    ]) {
      access.mockReturnValue(current);
      assert.equal(resolveMemoryContext({ thread, userId: 1 }), null);
    }
  });

  it("returns null when memory context is missing", () => {
    const context = resolveMemoryContext({
      thread: {
        roleId: null,
        contextSummary: null,
        contextSummaryUpdatedAt: null,
        memoryContext: null,
        memoryContextUpdatedAt: null,
      },
      userId: 1,
    });

    assert.equal(context, null);
  });

  it("creates a request-only memory prompt when memory context exists", () => {
    vi.spyOn(memoryService, "accessState").mockReturnValue(state);
    const context = resolveMemoryContext({
      thread: {
        memoryScope: scope,
        roleId: null,
        contextSummary: null,
        contextSummaryUpdatedAt: null,
        memoryContext: "用户长期偏好：优先看结论，再展开理由。",
        memoryContextUpdatedAt: "2026-06-27T00:00:00.000Z",
      },
      userId: 1,
    });

    assert.ok(context);
    assert.equal(context?.message?.role, "system");
    assert.match(context?.message?.content ?? "", /长期记忆/);
    assert.match(context?.message?.content ?? "", /优先看结论/);
    assert.equal(context?.executionNode?.nodeType, "memory");
  });

  it("uses the shared memory prompt builder", () => {
    const prompt = createThreadMemoryContextPrompt("记住用户偏好简洁回答。");
    assert.match(prompt, /长期记忆/);
    assert.match(prompt, /简洁回答/);
  });
});
