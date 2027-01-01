// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import { ChatWorkspacesProvider } from "@/features/chat/components/ChatWorkspacesProvider";
import { UChatThreadListSidebar } from "@/features/chat/components/UChatThreadListSidebar";
import { chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import { DesktopChatRepository } from "@/features/chat/core/protocol";
import { AppChatRuntimeProvider, useChatRuntime } from "@/features/chat/core/runtime";
import { TrajectoryNavigationProvider, useTrajectoryNavigation } from "@/features/trajectory/navigation";
import i18n from "@/shared/i18n";
import { client } from "@/shared/lib/request";
import { ChatRuntime } from "@/shared/uchat/core";
import { UChatRuntimeProvider } from "@/shared/uchat/ui/react";
import { UChatThreadView } from "@/shared/uchat/ui/UChatThreadView";
import { useScheduleThread } from "./useScheduleThread";

vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({ colorTheme: "warm-neutral", themeMode: "light" }),
}));

const originalAdapter = client.defaults.adapter;
const load = vi.fn<(url: string, before?: string) => unknown>();
const approve = vi.fn();
const run = vi.fn();
const failed = vi.fn();
const target = { threadId: "report", runId: "bound-run", assistantMessageId: "answer" };
const pending = { ...target, approvalId: "approval", toolCallId: "f".repeat(64) };
const report = {
  id: target.threadId, title: "每周五稳定性草稿", schedulePlanId: "plan",
  workspaceId: "work", createdAt: "2026-12-26", updatedAt: "2026-12-26", status: "active",
};
const answer = {
  id: target.assistantMessageId, role: "assistant", createdAt: report.createdAt,
  metadata: { agent: { runtime: "durable", runId: target.runId, status: "completed" } },
  parts: [{ type: "text", text: "Original report" }],
};
const waiting = {
  ...answer,
  metadata: { agent: { ...answer.metadata.agent, status: "waiting_approval",
    pendingApproval: { id: pending.approvalId, toolId: "read", reason: "Read note.txt" } } },
  parts: [{ type: "data", name: "durable-activity", value: {
    id: "tool:3", taskId: 3, kind: "tool", conversationId: 1, callId: pending.toolCallId,
    status: "approval_wait", toolId: "read",
  } }],
};

beforeEach(() => {
  client.defaults.adapter = async config => ({
    data: { success: true, data: await load(config.url!.split("?")[0], config.params?.beforeMessageId) },
    status: 200, statusText: "OK", headers: {}, config,
  });
});
afterEach(() => {
  cleanup();
  client.defaults.adapter = originalAdapter;
  vi.resetAllMocks();
});

type Target = Parameters<ReturnType<typeof useScheduleThread>>[0];

function Results({ item, signal }: { item: Target; signal: AbortSignal }) {
  const open = useScheduleThread();
  return <button onClick={() => void open(item, signal).catch(failed)}>Open result</button>;
}

function Thread() {
  const navigation = useTrajectoryNavigation();
  const thread = useChatRuntime().getThread(target.threadId)!;
  return <UChatThreadView activeThreadId={thread.id} focus={navigation?.focus} title={thread.title}
    messages={thread.messages} composer={{ text: "", attachments: [] }} runStatus={{ type: "idle" }}
    threadStatus="ready" capabilities={{}} placeholder="Type" isSendDisabled={false}
    agent={{ onApprove: approve }} onComposerTextChange={vi.fn()} onComposerAttachmentsChange={vi.fn()}
    onSend={vi.fn()} onComposerAction={vi.fn()} threadContextTags={[]} resolveAttachmentSource={s => s} />;
}

function openResult(item: Target) {
  const chat = new ChatRuntime({ repository: new DesktopChatRepository(() => undefined), runDriver: { run } });
  const workbench = new WorkbenchRuntime();
  workbench.activateSession(chatWorkbenchThreadSessionId(target.threadId));
  workbench.setAuxiliaryVisible(true);
  workbench.activateSession(chatWorkbenchThreadSessionId("previous"));
  workbench.setAuxiliaryVisible(true);
  const request = new AbortController();
  render(
    <MemoryRouter initialEntries={["/settings"]}>
      <WorkbenchRuntimeProvider runtime={workbench}>
        <UChatRuntimeProvider runtime={chat}>
          <Routes>
            <Route path="/settings" element={<Results item={item} signal={request.signal} />} />
            <Route path="/chat" element={<TrajectoryNavigationProvider><Thread /></TrajectoryNavigationProvider>} />
          </Routes>
        </UChatRuntimeProvider>
      </WorkbenchRuntimeProvider>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText("Open result"));
  return { chat, workbench, request };
}

