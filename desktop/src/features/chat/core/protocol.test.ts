import assert from "node:assert/strict";
import { afterEach, expect, test, vi } from "vitest";
import type { Message as ThreadApiMessage } from "@/shared/api/thread";
import { subscribeLocalAnswer } from "./local-answer";
import { __protocolTestUtils, DesktopChatRunDriver } from "./protocol";

vi.mock("@/shared/lib/sessionStorage", () => ({
  getSession: () => ({user: {id: 7}, token: "fixture"}),
}));

afterEach(() => vi.unstubAllGlobals());

const context = {
  thread: {id: "t", title: "Test", createdAt: "", updatedAt: "", messages: []},
  message: {
    id: "m", threadId: "t", createdAt: "", parentId: null,
    role: "user" as const, status: "complete" as const,
    parts: [{type: "text" as const, text: "Question"}],
  },
  history: [],
};

test("a plain SSE success cannot complete a conversation", async () => {
  const response = new Response('data: {"type":"text-delta","delta":"old"}\n\n');
  const send = vi.fn().mockResolvedValue(response);
  vi.stubGlobal("fetch", send);
  const emit = vi.fn();
  await expect(new DesktopChatRunDriver().run(context, emit)).rejects.toThrow("Expected a Durable chat response");
  expect(emit).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

test("one Durable request finishes only from its bound outcome", async () => {
  const owner = {userId: 7, threadId: "t", runId: "run-a"};
  const header = {...owner, version: 1, streamId: "stream-a"};
  const frames = [
    {type: "data-durable-binding", data: {...owner, messageId: "assistant"}},
    {type: "data-local-answer", data: {delta: "only on this device"}},
    {type: "data-durable-public", data: {...header, kind: "snapshot", items: [
      {id: "entry:10:0", kind: "text", conversationId: 1, entryId: 10, taskId: 9, block: 0, text: "Answer", committed: true},
    ]}},
    {type: "data-durable-public", data: {...header, kind: "terminal", item: {
      id: "outcome:run-a", kind: "run_outcome", conversationId: 1, status: "answered", answerEntryId: 10, effectsUncertain: false,
    }}},
  ];
  const body = frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join("");
  const send = vi.fn().mockResolvedValue(new Response(body, {headers: {"x-mira-agent-runtime": "durable"}}));
  vi.stubGlobal("fetch", send);
  const emit = vi.fn();
  const render = vi.fn();
  const unsubscribe = subscribeLocalAnswer(owner.runId, render);
  try {
    await new DesktopChatRunDriver().run(context, emit);
    expect(render).toHaveBeenCalledWith("only on this device");
    expect(render).toHaveBeenLastCalledWith("");
    expect(JSON.stringify(emit.mock.calls)).not.toContain("only on this device");
  } finally {
    unsubscribe();
  }
  expect(send).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(send.mock.calls[0][1].body);
  expect(payload).toMatchObject({id: "t", messageId: "m", clientRequestId: expect.any(String)});
  expect(payload).not.toHaveProperty("agentEnabled");
  expect(emit).toHaveBeenLastCalledWith({type: "run:finish"});
});

test("protocol upgrades legacy metadata.tools into message.toolTrace", async () => {
  const message: ThreadApiMessage = {
    id: "assistant-1",
    threadId: "thread-1",
    role: "assistant",
    content: "done",
    parts: [{ type: "text", text: "done" }],
    metadata: {
      tools: [
        {
          toolCallId: "call-1",
          toolName: "web_search",
          status: "succeeded",
          input: { query: "today" },
          output: { results: 3 },
        },
      ],
    },
    createdAt: "2025-01-01T00:00:00.000Z",
  };

  const normalized = __protocolTestUtils.normalizeMessage(
    "thread-1",
    message,
    null,
  );

  assert.deepEqual(normalized.toolTrace, [
    {
      toolCallId: "call-1",
      toolName: "web_search",
      status: "succeeded",
      input: { query: "today" },
      output: { results: 3 },
    },
  ]);
});
