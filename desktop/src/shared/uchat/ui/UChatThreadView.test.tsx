// @vitest-environment jsdom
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
      hasKnowledgeBase={false}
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
      hasKnowledgeBase={false}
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
              type: "image",
              source: "/attachments/diagram.png",
              name: "diagram.png",
              mimeType: "image/png",
              assetId: "image-1",
            },
            {
              type: "file",
              source: "/attachments/report.pdf",
              name: "report.pdf",
              mimeType: "application/pdf",
              assetId: "file-1",
            },
          ],
        }),
      ]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      hasKnowledgeBase={false}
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
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => {
    assert.equal(onEditUserMessage.mock.calls.length, 1);
  });
  const submittedParts = onEditUserMessage.mock.calls[0]?.[2] as
    | ChatMessage["parts"]
    | undefined;
  assert.deepEqual(submittedParts?.[0], {
    type: "text",
    text: "first line\nsecond line\nthird line",
  });
  assert.equal(submittedParts?.some((part) => part.type === "image"), false);
  assert.equal(submittedParts?.some((part) => part.type === "file"), true);
});

test("UChatThreadView shows loading skeleton instead of welcome hero while hydrating a persisted thread", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[]}
      composer={{ text: "", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="loading"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      hasKnowledgeBase={false}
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

  assert.ok(screen.getByTestId("uchat-thread-loading-skeleton"));
  assert.equal(screen.queryByText(i18n.t("chat.thread.empty.heading")), null);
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
      hasKnowledgeBase={false}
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
  assert.equal(screen.queryByTestId("uchat-thread-loading-skeleton"), null);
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
      hasKnowledgeBase={false}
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
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        enabled: true,
        submissionAvailability: { enabled: true },
        onSubmit: onAgentSend,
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
    screen.queryByRole("button", { name: i18n.t("chat.thread.agent.run") }),
    null,
  );
});

