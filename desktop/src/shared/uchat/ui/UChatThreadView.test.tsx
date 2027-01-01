// @vitest-environment jsdom
import { VirtuosoMockContext } from "react-virtuoso";
import assert from "node:assert/strict";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import "@/shared/i18n";
import i18n from "@/shared/i18n";
import { UChatThreadView } from "./UChatThreadView";
import type { ChatMessage } from "../core";
import type { UChatMessageExtensionProps } from "./UChatThreadSlots";

beforeAll(async () => {
  await i18n.changeLanguage("en-US");
});

afterAll(async () => {
  await i18n.changeLanguage("zh-CN");
});

vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({
    colorTheme: "warm-neutral",
    themeMode: "light",
    setColorTheme: () => {},
    setThemeMode: () => {},
    themePresets: [],
  }),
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
  toolTrace: overrides.toolTrace,
  errorMessage: overrides.errorMessage,
});

const baseUserMessage = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: overrides.id ?? "user-1",
  threadId: overrides.threadId ?? "thread-1",
  role: "user",
  parts: overrides.parts ?? [{ type: "text", text: "question" }],
  createdAt: overrides.createdAt ?? "2025-01-01T00:00:00.000Z",
  parentId: overrides.parentId ?? null,
  status: overrides.status ?? "complete",
  metadata: overrides.metadata,
});

test("UChatThreadView hides legacy tool trace card when execution trace parts exist", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          parts: [
            {
              type: "data",
              name: "execution-node",
              value: {
                nodeId: "tool-1",
                nodeType: "tool",
                phase: "done",
                label: "web_search",
                summary: "web_search completed",
                details: {
                  toolName: "web_search",
                },
              },
            },
            { type: "text", text: "answer" },
          ],
          toolTrace: [
            {
              toolCallId: "tool-1",
              toolName: "web_search",
              status: "succeeded",
              output: { provider: "tavily", results: [{ title: "Today" }] },
            },
          ],
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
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
    />,
  );

  assert.ok(screen.getByText("web_search"));
  assert.equal(screen.queryByText("Tool Calls"), null);
});

test("UChatThreadView mounts named message extensions in content and action positions", () => {
  function TestMessageExtensions({
    message,
    placement,
  }: UChatMessageExtensionProps) {
    return (
      <span data-testid={`message-extension-${placement}`}>
        {message.id}:{placement}
      </span>
    );
  }

  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[baseAssistantMessage()]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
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
      slots={{ MessageExtensions: TestMessageExtensions }}
    />,
  );

  const answer = screen.getByText("answer");
  const contentExtension = screen.getByTestId("message-extension-content");
  assert.ok(
    answer.compareDocumentPosition(contentExtension) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.equal(
    screen.getByTestId("message-extension-actions").textContent,
    "assistant-1:actions",
  );
});

test("UChatThreadView keeps attachments functional in the compact user message editor", async () => {
  const onEditUserMessage = vi.fn();
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseUserMessage({
          parts: [
            { type: "text", text: "question" },
            {
              type: "file",
              source: "/attachments/report.pdf",
              name: "report.pdf",
              mimeType: "application/pdf",
              assetId: "file-1",
            },
            {
              type: "image",
              source: "/attachments/diagram.png",
              name: "diagram.png",
              mimeType: "image/png",
              assetId: "image-1",
            },
          ],
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      onEditUserMessage={onEditUserMessage}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));

  const editor = screen.getByPlaceholderText("Edit");
  assert.equal(editor.getAttribute("rows"), "1");
  fireEvent.change(editor, {
    target: { value: "first line\nsecond line\nthird line" },
  });
  assert.equal(
    (editor as HTMLTextAreaElement).value,
    "first line\nsecond line\nthird line",
  );
  assert.ok(screen.getByRole("img", { name: "diagram.png" }));
  assert.ok(screen.getByText("report.pdf"));
  assert.ok(screen.getByRole("button", { name: "Reset" }));
  assert.ok(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  assert.equal(screen.queryByRole("img", { name: "diagram.png" }), null);
  fireEvent.change(editor, { target: { value: "edited after removal" } });
  assert.equal(screen.queryByRole("img", { name: "diagram.png" }), null);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => {
    assert.equal(onEditUserMessage.mock.calls.length, 1);
  });
  const submittedParts = onEditUserMessage.mock.calls[0]?.[2] as
    | ChatMessage["parts"]
    | undefined;
  assert.deepEqual(submittedParts?.[0], {
    type: "text",
    text: "edited after removal",
  });
  assert.equal(submittedParts?.some((part) => part.type === "image"), false);
  assert.equal(submittedParts?.some((part) => part.type === "file"), true);
});

