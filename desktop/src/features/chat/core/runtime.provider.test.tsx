// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { ChatRuntime } from "@/shared/uchat/core";
import {
  AppChatRuntimeProvider,
  useChatRuntime,
  useChatRuntimeSelector,
  useChatThreadDraftState,
} from "./runtime";

const runtimeAdapterMocks = vi.hoisted(() => ({
  repositoryConstructions: 0,
  listThreads: vi.fn(async (): Promise<{ id: string; title: string }[]> => []),
  getThread: vi.fn(),
  getCreateThreadInput: undefined as undefined | (() => unknown),
}));

vi.mock("./protocol", () => ({
  DesktopChatRepository: class DesktopChatRepository {
    constructor(getCreateThreadInput: () => unknown) {
      runtimeAdapterMocks.repositoryConstructions += 1;
      runtimeAdapterMocks.getCreateThreadInput = getCreateThreadInput;
    }

    listThreads = runtimeAdapterMocks.listThreads;
    getThread = runtimeAdapterMocks.getThread;
  },
  DesktopChatRunDriver: class DesktopChatRunDriver {},
  DesktopChatAttachmentDriver: class DesktopChatAttachmentDriver {},
}));

vi.mock("./runtimePolicies", () => ({
  createDesktopThreadCreationPolicy: () => ({}),
  createDesktopComposerActions: () => [],
  desktopMessagePresentationHints: {},
  desktopSendLifecyclePolicy: {},
  desktopThreadSelectionPolicy: { autoSelectAfterLoad: "none" },
}));

vi.mock("../adapters/chatMediaOrchestration", () => ({
  createChatMediaLifecyclePolicy: (policy: unknown) => policy,
}));

function StateProbe({ label }: { label: string }) {
  const runtime = useChatRuntime();
  const media = useChatRuntimeSelector(state => state.threads[0]?.messages[0]?.metadata?.media);
  const composerText = useChatRuntimeSelector((state) => state.composer.text);
  const attachmentCount = useChatRuntimeSelector(
    (state) => state.composer.attachments.length,
  );
  const runStatus = useChatRuntimeSelector((state) => state.runStatuses["thread-1"]?.type ?? "idle");
  const activeRunThreadId = useChatRuntimeSelector(
    (state) => state.runStatuses["thread-1"]?.type === "running" ? "thread-1" : null,
  );
  const {
    draftRoleId,
    draftAgentExecutionStrength,
    setDraftAgentExecutionStrength,
    setDraftRoleId,
    resetDraft,
  } = useChatThreadDraftState();

  return (
    <div>
      <div data-testid="surface-label">{label}</div>
      <div data-testid="has-media">{String(Boolean(media))}</div>
      <button type="button" onClick={() => void runtime.selectThread("thread-1")}>open-thread</button>
      <div data-testid="composer-text">{composerText}</div>
      <div data-testid="attachment-count">{attachmentCount}</div>
      <div data-testid="draft-role">{draftRoleId ?? ""}</div>
      <div data-testid="draft-strength">{draftAgentExecutionStrength??"inherit"}</div>
      <button type="button" onClick={()=>setDraftAgentExecutionStrength("high")}>high-strength</button>
      <div data-testid="run-status">{runStatus}</div>
      <div data-testid="active-run-thread-id">{activeRunThreadId ?? ""}</div>
      <button type="button" onClick={() => runtime.setComposerText("draft text")}>
        set-composer
      </button>
      <button type="button" onClick={() => setDraftRoleId("role-1")}>
        set-role
      </button>
      <button type="button" onClick={() => resetDraft()}>
        reset-draft
      </button>
      <button
        type="button"
        onClick={() =>
          runtime.setComposerAttachments([
            new File(["draft"], "draft.txt", { type: "text/plain" }),
          ])
        }
      >
        set-attachment
      </button>
    </div>
  );
}

beforeEach(() => {
  runtimeAdapterMocks.repositoryConstructions = 0;
  runtimeAdapterMocks.listThreads.mockClear();
  runtimeAdapterMocks.getThread.mockClear();
  runtimeAdapterMocks.getCreateThreadInput = undefined;
  globalThis.localStorage.clear();
});

test("AgentRun running updates preserve the owning thread for the running UI", async () => {
  const thread = { id: "thread-1", title: "Thread" };
  runtimeAdapterMocks.listThreads.mockResolvedValueOnce([thread]);
  runtimeAdapterMocks.getThread.mockResolvedValueOnce({ ...thread, messages: [] });
  render(
    <AppChatRuntimeProvider sessionKey="user-1">
      <StateProbe label="chat" />
    </AppChatRuntimeProvider>,
  );

  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1));

  window.dispatchEvent(
    new CustomEvent("uichat:agent-run-updated", {
      detail: {
        run: {
          id: "run-1",
          threadId: "thread-1",
          userId: 1,
          status: "running",
          traceId: "trace-1",
          createdAt: "2026-10-01T00:00:00.000Z",
          updatedAt: "2026-10-01T00:00:01.000Z",
        },
      },
    }),
  );

  await waitFor(() => {
    expect(screen.getByTestId("run-status")).toHaveTextContent("running");
    expect(screen.getByTestId("active-run-thread-id")).toHaveTextContent("thread-1");
  });
});

test("a delayed AgentRun event cannot restore an absent thread", async () => {
  render(<AppChatRuntimeProvider sessionKey="user-1"><StateProbe label="chat" /></AppChatRuntimeProvider>);
  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1));
  window.dispatchEvent(new CustomEvent("uichat:agent-run-updated", {
    detail: { run: { id: "run-1", threadId: "thread-1", status: "running" } },
  }));
  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(2));
  expect(runtimeAdapterMocks.getThread).not.toHaveBeenCalled();
  expect(screen.getByTestId("run-status")).toHaveTextContent("idle");
});

