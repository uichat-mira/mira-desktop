import { test, expect } from "vitest";
import {
  createChatRuntimeStore,
  type ChatRuntimeState,
  type ChatMessage,
} from "@/shared/uchat/core";
import { idleAnchor } from "./BackgroundTeams";

test("delivery waits for the active persistent chat, approval, draft and foreground stream", () => {
  const reply: ChatMessage = {
    id: "answer",
    role: "assistant",
    threadId: "chat",
    parts: [],
    parentId: null,
    createdAt: "",
    status: "complete",
  };
  const thread = {
    id: "chat",
    title: "",
    createdAt: "",
    updatedAt: "",
    messages: [reply],
  };
  const state: ChatRuntimeState = {
    ...createChatRuntimeStore().getState(),
    activeThreadId: "chat",
    threads: [thread],
  };
  expect(idleAnchor(state)).toBe("answer");
  expect(idleAnchor({ ...state, activeThreadId: "other" })).toBeUndefined();
  expect(
    idleAnchor({ ...state, composer: { text: "draft", attachments: [] } }),
  ).toBeUndefined();
  expect(
    idleAnchor({ ...state, runStatuses: { chat: { type: "running" } } }),
  ).toBeUndefined();
  expect(
    idleAnchor({
      ...state,
      threads: [{ ...thread, metadata: { temporary: true } }],
    }),
  ).toBeUndefined();
  reply.metadata = { agent: { status: "waiting_approval" } };
  expect(idleAnchor(state)).toBeUndefined();
  reply.metadata = {};
  reply.status = "streaming";
  expect(idleAnchor(state)).toBeUndefined();
});