test("image labels survive editing when the source has no filename", async () => {
  const message = baseUserMessage({
    parts: [
      { type: "text", text: "question" },
      { type: "image", source: "/attachments/", name: " " },
      { type: "image", source: "/attachments/report.png?version=2" },
    ],
  });
  render(
    <UChatThreadView
      activeThreadId="thread-1" title="Thread" messages={[message]}
      composer={{ text: "", attachments: [] }} runStatus={{ type: "idle" }}
      threadStatus="ready" capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type" isSendDisabled={false} onComposerTextChange={vi.fn()}
      onComposerAttachmentsChange={vi.fn()} onSend={vi.fn()} onEditUserMessage={vi.fn()}
      onComposerAction={vi.fn()} threadContextTags={[]} resolveAttachmentSource={(value) => value}
    />,
  );
  expect(screen.getByRole("img", { name: "Image attachment" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByText("Image attachment")).toBeInTheDocument();
  expect(screen.getByText("report.png")).toBeInTheDocument();
  try {
    await act(async () => { await i18n.changeLanguage("zh-CN"); });
    expect(screen.getByText("图片附件")).toBeInTheDocument();
  } finally {
    await act(async () => { await i18n.changeLanguage("en-US"); });
  }
});

function threadView(id: string, loading = false) {
  return (
    <UChatThreadView
      activeThreadId={id}
      title="Thread"
      messages={loading ? [] : [baseAssistantMessage({ threadId: id })]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus={loading ? "loading" : "ready"}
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
}

test("thread loading waits 500ms for the full viewport skeleton and fades only the requested history", () => {
  vi.useFakeTimers();
  const animate = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  try {
    const { container, rerender } = render(threadView("a", true));
    const skeleton = () => screen.queryByTestId("uchat-thread-loading-skeleton");
    assert.ok(container.querySelector('[aria-busy="true"]'));
    assert.equal(skeleton(), null);
    assert.equal(screen.queryByText(i18n.t("chat.thread.empty.heading")), null);
    act(() => vi.advanceTimersByTime(450));
    rerender(threadView("b", true));
    act(() => vi.advanceTimersByTime(499));
    assert.equal(skeleton(), null);
    act(() => vi.advanceTimersByTime(1));
    assert.ok(skeleton());
    rerender(threadView("b"));
    assert.equal(skeleton(), null);
    expect(animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: "ease-out" });
    rerender(threadView("a"));
    expect(animate).toHaveBeenCalledTimes(1);
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.useRealTimers();
  }
});

test("welcome submission slides only the composer from its measured position", () => {
  const animate = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  try {
    const first = (id: string | null, messages: ChatMessage[]) => (
      <UChatThreadView {...threadView("new").props} activeThreadId={id} messages={messages}
        composer={{ text: "Hello", attachments: [] }} runStatus={{ type: id ? "running" : "idle" }} />
    );
    const { rerender } = render(first(null, []));
    const editor = screen.getByPlaceholderText("Type");
    let top = 280;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top, 600, 120));
    try {
      fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
      top = 640;
      rerender(first("new", []));
      expect(screen.getByPlaceholderText("Type")).toBe(editor);
      expect(animate).toHaveBeenCalledWith(
        [{ transform: "translateY(-360px)" }, { transform: "translateY(0)" }],
        expect.objectContaining({ duration: 240 }),
      );
      rerender(first("new", [baseUserMessage(), baseAssistantMessage()]));
      rerender(threadView("cached"));
      expect(animate).toHaveBeenCalledTimes(1);
    } finally {
      rect.mockRestore();
    }
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "animate", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

test("late scroll events from following a reply do not hide its new receipt or pull a reader back", () => {
  vi.useFakeTimers();
  try {
    const { container, rerender } = render(threadView("a"));
    const viewport = container.querySelector<HTMLElement>("[aria-busy]")!;
    let height = 1200, top = 0;
    Object.defineProperties(viewport, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 400); } },
    });
    act(() => vi.advanceTimersByTime(32));
    assert.equal(top, 800);
    // The receipt is measured after the previous frame scrolled to the old
    // bottom, before the browser reports that programmatic scroll.
    height += 100;
    rerender(threadView("a"));
    fireEvent.scroll(viewport);
    act(() => vi.advanceTimersByTime(32));
    assert.equal(top, 900);

    // Chromium can anchor down by 50px when the next turn adds 148px,
    // dispatching scroll before the first scheduled tail frame.
    height += 148;
    rerender(threadView("a"));
    viewport.scrollTop = 950;
    fireEvent.scroll(viewport);
    act(() => vi.advanceTimersByTime(32));
    assert.equal(top, 1048);

    viewport.scrollTop = 620;
    fireEvent.scroll(viewport);
    height += 100;
    rerender(threadView("a"));
    act(() => vi.advanceTimersByTime(32));
    assert.equal(top, 620);
  } finally {
    vi.useRealTimers();
  }
});

test("switching threads restores a reader and follows a growing tail independently", () => {
  const { container, rerender } = render(threadView("a"));
  const viewport = container.querySelector<HTMLElement>("[aria-busy]")!;
  let height = 1200;
  Object.defineProperties(viewport, {
    clientHeight: { value: 400 },
    scrollHeight: { get: () => height },
  });
  viewport.scrollTop = 235;
  fireEvent.scroll(viewport);
  rerender(threadView("b"));
  assert.equal(viewport.scrollTop, height);
  viewport.scrollTop = 800;
  fireEvent.scroll(viewport);
  rerender(threadView("a"));
  assert.equal(viewport.scrollTop, 235);
  height = 1800;
  rerender(threadView("b"));
  assert.equal(viewport.scrollTop, height);
  rerender(threadView("a", true));
  rerender(threadView("a"));
  assert.equal(viewport.scrollTop, 235);
});

test("UChatThreadView still shows welcome hero for the draft welcome state", () => {
  const { container } = render(
    <UChatThreadView
      activeThreadId={null}
      title="Thread"
      messages={[]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="idle"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  const heroImage = container.querySelector('img[src*="welcome-astronaut-hero.png"]');
  assert.ok(heroImage);
  assert.equal(container.querySelector('[aria-busy="true"]'), null);
});

test("UChatThreadView still shows legacy tool trace card when no execution trace exists", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          toolTrace: [
            {
              toolCallId: "tool-1",
              toolName: "web_search",
              status: "succeeded",
              output: { provider: "tavily", results: [{ title: "Today" }] },
            },
          ],
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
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
    />,
  );

  assert.ok(screen.getByText("Tool Calls"));
});