test("after media cleanup the retained conversation reloads and keeps its unsent draft", async () => {
  const thread = { id: "thread-1", title: "Thread" };
  const message = { id: "m", role: "assistant", parts: [], status: "complete" };
  runtimeAdapterMocks.listThreads.mockResolvedValueOnce([thread]).mockResolvedValueOnce([thread]);
  runtimeAdapterMocks.getThread
    .mockResolvedValueOnce({ ...thread, messages: [{ ...message, metadata: { media: { image: "old" } } }] })
    .mockResolvedValueOnce({ ...thread, messages: [message] });
  render(<AppChatRuntimeProvider sessionKey="user-1"><StateProbe label="chat" /></AppChatRuntimeProvider>);
  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText("open-thread"));
  await waitFor(() => expect(screen.getByTestId("has-media")).toHaveTextContent("true"));
  fireEvent.click(screen.getByText("set-composer"));
  window.dispatchEvent(new CustomEvent("uichat:threads-cleaned", { detail: { mediaChanged: true } }));
  await waitFor(() => expect(runtimeAdapterMocks.getThread).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId("has-media")).toHaveTextContent("false");
  expect(screen.getByTestId("composer-text")).toHaveTextContent("draft text");
});

test("desktop integration preserves runtime and business drafts for the same session", async () => {
  const cancelSendSpy = vi.spyOn(ChatRuntime.prototype, "dispose");
  const { rerender } = render(
    <AppChatRuntimeProvider sessionKey="user-1">
      <StateProbe label="chat" />
    </AppChatRuntimeProvider>,
  );

  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "set-composer" }));
  fireEvent.click(screen.getByRole("button", { name: "set-role" }));
  fireEvent.click(screen.getByRole("button", { name: "set-attachment" }));

  rerender(
    <AppChatRuntimeProvider sessionKey="user-1">
      <StateProbe label="settings-return" />
    </AppChatRuntimeProvider>,
  );

  expect(screen.getByTestId("surface-label")).toHaveTextContent("settings-return");
  expect(screen.getByTestId("composer-text")).toHaveTextContent("draft text");
  expect(screen.getByTestId("attachment-count")).toHaveTextContent("1");
  expect(screen.getByTestId("draft-role")).toHaveTextContent("role-1");
  expect(runtimeAdapterMocks.repositoryConstructions).toBe(1);
  expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1);
  expect(runtimeAdapterMocks.getThread).not.toHaveBeenCalled();
  expect(cancelSendSpy).not.toHaveBeenCalled();
  cancelSendSpy.mockRestore();
});

test("desktop integration does not duplicate runtime listeners on repeated route renders", async () => {
  const addEventListenerSpy = vi.spyOn(window, "addEventListener");
  const { rerender } = render(
    <AppChatRuntimeProvider sessionKey="user-1">
      <StateProbe label="chat" />
    </AppChatRuntimeProvider>,
  );

  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1));
  const listenerCountAfterMount = addEventListenerSpy.mock.calls.length;

  for (let index = 0; index < 20; index += 1) {
    rerender(
      <AppChatRuntimeProvider sessionKey="user-1">
        <StateProbe label={`route-${index}`} />
      </AppChatRuntimeProvider>,
    );
  }

  expect(addEventListenerSpy).toHaveBeenCalledTimes(listenerCountAfterMount);
  expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1);
  addEventListenerSpy.mockRestore();
});

test("desktop integration resets runtime and business drafts for a different session", async () => {
  const cancelSendSpy = vi.spyOn(ChatRuntime.prototype, "dispose");
  const { rerender } = render(
    <AppChatRuntimeProvider sessionKey="user-1">
      <StateProbe label="user-1" />
    </AppChatRuntimeProvider>,
  );

  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "set-composer" }));
  fireEvent.click(screen.getByRole("button", { name: "set-role" }));
  fireEvent.click(screen.getByRole("button", { name: "set-attachment" }));

  rerender(
    <AppChatRuntimeProvider sessionKey="user-2">
      <StateProbe label="user-2" />
    </AppChatRuntimeProvider>,
  );

  await waitFor(() => expect(runtimeAdapterMocks.listThreads).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId("composer-text")).toBeEmptyDOMElement();
  expect(screen.getByTestId("attachment-count")).toHaveTextContent("0");
  expect(screen.getByTestId("draft-role")).toBeEmptyDOMElement();
  expect(runtimeAdapterMocks.repositoryConstructions).toBe(2);
  expect(cancelSendSpy).toHaveBeenCalledTimes(1);
  cancelSendSpy.mockRestore();
});

test("draft strength reaches first creation input and resets to inheritance",async()=>{
  render(<AppChatRuntimeProvider sessionKey="user-1"><StateProbe label="chat"/></AppChatRuntimeProvider>);
  expect(runtimeAdapterMocks.getCreateThreadInput?.()).toEqual(expect.objectContaining({agentExecutionStrength:null}));
  fireEvent.click(screen.getByRole("button",{name:"high-strength"}));
  expect(runtimeAdapterMocks.getCreateThreadInput?.()).toEqual(expect.objectContaining({agentExecutionStrength:"high"}));
  fireEvent.click(screen.getByRole("button",{name:"reset-draft"}));
  expect(screen.getByTestId("draft-strength")).toHaveTextContent("inherit");
  expect(runtimeAdapterMocks.getCreateThreadInput?.()).toEqual(expect.objectContaining({agentExecutionStrength:null}));
});
