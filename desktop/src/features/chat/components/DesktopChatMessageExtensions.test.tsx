// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { REPLY_COMPLETED, setAutoRead } from "@/shared/lib/autoRead";
import { afterEach, beforeEach, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import { UChatScopedMessageRow } from "@/shared/uchat/ui/UChatMessageRow";
import * as clipboard from "@/shared/lib/clipboard";
import { onScheduleProposal } from "@/features/schedules/proposal-events";
import { updateLocalAnswer } from "../core/local-answer";
import * as request from "@/shared/lib/request";
import { getChatMediaPreviewUrl } from "@/shared/api/thread";
import type { ChatMessage } from "@/shared/uchat/core";
import {
  DesktopChatMessageExtensions,
  DesktopChatMessageExtensionsProvider,
} from "./DesktopChatMessageExtensions";

vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({ colorTheme: "warm-neutral" }),
}));

vi.mock("@/shared/api/thread", () => ({
  getChatMediaPreviewUrl: vi.fn(),
}));

const baseAssistantMessage = (
  overrides: Partial<ChatMessage> = {},
): ChatMessage => ({
  id: overrides.id ?? "assistant-1",
  threadId: overrides.threadId ?? "thread-1",
  role: "assistant",
  parts: overrides.parts ?? [{ type: "text", text: "answer" }],
  createdAt: overrides.createdAt ?? "2025-01-01T00:00:00.000Z",
  parentId: overrides.parentId ?? "user-1",
  status: overrides.status ?? "complete",
  metadata: overrides.metadata,
});

const renderMediaExtensions = ({
  copyText,
  message = baseAssistantMessage(),
  onPreviewImage = vi.fn(),
  onRequestTts = vi.fn(() => Promise.resolve("new-media")),
}: {
  copyText?: { current: string | null };
  message?: ChatMessage;
  onPreviewImage?: (src: string) => void;
  onRequestTts?: (message: ChatMessage) => Promise<string>;
} = {}) =>
  render(
    <DesktopChatMessageExtensionsProvider
      threadId={message.threadId}
      onRequestTts={onRequestTts}
    >
      <DesktopChatMessageExtensions
        message={message}
        placement="content"
        copyText={copyText}
        onPreviewImage={onPreviewImage}
        onRequestLayout={() => {}}
      />
      <DesktopChatMessageExtensions
        message={message}
        placement="actions"
        onPreviewImage={onPreviewImage}
        onRequestLayout={() => {}}
      />
    </DesktopChatMessageExtensionsProvider>,
  );