test("UChatThreadView calls onAgentSend when the Agent button is clicked", () => {
  const onAgentSend = vi.fn();

  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[]}
      composer={{ text: "hello", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={onAgentSend}
      agent={{
        onApprove: () => {},
        onReject: () => {},
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  assert.equal(i18n.t("chat.thread.actions.send"), "Send");
  const submit = screen.getByRole("button", {
    name: "Send",
  });
  fireEvent.click(submit);
  assert.equal(onAgentSend.mock.calls.length, 1);
  assert.equal(
    screen.queryByRole("button", { name: /Run in Agent mode|以智能体模式运行/ }),
    null,
  );
});

test("UChatThreadView keeps composer tools without a mode switch", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[]}
      composer={{ text: "hello", attachments: [] }}
      runStatus={{ type: "idle" }}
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
      slots={{
        ComposerTools: () => <span>Additional composer tool</span>,
      }}
    />,
  );

  assert.equal(screen.queryByRole("button", { name: /Return to Agent|Compatibility Chat/ }), null);
  const additionalTool = screen.getByText("Additional composer tool");
  const composerSurface = screen.getByRole("textbox").parentElement;
  assert.ok(composerSurface);
  assert.equal(composerSurface.contains(additionalTool), true);
});

test("UChatThreadView renders the ComposerTools slot", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[]}
      composer={{ text: "hello", attachments: [] }}
      runStatus={{ type: "idle" }}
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
      slots={{
        ComposerTools: () => <span>Injected composer tools</span>,
      }}
    />,
  );

  assert.ok(screen.getByText("Injected composer tools"));
});

test("UChatThreadView renders app-owned composer suggestions above the composer", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[]}
      composer={{ text: "$", attachments: [] }}
      runStatus={{ type: "idle" }}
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
      composerSuggestion={<span>Agent skill suggestions</span>}
    />,
  );

  const composerSurface = screen.getByRole("textbox").parentElement;
  const suggestion = screen.getByText("Agent skill suggestions");
  assert.equal(composerSurface?.contains(suggestion), false);
  assert.equal(
    composerSurface?.parentElement?.contains(suggestion),
    true,
  );
});

test("UChatThreadView exposes workspace submenu actions from composer menu", async () => {
  const user = userEvent.setup();

  render(
    <UChatThreadView
      activeThreadId={null}
      title="Thread"
      messages={[]}
      composer={{ text: "hello", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{
        composerActions: [
          {
            id: "workspace-actions",
            kind: "menu",
            label: "Workspace",
            title: "Workspace actions",
            children: [
              {
                id: "workspace-add-thread",
                kind: "command",
                label: "Add to workspace",
                title: "Add thread to workspace",
              },
              {
                id: "workspace-create",
                kind: "command",
                label: "Create workspace",
                title: "Create workspace",
              },
            ],
          },
        ],
        messagePresentation: {},
      }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Composer menu" }));
  await user.hover(screen.getByRole("menuitem", { name: "Workspace" }));

  assert.ok(await screen.findByRole("menuitem", { name: "Add to workspace" }));
  assert.ok(screen.getByRole("menuitem", { name: "Create workspace" }));
});

test("UChatThreadView renders blocked agent status", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          metadata: {
            agent: {
              status: "blocked",
              errorMessage: "Agent run did not produce an answer.",
            },
          },
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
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
    />,
  );

  assert.ok(screen.getByText(i18n.t("chat.thread.agent.blockedTitle")));
  assert.ok(screen.getByText("Agent run did not produce an answer."));
});

test("UChatThreadView renders failed agent status when failure card is not present", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          metadata: {
            agent: {
              status: "failed",
              errorMessage: "Agent tool execution failed.",
            },
          },
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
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
    />,
  );

  assert.ok(screen.getByText(i18n.t("chat.thread.agent.failedTitle")));
  assert.ok(screen.getByText("Agent tool execution failed."));
});

test("UChatThreadView shows agent running copy for streaming agent reply", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          status: "streaming",
          parts: [],
          metadata: {
            agent: {
              status: "completed",
            },
          },
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "running" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{ running: true }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  assert.ok(screen.getByText(i18n.t("chat.thread.agent.running")));
});

test("UChatThreadView shows approve and reject actions for waiting approval agent messages", () => {
  const onApproveAgentRun = vi.fn();

  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          metadata: {
            agent: {
              status: "waiting_approval",
              runId: "run-1",
              pendingApproval: {
                toolId: "terminal",
                reason: "需要人工审批后继续。",
              },
            },
          },
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        onApprove: onApproveAgentRun,
        onReject: () => Promise.resolve(),
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  assert.ok(screen.getByRole("button", { name: "Approve" }));
  assert.ok(screen.getByRole("button", { name: "Reject" }));
});

test("UChatThreadView calls approve action for waiting approval agent messages", async () => {
  const onApproveAgentRun = vi.fn(() => Promise.resolve());

  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          metadata: {
            agent: {
              status: "waiting_approval",
              runId: "run-1",
              pendingApproval: {
                toolId: "terminal",
                reason: "需要人工审批后继续。",
              },
            },
          },
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        onApprove: onApproveAgentRun,
        onReject: () => Promise.resolve(),
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await Promise.resolve();
  });

  assert.equal(onApproveAgentRun.mock.calls.length, 1);
  assert.deepEqual(onApproveAgentRun.mock.calls[0], ["run-1"]);
});

test("UChatThreadView calls reject action for waiting approval agent messages", async () => {
  const onRejectAgentRun = vi.fn(() => Promise.resolve());

  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          metadata: {
            agent: {
              status: "waiting_approval",
              runId: "run-1",
              pendingApproval: {
                toolId: "terminal",
                reason: "需要人工审批后继续。",
              },
            },
          },
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        onApprove: () => Promise.resolve(),
        onReject: onRejectAgentRun,
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await Promise.resolve();
  });

  assert.equal(onRejectAgentRun.mock.calls.length, 1);
  assert.deepEqual(onRejectAgentRun.mock.calls[0], ["run-1"]);
});