test("UChatThreadView renders Agent mode through the composer tools slot", () => {
  render(
    <UChatThreadView
      activeThreadId="thread-1"
      title="Thread"
      messages={[]}
      composer={{ text: "hello", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        enabled: false,
        toggleAvailability: { enabled: true },
        onToggle: () => {},
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
      slots={{
        ComposerTools: () => <span>Additional composer tool</span>,
      }}
    />,
  );

  const toggle = screen.getByRole("button", { name: "Return to Agent" });
  const additionalTool = screen.getByText("Additional composer tool");
  const composerSurface = screen.getByRole("textbox").parentElement;
  assert.ok(composerSurface);
  assert.equal(composerSurface.contains(toggle), true);
  assert.equal(composerSurface.contains(additionalTool), true);
});

test("UChatThreadView disables send arrow when Agent is enabled but workspace is unavailable", () => {
  const onAgentSend = vi.fn();
  const onSend = vi.fn();

  render(
    <UChatThreadView
      activeThreadId={null}
      title="Thread"
      messages={[]}
      composer={{ text: "hello", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={onSend}
      agent={{
        enabled: true,
        onSubmit: onAgentSend,
        onApprove: () => {},
        onReject: () => {},
        submissionAvailability: {
          enabled: false,
          disabledReason: "Bind a workspace before using Agent.",
        },
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  const button = screen.getByRole("button", {
    name: i18n.t("chat.thread.actions.send"),
  });
  assert.equal(button.hasAttribute("disabled"), true);
  fireEvent.click(button);
  assert.equal(onAgentSend.mock.calls.length, 0);
  assert.equal(onSend.mock.calls.length, 0);
});

test("UChatThreadView keeps normal send enabled when Agent toggle is off", () => {
  const onAgentSend = vi.fn();
  const onSend = vi.fn();

  render(
    <UChatThreadView
      activeThreadId={null}
      title="Thread"
      messages={[]}
      composer={{ text: "hello", attachments: [] }}
      runStatus={{ type: "idle" }}
      threadStatus="ready"
      capabilities={{ composerActions: [], messagePresentation: {} }}
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={onSend}
      agent={{
        enabled: false,
        onSubmit: onAgentSend,
        onApprove: () => {},
        onReject: () => {},
        submissionAvailability: {
          enabled: false,
          disabledReason: "Bind a workspace before using Agent.",
        },
      }}
      onComposerAction={() => {}}
      threadContextTags={[]}
      resolveAttachmentSource={(value) => value}
    />,
  );

  const button = screen.getByRole("button", {
    name: i18n.t("chat.thread.actions.send"),
  });
  assert.equal(button.hasAttribute("disabled"), false);
  fireEvent.click(button);
  assert.equal(onSend.mock.calls.length, 1);
  assert.equal(onAgentSend.mock.calls.length, 0);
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
      hasKnowledgeBase={false}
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
      hasKnowledgeBase={false}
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
      hasKnowledgeBase={false}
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
      hasKnowledgeBase={false}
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
      hasKnowledgeBase={false}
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
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{ enabled: true, running: true }}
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
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        enabled: true,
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
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        enabled: true,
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
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        enabled: true,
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
      hasKnowledgeBase={false}
      placeholder="Type"
      isSendDisabled={false}
      onComposerTextChange={() => {}}
      onComposerAttachmentsChange={() => {}}
      onSend={() => {}}
      agent={{
        enabled: true,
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
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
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
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    agent={{enabled:true,onApprove,onReject:()=>Promise.resolve()}} threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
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
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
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
    parts:[{type:"data",name:"durable-activity",value:{id:"outcome:run",conversationId:1,kind:"run_outcome",status:"unanswered",effectsUncertain:false}}],
  })]} composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>);
  assert.ok(screen.getByText("Task ended without an answer"));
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
    hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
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
      hasKnowledgeBase={false}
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
      capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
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
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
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
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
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
  rerender(view([{type:"text",id:"entry:8:0",text:"Finished."},{type:"data",name:"durable-activity",value:{id:"outcome:run",kind:"run_outcome",conversationId:1,status:"answered",answerEntryId:8,effectsUncertain:false}}],false));
  expect(screen.queryByText("Model generating…")).toBeNull();
  expect(screen.queryByText("Waiting to retry…")).toBeNull();
  expect(screen.getByText("Finished.")).toBeVisible();
  expect(container.querySelectorAll("[data-uchat-waiting-dots]")).toHaveLength(0);
});

test("disclosure choices survive thread remount and stay scoped to native run", () => {
  const parts: ChatMessage["parts"] = [
    {type:"text",id:"entry:3:0",text:"Preparing."},
    {type:"data",name:"durable-activity",value:{id:"tool:4",kind:"tool",conversationId:1,taskId:4,callId:"call-4",toolId:"delegate_task",status:"completed"}},
    {type:"data",name:"durable-activity",value:{id:"child:5",kind:"child",conversationId:5,taskId:4,parentConversationId:1,parentTaskId:4,status:"completed"}},
    {type:"data",name:"durable-activity",value:{id:"tool:7",kind:"tool",conversationId:5,taskId:7,parentConversationId:1,parentTaskId:4,callId:"call-7",toolId:"read",status:"completed"}},
    {type:"text",id:"entry:9:0",text:"Final answer."},
    {type:"data",name:"durable-activity",value:{id:"outcome:run",kind:"run_outcome",conversationId:1,status:"answered",answerEntryId:9,effectsUncertain:false}},
  ];
  const view=(threadId:string)=><UChatThreadView activeThreadId={threadId} title="Thread"
    messages={[baseAssistantMessage({id:"same-message",threadId,parts,metadata:{agent:{runtime:"durable",runId:"same-run",status:"completed"}}})]}
    composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={v=>v}/>;
  const {rerender}=render(view("A"));
  const header=()=>screen.getByRole("button",{name:"Task completed"});
  const group=()=>screen.getByRole("button",{name:/^Activity · 3/});
  const child=()=>screen.getByRole("button",{name:"Collaborator 1 · Completed"});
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
      capabilities={capabilities} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
      onComposerTextChange={noop} onComposerAttachmentsChange={noop} onSend={noop} onComposerAction={noop}
      threadContextTags={[]} resolveAttachmentSource={identity} slots={slots}
      agent={{enabled:true,running:true,onApprove}} onRegenerate={onRegenerate}/>;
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
    capabilities={{composerActions:[],messagePresentation:{}}} hasKnowledgeBase={false} placeholder="Type" isSendDisabled={false}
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