it("finds the bound run on an older page, including receipts without a message ID", async () => {
  const newer = { ...answer, id: "newer", parts: [{ type: "text", text: "Later reply" }],
    metadata: { agent: { ...answer.metadata.agent, runId: "later" } } };
  load.mockImplementation((_, before) => ({
    ...report, messageCount: 2, messages: before ? [answer] : [newer],
    historyPage: before ? {} : { previousMessageId: answer.id },
  }));
  const { chat, workbench } = openResult({ threadId: target.threadId, runId: target.runId });
  await waitFor(() => expect(document.activeElement).toHaveAttribute("data-uchat-message-id", answer.id));
  expect(chat.getState().activeThreadId).toBe(report.id);
  expect(workbench.getActiveSessionId()).toBe(chatWorkbenchThreadSessionId(report.id));
  expect(workbench.store.getState().auxiliaryVisible).toBe(false);
  expect(chat.getThread(report.id)?.metadata?.schedulePlanId).toBe(report.schedulePlanId);
  expect(load.mock.calls).toEqual([["/threads/report", undefined], ["/threads/report", newer.id]]);
  expect(run).not.toHaveBeenCalled();
});

it("focuses the exact pending call and leaves approval to the original UChat controller", async () => {
  load.mockReturnValue({ ...report, messages: [waiting] });
  openResult(pending);
  await waitFor(() => expect(document.activeElement).toHaveAttribute("data-uchat-approval-id", pending.approvalId));
  expect(approve).not.toHaveBeenCalled();
  const approval = within(document.activeElement as HTMLElement);
  fireEvent.click(approval.getByRole("button", { name: i18n.t("common.actions.approve") }));
  await waitFor(() => expect(approve).toHaveBeenCalledWith(target.runId, pending.approvalId));
  expect(run).not.toHaveBeenCalled();
});

it.each([
  { runId: "other" }, { assistantMessageId: "missing" }, { approvalId: "stale" }, { toolCallId: "old" },
])("refuses a mismatched run, message or approval %j", async mismatch => {
  load.mockReturnValue({ ...report, messages: [waiting] });
  const { chat, workbench } = openResult({ ...pending, ...mismatch });
  await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(chat.getState().activeThreadId).toBeNull();
  expect(workbench.getActiveSessionId()).toBe(chatWorkbenchThreadSessionId("previous"));
  expect(workbench.store.getState().auxiliaryVisible).toBe(true);
  expect(approve).not.toHaveBeenCalled();
});

it("discards a closed results view before navigation", async () => {
  load.mockReturnValue({ ...report, messages: [answer] });
  const { chat, request } = openResult(target);
  request.abort();
  await waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
  expect(chat.getState().activeThreadId).toBeNull();
  expect(screen.getByText("Open result")).toBeInTheDocument();
});

it("folds only scheduled threads, retains ordinary ordering and keeps results searchable", async () => {
  const common = { createdAt: "2026-12-25", status: "active" };
  const rows = [
    { ...common, id: "first", title: "旧对话", updatedAt: "2026-12-23" },
    report,
    { ...common, id: "second", title: "新对话", updatedAt: "2026-12-25" },
  ];
  load.mockImplementation(url => url === "/threads" ? rows : [{ id: "work", name: "项目" }]);
  render(
    <MemoryRouter>
      <WorkbenchRuntimeProvider runtime={new WorkbenchRuntime()}>
        <AppChatRuntimeProvider sessionKey={1}>
          <ChatWorkspacesProvider><UChatThreadListSidebar /></ChatWorkspacesProvider>
        </AppChatRuntimeProvider>
      </WorkbenchRuntimeProvider>
    </MemoryRouter>,
  );
  const group = await screen.findByRole("button", { name: "定时任务记录" });
  expect(group).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText(/每周五/)).not.toBeInTheDocument();
  expect(screen.getAllByText(/^[新旧]对话$/).map(node => node.textContent)).toEqual(["新对话", "旧对话"]);
  fireEvent.click(group);
  expect(screen.getByText(report.title)).toBeInTheDocument();
  fireEvent.click(group);
  fireEvent.click(screen.getByText(i18n.t("chat.sidebar.tools.search")));
  expect(await screen.findByText(report.title)).toBeInTheDocument();
});