test("UChatThreadView shows inline error and re-enables buttons when approval fails", async () => {
  const onApproveAgentRun = vi.fn(
    () => Promise.reject(new Error("审批服务暂时不可用")),
  );

  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[
        baseAssistantMessage({
          metadata: {
            agent: {
              status: "waiting_approval",
              runId: "run-1",
              pendingApproval: {
                toolId: "terminal",
                reason: "需要人工审批后继续。",
              },
            },
          },
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        onApprove: onApproveAgentRun,
        onReject: () => Promise.resolve(),
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  });

  await waitFor(() => {
    assert.ok(screen.getByText("审批服务暂时不可用"));
  });
  assert.equal(screen.getByRole("button", { name: "Approve" }).hasAttribute("disabled"), false);
  assert.equal(screen.getByRole("button", { name: "Reject" }).hasAttribute("disabled"), false);
});

test("Durable assistant displays native text and tool anchors in message order",()=>{
  render(<UChatThreadView activeThreadId="thread-1" title="Thread" messages={[baseAssistantMessage({parts:[
    {type:"text",id:"entry:3:0",text:"Checking the note."},
    {type:"data",name:"durable-activity",value:{id:"tool:4",kind:"tool",conversationId:1,taskId:4,callId:"read-4",toolId:"read",status:"completed",entryId:8}},
    {type:"text",id:"entry:9:0",text:"Finished the note."},
  ]})]} composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
  const first=screen.getByText("Checking the note.");
  const tool=screen.getByText("Read file");
  const last=screen.getByText("Finished the note.");
  assert.ok(first.compareDocumentPosition(tool)&Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(tool.compareDocumentPosition(last)&Node.DOCUMENT_POSITION_FOLLOWING);
});

test("Durable approval is reachable with exact identity even when activity is collapsed", async () => {
  const onApprove = vi.fn(() => Promise.resolve());
  const child = { id: "child:5", kind: "child", conversationId: 5, taskId: 3, parentConversationId: 1, parentTaskId: 3, status: "started" };
  const tool = { id: "tool:7", kind: "tool", conversationId: 5, taskId: 7, parentConversationId: 1, parentTaskId: 3, callId: "call-7", toolId: "edit", status: "approval_wait" };
  const { container } = render(<UChatThreadView activeThreadId="thread-1" title="Thread" messages={[baseAssistantMessage({
    status:"streaming",
    parts:[{type:"data",name:"durable-activity",value:child},{type:"data",name:"durable-activity",value:tool}],
    metadata:{agent:{runtime:"durable",status:"waiting_approval",runId:"native-run",pendingApproval:{id:"exact-approval",toolId:"edit",reason:"Manual approval"}}},
  })]} composer={{text:"",attachments:[]}} runStatus={{type:"running"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    agent={{onApprove,onReject:()=>Promise.resolve()}} threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
  const group=screen.getByRole("button",{name:"Activity · 2"});
  assert.ok(container.querySelector('[data-durable-status="approval_wait"]'));
  fireEvent.click(group);
  assert.ok(screen.getByText("1 Awaiting approval"));
  assert.equal(screen.queryByText("Agent is running..."),null);
  await act(async()=>{fireEvent.click(screen.getByRole("button",{name:"Approve"}));});
  assert.deepEqual(onApprove.mock.calls,[["native-run","exact-approval"]]);
});

test("Durable direct answer does not create extra activity, legacy trace or settlement cards",()=>{
  const {container}=render(<UChatThreadView activeThreadId="thread-1" title="Thread" messages={[baseAssistantMessage({parts:[
    {type:"text",id:"entry:1:0",text:"Direct answer."},
    {type:"data",name:"durable-activity",value:{id:"outcome:run",conversationId:1,kind:"run_outcome",status:"answered",answerEntryId:1,effectsUncertain:false}},
    {type:"data",name:"durable-activity",value:{kind:"tool",raw:{reasoning:"PRIVATE"}}},
  ]})]} composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
  assert.ok(screen.getByText("Direct answer."));
  assert.equal(container.querySelector("[data-durable-activity-group]"),null);
  assert.equal(container.querySelector("[data-durable-outcome]"),null);
  assert.equal(screen.queryByText("PRIVATE"),null);
});


test("Durable terminal failure is expressed once without the redundant legacy failure card",()=>{
  render(<UChatThreadView activeThreadId="thread-1" title="Thread" messages={[baseAssistantMessage({
    status:"error",metadata:{agent:{runtime:"durable",status:"failed",runId:"native-run"}},
    parts:[
      {type:"data",name:"durable-activity",value:{id:"thinking:1",kind:"model_thinking",conversationId:1,entryId:1,committed:true,text:"Checking before failure."}},
      {type:"data",name:"durable-activity",value:{id:"outcome:run",conversationId:1,kind:"run_outcome",status:"unanswered",effectsUncertain:false}},
    ],
  })]} composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
  expect(screen.getByText("Task ended without an answer")).toBeVisible();
  expect(screen.getByText("Checking before failure.")).toBeVisible();
  assert.equal(screen.queryByText("Agent failed"),null);
});

test("Durable workspace links use the resource slot; external links and literal code retain normal Markdown behavior", async () => {
  const onReference = vi.fn();
  render(<UChatThreadView
    activeThreadId="thread-1" title="Thread"
    messages={[baseAssistantMessage({parts:[
      {type:"data",name:"durable-binding",value:{runId:"run-1"}},
      {type:"text",id:"native:1",text:"[Report](#mira-workspace/报告%201.svg) [Website](https://example.org)\n\n\`[literal](#mira-workspace/hidden.txt)\`"},
    ]})]}
    composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}}
    placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={value=>value}
    slots={{WorkspaceReferenceLink:({message,href,children})=><button onClick={()=>onReference(message,href)}>{children}</button>}}
  />);
  const link=await screen.findByRole("button",{name:"Report"});
  fireEvent.click(link);
  assert.deepEqual(onReference.mock.calls,[[{id:"assistant-1",threadId:"thread-1"},"#mira-workspace/%E6%8A%A5%E5%91%8A%201.svg"]]);
  assert.ok(screen.getByRole("button",{name:"Website"}).hasAttribute("data-streamdown"));
  assert.equal(screen.queryByRole("button",{name:"literal"}),null);
});

test("web links use the host slot alongside workspace references in durable Markdown", async () => {
  const handle = vi.fn();
  render(<UChatThreadView
    activeThreadId="thread-1" title="Thread"
    messages={[baseAssistantMessage({parts:[
      {type:"data",name:"durable-binding",value:{runId:"run-1"}},
      {type:"text",id:"native:1",text:"[Report](#mira-workspace/report.svg) [Docs](https://example.org/doc?q=1#title)"},
    ]})]}
    composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}}
    placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={value=>value}
    slots={{
      WorkspaceReferenceLink:({href,children})=><span data-reference={href}>{children}</span>,
      WebLink:({href,threadId,children})=><button onClick={()=>handle(threadId,href)}>{children}</button>,
    }}
  />);
  fireEvent.click(await screen.findByRole("button",{name:"Docs"}));
  expect(handle).toHaveBeenCalledWith("thread-1","https://example.org/doc?q=1#title");
  expect(screen.getByText("Report")).toHaveAttribute("data-reference","#mira-workspace/report.svg");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("SMOKE-01 hides only the active assistant actions until settlement, including restored approval", () => {
  const Extension = ({ message, placement }: UChatMessageExtensionProps) =>
    placement === "actions" ? <span data-testid={`actions-${message.id}`}>media actions</span> : null;
  const historical = baseAssistantMessage({ id: "history" });
  const view = (message: ChatMessage, running: boolean) => (
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[historical, baseUserMessage(), message]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: running ? "running" : "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      onRegenerate={() => {}}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
      slots={{ MessageExtensions: Extension }}
    />
  );
  const current = baseAssistantMessage({ id: "current", status: "streaming" });
  const { rerender } = render(view(current, true));
  const regenerate = () => screen.getAllByRole("button", { name: i18n.t("chat.thread.actions.regenerate") });
  assert.ok(screen.getByTestId("actions-history"));
  assert.equal(screen.queryByTestId("actions-current"), null);
  assert.equal(regenerate().length, 1);
  rerender(view({ ...current, status: "complete" }, true));
  assert.equal(screen.queryByTestId("actions-current"), null);
  rerender(view({ ...current, status: "complete", metadata: { agent: { status: "waiting_approval" } } }, false));
  assert.equal(screen.queryByTestId("actions-current"), null);
  rerender(view({ ...current, status: "complete" }, false));
  assert.ok(screen.getByTestId("actions-current"));
  assert.equal(regenerate().length, 2);
  for (const status of ["cancelled", "error"] as const) {
    rerender(view({ ...current, status }, false));
    assert.ok(screen.getByTestId("actions-current"));
    assert.equal(regenerate().length, 2);
  }
});

test("Durable terminal answer stays outside the process disclosure and exact focus reveals the process", async () => {
  const parts: ChatMessage["parts"] = [
    {type:"text",id:"entry:3:0",text:"Preparing the work."},
    {type:"data",name:"durable-activity",value:{id:"tool:4",kind:"tool",conversationId:1,taskId:4,callId:"call-4",toolId:"read",status:"completed"}},
    {type:"text",id:"entry:9:0",text:"First final paragraph."},
    {type:"text",id:"entry:9:1",text:"Second final paragraph."},
  ];
  const outcome: ChatMessage["parts"][number] = {type:"data",name:"durable-activity",value:{id:"outcome:run",conversationId:1,kind:"run_outcome",status:"answered",answerEntryId:9,effectsUncertain:false,elapsedMs:38400}};
  const view = (message:ChatMessage,focus?:{threadId:string;messageId:string;textId:string;requestId:number}) =>
    <UChatThreadView activeThreadId="thread-1" title="Thread" messages={[message]} focus={focus}
      composer={{text:"",attachments:[]}} runStatus={{type:message.status==="streaming"?"running":"idle"}} threadStatus="ready"
      capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
      onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
      threadContextTags={[]} resolveAttachmentSource={v=>v}/>;
  const {container,rerender}=render(view(baseAssistantMessage({parts,status:"streaming"})));
  const processText=screen.getByText("Preparing the work.");
  const finalText=screen.getByText("First final paragraph.");
  expect(processText).toBeVisible();
  expect(finalText).toBeVisible();
  expect(container.querySelector("[data-uchat-turn-process]")).toBeNull();
  const complete=baseAssistantMessage({parts:[...parts,outcome]});
  rerender(view(complete));
  const header=screen.getByRole("button",{name:"Task completed, 38 seconds elapsed"});
  expect(header).toHaveAttribute("aria-expanded","false");
  expect(processText).not.toBeVisible();
  expect(screen.getByText("Read file")).not.toBeVisible();
  expect(finalText).toBeVisible();
  expect(screen.getByText("Second final paragraph.")).toBeVisible();
  expect(screen.getByText("Preparing the work.")).toBe(processText);
  fireEvent.click(header);
  expect(processText).toBeVisible();
  fireEvent.click(header);
  expect(processText).not.toBeVisible();
  rerender(view(complete,{threadId:"thread-1",messageId:"assistant-1",textId:"entry:3:0",requestId:1}));
  await waitFor(()=>expect(processText).toBeVisible());
  expect(header).toHaveAttribute("aria-expanded","true");
  expect(finalText).toBeVisible();
});

test("Recovered tool failure is collapsed with a native final answer but remains inspectable", () => {
  const {container}=render(<UChatThreadView activeThreadId="thread-1" title="Thread" messages={[baseAssistantMessage({parts:[
    {type:"text",id:"entry:3:0",text:"Trying a tool."},
    {type:"data",name:"durable-activity",value:{id:"tool:4",kind:"tool",conversationId:1,taskId:4,callId:"call-4",toolId:"read",status:"failed"}},
    {type:"text",id:"entry:9:0",text:"Recovered answer."},
    {type:"data",name:"durable-activity",value:{id:"outcome:run",conversationId:1,kind:"run_outcome",status:"answered",answerEntryId:9,effectsUncertain:false}},
  ]})]} composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
  const header = screen.getByRole("button",{name:"Task completed"});
  expect(header).toHaveAttribute("aria-expanded","false");
  expect(screen.getByText("Trying a tool.")).not.toBeVisible();
  expect(container.querySelector('[data-durable-status="failed"]')).not.toBeVisible();
  fireEvent.click(header);
  expect(screen.getByText("Trying a tool.")).toBeVisible();
  expect(container.querySelector('[data-durable-status="failed"]')).toBeVisible();
  expect(screen.getByText("Recovered answer.")).toBeVisible();
});

test("native live generation remains visible after public prose and disappears at settlement",()=>{
  const generation={type:"data",name:"durable-activity",value:{id:"generation:1:5:1",kind:"generation",conversationId:1,taskId:5,attempt:1,status:"generating"}} as const;
  const prose={type:"text",id:"partial:1:5:1:0",text:"I will create it."} as const;
  const view=(parts:ChatMessage["parts"],running:boolean)=><UChatThreadView activeThreadId="thread-1" title="Thread"
    messages={[baseAssistantMessage({parts,status:running?"streaming":"complete"})]}
    composer={{text:"",attachments:[]}} runStatus={{type:running?"running":"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>;
  const {container,rerender}=render(view([],true));
  expect(container.querySelectorAll("[data-uchat-waiting-dots]")).toHaveLength(1);
  rerender(view([generation,prose],true));
  const status=container.querySelector("[data-durable-generation-id]")!;
  expect(status).toBeVisible();
  expect(status.querySelector(".sr-only")).toHaveTextContent("Model generating…");
  expect(container.querySelectorAll("[data-uchat-waiting-dots]")).toHaveLength(1);
  expect(screen.getByText(prose.text).compareDocumentPosition(status)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  rerender(view([{...generation,value:{...generation.value,status:"retrying"}}],true));
  expect(screen.getByText("Waiting to retry…")).toBeVisible();
  expect(container.querySelectorAll("[data-uchat-waiting-dots]")).toHaveLength(0);
  rerender(view([{...generation,value:{...generation.value,status:"deferred"}}],true));
  expect(screen.getByText("Waiting for the model…")).toBeVisible();
  rerender(view([generation,{type:"data",name:"durable-activity",value:{
    id:"thinking:1:2:1",kind:"model_thinking",conversationId:1,taskId:2,attempt:1,committed:false,text:"Checking"
  }}],true));
  expect(screen.getByText("Checking")).toBeVisible();
  const processWindow = screen.getByText("Checking").closest("[data-uchat-process-viewport]");
  expect(processWindow).not.toBeNull();
  rerender(view([{type:"data",name:"durable-activity",value:{
    id:"thinking:8",kind:"model_thinking",conversationId:1,entryId:8,committed:true,text:"Checked"
  }},{type:"text",id:"entry:8:1",text:"Done"},{type:"data",name:"durable-activity",value:{
    id:"outcome:run",kind:"run_outcome",conversationId:1,status:"answered",answerEntryId:8,effectsUncertain:false
  }}],false));
  expect(screen.queryByText("Checking")).toBeNull();
  const header = screen.getByRole("button", { name: "Task completed" });
  expect(header).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("Checked")).not.toBeVisible();
  expect(screen.getByText("Checked").closest("[data-uchat-process-viewport]")).toBe(processWindow);
  expect(screen.getByText("Done").closest("[data-uchat-process-viewport]")).toBeNull();
  expect(screen.getByText("Done")).toBeVisible();
  fireEvent.click(header);
  expect(screen.getByText("Checked")).toBeVisible();
  rerender(view([{type:"text",id:"entry:8:0",text:"Finished."},{type:"data",name:"durable-activity",value:{id:"outcome:run",kind:"run_outcome",conversationId:1,status:"answered",answerEntryId:8,effectsUncertain:false}}],false));
  expect(screen.queryByText("Model generating…")).toBeNull();
  expect(screen.queryByText("Waiting to retry…")).toBeNull();
  expect(screen.getByText("Finished.")).toBeVisible();
  expect(container.querySelectorAll("[data-uchat-waiting-dots]")).toHaveLength(0);
});

test("disclosure choices survive thread remount and stay scoped to native run", () => {
  const parts: ChatMessage["parts"] = [
    {type:"text",id:"entry:3:0",text:"Preparing."},
    {type:"data",name:"durable-activity",value:{id:"thinking:3",kind:"model_thinking",conversationId:1,entryId:3,committed:true,text:"Checking tools."}},
    {type:"data",name:"durable-activity",value:{id:"tool:4",kind:"tool",conversationId:1,taskId:4,callId:"call-4",toolId:"delegate_task",status:"completed"}},
    {type:"data",name:"durable-activity",value:{id:"child:5",kind:"child",conversationId:5,taskId:4,parentConversationId:1,parentTaskId:4,status:"completed"}},
    {type:"data",name:"durable-activity",value:{id:"tool:7",kind:"tool",conversationId:5,taskId:7,parentConversationId:1,parentTaskId:4,callId:"call-7",toolId:"read",status:"completed"}},
    {type:"text",id:"entry:9:0",text:"Final answer."},
    {type:"data",name:"durable-activity",value:{id:"outcome:run",kind:"run_outcome",conversationId:1,status:"answered",answerEntryId:9,effectsUncertain:false}},
  ];
  const view=(threadId:string)=><UChatThreadView activeThreadId={threadId} title="Thread"
    messages={[baseAssistantMessage({id:"same-message",threadId,parts,metadata:{agent:{runtime:"durable",runId:"same-run",status:"completed"}}})]}
    composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>;
  const {rerender}=render(view("A"));
  const header=()=>screen.getByRole("button",{name:"Task completed"});
  const group=()=>screen.getByRole("button",{name:/^Activity · 3/});
  const child=()=>screen.getByRole("button",{name:"Collaborator 1 · Completed"});
  expect(header()).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(header()); fireEvent.click(child());
  expect(screen.getByText("Read file")).toBeVisible();
  fireEvent.click(group());
  expect(screen.getByText("Read file")).not.toBeVisible();
  rerender(view("B"));
  expect(header()).toHaveAttribute("aria-expanded","false");
  fireEvent.click(header());
  expect(group()).toHaveAttribute("aria-expanded","true");
  expect(child()).toHaveAttribute("aria-expanded","false");
  rerender(view("A"));
  expect(header()).toHaveAttribute("aria-expanded","true");
  expect(group()).toHaveAttribute("aria-expanded","false");
  fireEvent.click(group());
  expect(child()).toHaveAttribute("aria-expanded","true");
  expect(screen.getByText("Checking tools.")).toBeVisible();
  expect(screen.getByText("Read file")).toBeVisible();
});

test("unchanged history avoids repeated row work during live output, without freezing new callbacks or approvals", async () => {
  const history = baseAssistantMessage({id:"history",parts:[{type:"text",text:"Stable historical answer."}]});
  const pending = baseAssistantMessage({id:"pending",parentId:"user-pending",parts:[{type:"text",text:"Approval request."}],
    metadata:{agent:{runtime:"durable",runId:"pending-run",status:"waiting_approval",pendingApproval:{id:"approval-id",toolId:"edit"}}}});
  const current = baseAssistantMessage({id:"current",parentId:"user-current",status:"streaming",parts:[{type:"text",text:"Live text."}]});
  const Extension = vi.fn(({message}:UChatMessageExtensionProps)=><span data-testid={"extension-"+message.id}/>);
  const slots = {MessageExtensions:Extension};
  const noop=()=>{};
  const identity=(value:string)=>value;
  const capabilities={composerActions:[],messagePresentation:{}};
  const approve=vi.fn();
  const nextApprove=vi.fn();
  const view=(live:ChatMessage, draft:string, onApprove=approve, onRegenerate?: (id:string)=>void)=>
    <UChatThreadView activeThreadId="thread-1" title="Thread" messages={[history,pending,live]}
      composer={{text:draft,attachments:[]}} runStatus={{type:"running"}} threadStatus="ready"
      capabilities={capabilities} placeholder="Type" isSendDisabled={false}
      onComposerTextChange={noop} onComposerAttachmentsChange={noop} onSend={noop} onComposerAction={noop}
      threadContextTags={[]} resolveAttachmentSource={identity} slots={slots}
      agent={{running:true,onApprove}} onRegenerate={onRegenerate}/>;
  const {rerender}=render(view(current,""));
  const node=screen.getByText("Stable historical answer.");
  Extension.mockClear();
  rerender(view({...current,parts:[{type:"text",text:"Live text. More."}]},"typed",nextApprove));
  expect(Extension.mock.calls.some(([props])=>props.message.id===history.id)).toBe(false);
  expect(screen.getByText("Stable historical answer.")).toBe(node);
  expect(screen.getByText("Live text. More.")).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:i18n.t("common.actions.approve")}));
  await waitFor(()=>expect(nextApprove).toHaveBeenCalledWith("pending-run","approval-id"));
  expect(approve).not.toHaveBeenCalled();
  const regenerate=vi.fn();
  rerender(view(current,"",nextApprove,regenerate));
  fireEvent.click(screen.getByRole("button",{name:i18n.t("chat.thread.actions.regenerate")}));
  expect(regenerate).toHaveBeenCalledWith(history.id);
});

test("user and assistant bubbles fill available message width without role-specific caps",()=>{
  const {container}=render(<UChatThreadView activeThreadId="thread-1" title="Thread"
    messages={[baseUserMessage(),baseAssistantMessage()]}
    composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
  const user=container.querySelector("[data-uchat-user-bubble]")!;
  const assistant=container.querySelector("[data-uchat-assistant-bubble]")!;
  expect(user).toHaveClass("w-full","max-w-full");
  expect(user.parentElement).toHaveClass("w-full","min-w-0");
  expect(user).toHaveClass("items-end");
  expect(user.querySelector("[data-uchat-user-content]")).toHaveClass("w-fit","max-w-full","min-w-0");
  expect(assistant).toHaveClass("w-full","max-w-full");
  expect(assistant.parentElement).toHaveClass("flex-1","min-w-0");
  expect(user.className+user.parentElement!.className+assistant.parentElement!.className).not.toMatch(/max-w-\[/);
});

test("one process viewport spans thinking, public commentary and later tools, excluding the answer", () => {
  const data = (value: object) => ({type:"data" as const, name:"durable-activity", value:{conversationId:1,...value}});
  const parts: ChatMessage["parts"] = [
    data({kind:"model_thinking",id:"thinking:1",entryId:1,committed:true,text:"First thought"}),
    {type:"text",id:"entry:1:1",text:"I will check the standings."},
    data({kind:"tool",id:"tool:2",taskId:2,callId:"a",toolId:"read",status:"failed"}),
    data({kind:"model_thinking",id:"thinking:3",entryId:3,committed:true,text:"Second thought"}),
    data({kind:"tool",id:"tool:4",taskId:4,callId:"b",toolId:"read",status:"completed"}),
    {type:"text",id:"entry:5:0",text:"Final standings."},
  ];
  const view = (running:boolean) => <UChatThreadView activeThreadId="thread-1" title="Thread"
    messages={[baseAssistantMessage({status:running?"streaming":"complete",parts:running?parts:[...parts,
      data({kind:"run_outcome",id:"outcome:run",status:"answered",answerEntryId:5,effectsUncertain:false})]})]}
    composer={{text:"",attachments:[]}} runStatus={{type:running?"running":"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>;
  const {container,rerender} = render(view(true));
  const viewport = container.querySelector("[data-uchat-process-viewport]")!;
  for (const running of [true,false]) {
    if (!running) {
      rerender(view(false));
      expect(viewport).not.toBeVisible();
      expect(screen.getByText("Final standings.")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Task completed" }));
    }
    expect(container.querySelectorAll("[data-uchat-process-viewport]")).toHaveLength(1);
    expect(viewport).toBeVisible();
    expect(viewport).toContainElement(screen.getByText("I will check the standings."));
    expect(viewport.querySelectorAll("[data-durable-thinking]")).toHaveLength(2);
    expect(viewport.querySelectorAll("[data-durable-activity-id]")).toHaveLength(2);
    expect(viewport).not.toContainElement(screen.getByText("Final standings."));
  }
});

test("long histories mount a window and resolve exact offscreen focus only once", async () => {
  const messages = Array.from({ length: 501 }, (_, i) => baseAssistantMessage({
    id: "m" + i, threadId: "A", parentId: "p" + i,
    parts: [
      { type: "text", id: "entry:1:0", text: "Reply " + i },
      { type: "data", name: "durable-activity", value: {
        id: "outcome:" + i, conversationId: 1, kind: "run_outcome",
        status: "answered", answerEntryId: 1, effectsUncertain: false,
      } },
    ],
  }));
  const focus = { threadId: "A", requestId: 1, messageId: "m31", textId: "entry:1:0" };
  const view = (request?: typeof focus, list = messages) => (
    <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 96 }}>
      <UChatThreadView {...threadView("A").props} messages={list} focus={request} />
    </VirtuosoMockContext.Provider>
  );
  const { container, rerender } = render(view());
  const row = (id: string) => container.querySelector('[data-uchat-message-id="' + id + '"]');
  await waitFor(() => expect(row("m500")).toBeInTheDocument());
  expect(row("m31")).toBeNull();
  expect(container.querySelectorAll("[data-uchat-message-id]").length).toBeLessThan(25);
  rerender(view(focus));
  await waitFor(() => expect(row("m31")?.querySelector('[data-durable-text-id="entry:1:0"]')).toHaveFocus());
  const input = screen.getByPlaceholderText("Type");
  input.focus();
  rerender(view({ ...focus }, [...messages, baseAssistantMessage({ id: "m501", threadId: "A" })]));
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(document.activeElement).toBe(input);
  rerender(view({ ...focus, requestId: 2, messageId: "m480" }));
  rerender(threadView("B"));
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(document.activeElement).not.toHaveTextContent("Reply 480");
});

test("an initial trajectory jump waits until the measured row becomes visible", async () => {
  const messages = Array.from({ length: 80 }, (_, i) => baseAssistantMessage({
    id: "cold-" + i, threadId: "A", parentId: "parent-" + i,
  }));
  const { container } = render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 96 }}>
      <UChatThreadView {...threadView("A").props} messages={messages}
        focus={{ threadId: "A", messageId: "cold-12", requestId: 2 }} />
    </VirtuosoMockContext.Provider>,
  );
  const viewport = container.querySelector<HTMLElement>("[aria-busy]")!;
  viewport.style.visibility = "hidden";
  const row = await waitFor(() => {
    const item = container.querySelector('[data-uchat-message-id="cold-12"]');
    expect(item).toBeInTheDocument();
    return item!;
  });
  await act(async () => { await new Promise(requestAnimationFrame); });
  expect(row).not.toHaveFocus();
  viewport.style.visibility = "visible";
  await waitFor(() => expect(row).toHaveFocus());
});

test("recycling an edited row keeps the draft and removed images without taking focus", async () => {
  const messages = Array.from({ length: 90 }, (_, i) => baseAssistantMessage({
    id: "m" + i, threadId: "A", parentId: "p" + i,
  }));
  messages.push(baseUserMessage({
    id: "editing", threadId: "A", parts: [
      { type: "text", text: "original" },
      { type: "image", name: "draft.png", source: "/draft.png", mimeType: "image/png", assetId: "img" },
    ],
  }));
  const submit = vi.fn();
  const view = (focus?: { threadId: string; messageId: string; requestId: number }) => (
    <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 96 }}>
      <UChatThreadView {...threadView("A").props} messages={messages} focus={focus} onEditUserMessage={submit} />
    </VirtuosoMockContext.Provider>
  );
  const { container, rerender } = render(view());
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  fireEvent.change(screen.getByPlaceholderText("Edit"), { target: { value: "keep this draft" } });
  rerender(view({ threadId: "A", messageId: "m4", requestId: 1 }));
  await waitFor(() => expect(screen.queryByPlaceholderText("Edit")).toBeNull());
  // Bring the edited row back with a jump to its neighbor.
  rerender(view({ threadId: "A", messageId: "m89", requestId: 2 }));
  await waitFor(() => expect(container.querySelector('[data-uchat-message-id="m89"]')).toHaveFocus());
  expect(screen.getByPlaceholderText("Edit")).toHaveValue("keep this draft");
  expect(screen.queryByRole("img", { name: "draft.png" })).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});
