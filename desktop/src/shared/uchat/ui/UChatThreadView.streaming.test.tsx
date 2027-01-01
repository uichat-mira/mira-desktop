// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import "@/shared/i18n";
import type { ChatMessage, ChatRunStatus } from "../core";
import { UChatThreadView } from "./UChatThreadView";

vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({
    colorTheme: "warm-neutral",
    themeMode: "light",
    setColorTheme: () => {},
    setThemeMode: () => {},
    themePresets: [],
  }),
}));

const assistantMessage = (
  text: string,
  status: ChatMessage["status"],
): ChatMessage => ({
  id: "assistant-1",
  threadId: "thread-1",
  role: "assistant",
  parts: [{ type: "text", text }],
  createdAt: "2026-07-22T00:00:00.000Z",
  parentId: "user-1",
  status,
});

const threadView = (message: ChatMessage, runStatus: ChatRunStatus) => (
  <UChatThreadView
    activeThreadId={message.threadId}
    title="Thread"
    messages={[message]}
    composer={{ text: "", attachments: [] }}
    runStatus={runStatus}
    threadStatus="ready"
    capabilities={{ composerActions: [], messagePresentation: {} }}
    placeholder="Type"
    isSendDisabled={false}
    onComposerTextChange={() => {}}
    onComposerAttachmentsChange={() => {}}
    onSend={() => {}}
    onComposerAction={() => {}}
    threadContextTags={[]}
    resolveAttachmentSource={(value) => value}
  />
);

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("streaming text is visible immediately, including a large first chunk", () => {
  const text = "已有完整正文，包含中文和 👨‍👩‍👧‍👦。";
  const { container, rerender } = render(
    threadView(assistantMessage(text, "streaming"), { type: "running" }),
  );
  const row = () => container.querySelector('[data-uchat-message-id="assistant-1"]')!;
  expect(row()).toHaveTextContent(text);
  expect(row().querySelector("[data-sd-animate]")).toBeNull();

  rerender(threadView(assistantMessage(text + " 新增内容", "streaming"), { type: "running" }));
  expect(row()).toHaveTextContent(text + " 新增内容");

  rerender(threadView(assistantMessage(text + " 新增内容", "complete"), { type: "idle" }));
  expect(row()).toHaveTextContent(text + " 新增内容");
});

test("switching back to a running thread restores its received text instead of replaying it", () => {
  const first = assistantMessage("线程一已经接收到的完整文字", "streaming");
  const other = { ...assistantMessage("另一个线程的正文", "complete"), id: "assistant-2", threadId: "thread-2" };
  const { rerender } = render(threadView(first, { type: "running" }));
  rerender(threadView(other, { type: "idle" }));
  expect(screen.getByText("另一个线程的正文")).toBeInTheDocument();
  const received = "线程一已经接收到的完整文字以及后台新增";
  rerender(threadView(assistantMessage(received, "streaming"), { type: "running" }));
  expect(screen.getByText(received)).toBeInTheDocument();
  expect(screen.queryByText("另一个线程的正文")).toBeNull();
});

test("committed Durable prose and new live prose stay visible in event order", () => {
  const message: ChatMessage = {
    ...assistantMessage("", "streaming"),
    parts: [
      { type: "text", id: "entry:3:0", text: "已经提交的 **公开过程**" },
      { type: "data", name: "durable-activity", value: {
        id: "tool:4", kind: "tool", conversationId: 1, taskId: 4, callId: "call-4",
        toolId: "read", status: "completed",
      } },
      { type: "text", id: "partial:1:9:1:0", text: "刚收到的 **回答增量**" },
    ],
  };
  const { container, rerender } = render(threadView(message, { type: "running" }));
  const committed = container.querySelector('[data-durable-text-id="entry:3:0"]')!;
  const live = container.querySelector('[data-durable-text-id="partial:1:9:1:0"]')!;
  expect(within(committed as HTMLElement).getByText("公开过程", { selector: '[data-streamdown="strong"]' })).toBeInTheDocument();
  expect(within(live as HTMLElement).getByText("回答增量", { selector: '[data-streamdown="strong"]' })).toBeInTheDocument();
  expect(committed.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const settled = {...message, parts: [...message.parts.slice(0, 2), {type:"text" as const, id:"entry:10:0", text:"完整的 **最终回答**"}]};
  rerender(threadView(settled, {type:"running"}));
  expect(container.querySelector('[data-durable-text-id="partial:1:9:1:0"]')).toBeNull();
  expect(screen.getByText("最终回答", {selector:'[data-streamdown="strong"]'})).toBeInTheDocument();
  expect(screen.getByText("公开过程", {selector:'[data-streamdown="strong"]'})).toBeInTheDocument();
});

test("UChatThreadView coalesces repeated auto-scroll requests into one animation frame", () => {
  const requestAnimationFrameSpy = vi.mocked(window.requestAnimationFrame);
  const { rerender } = render(
    threadView(assistantMessage("a", "streaming"), { type: "running" }),
  );

  rerender(threadView(assistantMessage("ab", "streaming"), { type: "running" }));
  rerender(threadView(assistantMessage("abc", "streaming"), { type: "running" }));

  expect(requestAnimationFrameSpy).toHaveBeenCalledTimes(1);
});

test("the first chunk and canonical finish remain visible without a playback queue", () => {
  const waitingMessage: ChatMessage = {
    ...assistantMessage("", "streaming"),
    parts: [],
  };
  const { rerender } = render(threadView(waitingMessage, { type: "running" }));
  rerender(threadView(assistantMessage("首批回答已经到达", "streaming"), {type:"running"}));
  expect(screen.getByText("首批回答已经到达")).toBeInTheDocument();
  rerender(threadView({
    ...assistantMessage("完整答案与结束事件同批到达", "complete"),
    id: "persisted-assistant-1",
  }, {type:"idle"}));
  expect(screen.getByText("完整答案与结束事件同批到达")).toBeInTheDocument();
});

test("a stream can revise the previous paragraph while adding another block", () => {
  const update = (text: string) => threadView(assistantMessage(text, "streaming"), { type: "running" });
  const { rerender } = render(update("正在更新 tail-10"));
  rerender(update("正在更新 tail-11\n\n继续输出"));
  expect(screen.getByText("正在更新 tail-11")).toBeInTheDocument();
  expect(screen.queryByText("正在更新 tail-10")).toBeNull();
  expect(screen.getByText("继续输出")).toBeInTheDocument();
});