beforeEach(() => {
  setAutoRead(false);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(getChatMediaPreviewUrl).mockReset();
  vi.mocked(getChatMediaPreviewUrl).mockImplementation(
    async (_threadId, mediaId) => `blob:http://localhost/${mediaId}`,
  );
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function () {
    this.dispatchEvent(new Event("play"));
    return Promise.resolve();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("DesktopChatMessageExtensions renders and previews a generated image", async () => {
  const onPreviewImage = vi.fn();
  renderMediaExtensions({
    message: baseAssistantMessage({
      metadata: {
        media: { image: { status: "succeeded", mediaId: "image-1" } },
      },
    }),
    onPreviewImage,
  });

  const image = await screen.findByRole("img", {
    name: /generated image|生成的图片/i,
  });
  fireEvent.click(image.closest("button") as HTMLButtonElement);
  assert.deepEqual(onPreviewImage.mock.calls, [
    ["blob:http://localhost/image-1"],
  ]);

});

test("DesktopChatMessageExtensions requests TTS when no completed audio exists", async () => {
  const onRequestTts = vi.fn(() => Promise.resolve("new-media"));
  renderMediaExtensions({ onRequestTts });

  fireEvent.click(
    screen.getByRole("button", {
      name: /play assistant audio|播放助手音频/i,
    }),
  );
  await waitFor(() => assert.ok(screen.getByTestId("chat-media-audio-playing")));
  assert.equal(onRequestTts.mock.calls.length, 1);
  assert.equal(vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length, 1);
});

test("DesktopChatMessageExtensions never regenerates TTS when its media file is unavailable", async () => {
  const onRequestTts = vi.fn(() => Promise.resolve("new-media"));
  vi.mocked(getChatMediaPreviewUrl).mockRejectedValue(
    new Error("media not found"),
  );
  renderMediaExtensions({
    message: baseAssistantMessage({
      metadata: {
        media: { tts: { status: "succeeded", mediaId: "audio-1" } },
      },
    }),
    onRequestTts,
  });

  fireEvent.click(
    screen.getByRole("button", {
      name: /play assistant audio|播放助手音频/i,
    }),
  );
  await screen.findByRole("alert");
  assert.equal(onRequestTts.mock.calls.length, 0);
});

test("DesktopChatMessageExtensions animates only while audio is playing", async () => {
  renderMediaExtensions({
    message: baseAssistantMessage({
      metadata: {
        media: { tts: { status: "succeeded", mediaId: "audio-1" } },
      },
    }),
  });

  const playButton = screen.getByRole("button", {
    name: /play assistant audio|播放助手音频/i,
  });
  assert.equal(vi.mocked(getChatMediaPreviewUrl).mock.calls.length, 0);
  fireEvent.click(playButton);
  await waitFor(() =>
    assert.ok(screen.getByTestId("chat-media-audio-playing")),
  );

  const audio = document.querySelector("audio");
  assert.ok(audio);
  fireEvent.ended(audio);
  assert.equal(screen.queryByTestId("chat-media-audio-playing"), null);
});

test("DesktopChatMessageExtensions hides image controls when image generation is unavailable", () => {
  renderMediaExtensions({
    message: baseAssistantMessage({
      metadata: { media: { image: { status: "failed" } } },
    }),
  });

  assert.equal(
    screen.queryByRole("button", {
      name: /generate image|生成图片|retry|重试/i,
    }),
    null,
  );
});

test("a second click stops pending speech, and a subsequent click reuses the attached audio", async () => {
  let finish!: (id: string) => void;
  const onRequestTts = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  renderMediaExtensions({ onRequestTts });
  const button = screen.getByRole("button");
  fireEvent.click(button);
  fireEvent.click(button);
  await act(async () => finish("audio"));
  assert.equal(vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length, 0);
  fireEvent.click(button);
  await screen.findByTestId("chat-media-audio-playing");
  fireEvent.click(button);
  assert.equal(vi.mocked(HTMLMediaElement.prototype.pause).mock.calls.length, 1);
  assert.equal(onRequestTts.mock.calls.length, 1);
});

test("a new selection interrupts the previous message and switching threads invalidates pending playback", async () => {
  const first = baseAssistantMessage();
  const second = baseAssistantMessage({ id: "assistant-2" });
  let finish!: (id: string) => void;
  const request = vi.fn(async (msg: ChatMessage) => msg.id === first.id
    ? "audio-1" : new Promise<string>(resolve => { finish = resolve; }));
  const view = (id: string) => (
    <DesktopChatMessageExtensionsProvider threadId={id} onRequestTts={request}>
      {[first, second].map(message => <DesktopChatMessageExtensions key={message.id}
        message={message} placement="actions" onPreviewImage={vi.fn()} onRequestLayout={vi.fn()} />)}
    </DesktopChatMessageExtensionsProvider>
  );
  const { rerender } = render(view(first.threadId));
  const buttons = screen.getAllByRole("button");
  fireEvent.click(buttons[0]);
  await screen.findByTestId("chat-media-audio-playing");
  fireEvent.click(buttons[1]);
  assert.equal(vi.mocked(HTMLMediaElement.prototype.pause).mock.calls.length, 1);
  rerender(view("thread-2"));
  await act(async () => finish("audio-2"));
  assert.equal(vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length, 1);
});

test("automatic reading is opt-in, ignores other threads, deduplicates completion, and respects stop", async () => {
  const reply = baseAssistantMessage();
  let finish!: (id: string) => void;
  const onRequestTts = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  renderMediaExtensions({ onRequestTts });
  const complete = (detail: ChatMessage) => {
    act(() => { window.dispatchEvent(new CustomEvent(REPLY_COMPLETED, { detail })); });
  };
  complete(reply);
  assert.equal(onRequestTts.mock.calls.length, 0);
  act(() => setAutoRead(true));
  complete(baseAssistantMessage({threadId: "other"}));
  assert.equal(onRequestTts.mock.calls.length, 0);
  complete(reply);
  complete(reply);
  assert.equal(onRequestTts.mock.calls.length, 1);
  act(() => setAutoRead(false));
  await act(async () => finish("media"));
  assert.equal(vi.mocked(HTMLMediaElement.prototype.play).mock.calls.length, 0);
});

test("automatic reading plays new replies and playback rejection does not submit another synthesis", async () => {
  const onRequestTts = vi.fn(async () => "media");
  renderMediaExtensions({ onRequestTts });
  act(() => {
    setAutoRead(true);
    window.dispatchEvent(new CustomEvent(REPLY_COMPLETED, {detail: baseAssistantMessage()}));
  });
  await screen.findByTestId("chat-media-audio-playing");
  fireEvent.ended(document.querySelector("audio")!);
  vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new Error("codec failed"));
  fireEvent.click(screen.getByRole("button"));
  await screen.findByRole("alert");
  assert.equal(onRequestTts.mock.calls.length, 1);
});

test("reopening local history displays the saved answer without adding it to outbound chat parts", async () => {
  const value = {
    kind: "tool", toolId: "mcp:mira-id-" + "a".repeat(64) + ":tool:search", status: "completed", conversationId: 1,
    id: "tool:9", taskId: 9, callId: "a".repeat(64), assistantEntryId: 7, entryId: 10,
  };
  const message = baseAssistantMessage({
    metadata: { agent: { runtime: "durable", runId: "run", status: "completed" } },
    parts: [{type:"data", name:"durable-activity", value}],
  });
  const marker = "local-only ![pixel](https://example.test/pixel)";
  const get = vi.spyOn(request, "get").mockResolvedValue({
    messageId: message.id, threadId: message.threadId, text: marker,
  });
  try {
    const copyText = { current: null as string | null };
    const live = renderMediaExtensions({ copyText, message: { ...message, status: "streaming",
      metadata: { agent: { runtime: "durable", runId: "run", status: "running" } } } });
    act(() => updateLocalAnswer("run", "part"));
    assert.ok(screen.getByText("part"));
    act(() => updateLocalAnswer("run", "ial"));
    assert.equal(copyText.current, "partial");
    assert.equal(get.mock.calls.length, 0);
    act(() => updateLocalAnswer("run", null));
    live.unmount();
    assert.equal(copyText.current, null);
    const first = renderMediaExtensions({ message, copyText });
    assert.ok(await screen.findByText(marker));
    assert.equal(copyText.current, marker);
    assert.equal(screen.queryByRole("img"), null);
    first.unmount();
    const copy = vi.spyOn(clipboard, "copyTextToClipboard").mockResolvedValue(true);
    const reopened = render(<DesktopChatMessageExtensionsProvider threadId={message.threadId} onRequestTts={vi.fn()}>
      <UChatScopedMessageRow message={message} presentationKey={message.id}
      isActiveRunMessage={false} disclosureChoices={new Map()} editInput={{current:null}}
      editingUserMessage={null} messagePresentation={{}} resolveAttachmentSource={url => url}
      onPreviewImage={vi.fn()} onOpenProgressDetail={vi.fn()} onOpenSourceDetail={vi.fn()}
      onRequestScrollToBottom={vi.fn()} slots={{ MessageExtensions: DesktopChatMessageExtensions }} />
    </DesktopChatMessageExtensionsProvider>);
    assert.ok(await screen.findByText(marker));
    fireEvent.click(screen.getByRole("button", { name: i18n.t("chat.thread.actions.copy") }));
    assert.deepEqual(copy.mock.calls, [[marker]]);
    copy.mockRestore();
    assert.equal(get.mock.calls.length, 2);
    assert.ok(!JSON.stringify(message).includes(marker));
    reopened.unmount();
    get.mockResolvedValueOnce({ threadId: "other", messageId: message.id, text: marker });
    await act(async () => { renderMediaExtensions({ message }); });
    assert.equal(screen.queryByText(marker), null);
  } finally {
    get.mockRestore();
  }
});

test("a governed schedule action only opens its original identity on explicit click", () => {
  const event = {
    kind: "tool", toolId: "schedule_proposal", status: "completed", conversationId: 1,
    id: "tool:9", taskId: 9, callId: "a".repeat(64), assistantEntryId: 7, entryId: 10,
  };
  const part = (value: object): ChatMessage["parts"][number] => ({ type: "data", name: "durable-activity", value });
  const message = baseAssistantMessage({
    metadata: { agent: { runtime: "durable", runId: "run" } },
    parts: [
      { type: "text", text: JSON.stringify(event) },
      part({ ...event, status: "failed" }),
      part({ ...event, parentConversationId: 1, parentTaskId: 2 }),
      part({ ...event, arguments: { title: "not public" } }),
      part({ ...event, callId: "raw" }),
      { type: "data", name: "fake", value: event },
    ],
  });
  const opened = vi.fn();
  const stop = onScheduleProposal(opened);
  try {
    const label = /查看定时计划/;
    const fake = renderMediaExtensions({ message });
    assert.equal(screen.queryByRole("button", { name: label }), null);
    fake.unmount();
    const unbound = renderMediaExtensions({ message: baseAssistantMessage({ parts: [part(event)] }) });
    assert.equal(screen.queryByRole("button", { name: label }), null);
    unbound.unmount();
    const other = { ...event, id: "tool:12", taskId: 12, callId: "b".repeat(64) };
    const valid = { ...message, parts: [part(event), { type: "text" as const, text: "答复" }, part(other)] };
    renderMediaExtensions({ message: valid }).unmount();
    renderMediaExtensions({ message: valid });
    const buttons = screen.getAllByRole("button", { name: label });
    assert.equal(buttons.length, 2);
    assert.equal(opened.mock.calls.length, 0);
    fireEvent.click(buttons[1]);
    assert.deepEqual(opened.mock.calls, [[{
      threadId: message.threadId, runId: "run", taskId: other.taskId, callId: other.callId,
    }]]);
  } finally {
    stop();
  }
});
