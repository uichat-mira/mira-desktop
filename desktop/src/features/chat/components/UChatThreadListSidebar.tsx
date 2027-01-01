"use client";

import { startTemporaryChat } from "../core/temporary";
import { message } from "@/shared/ui/Message";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useChatRuntime,
  useChatRuntimeSelector,
  useChatThreadDraftState,
} from "@/features/chat/core/runtime";
import type { ChatSidebarEntry, ChatThreadSummary } from "@/shared/uchat/core";
import { UChatSidebarView } from "@/shared/uchat/ui";
import { Modal } from "@/shared/ui";
import type { ChatWorkspace } from "@/shared/api/thread";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import { UChatSidebarToolsModal } from "./UChatSidebarToolsModal";
import { useChatWorkspaceList, useOpenCreateWorkspace } from "./ChatWorkspacesProvider";
import {
  activateExistingChatWorkbenchSession,
  activateFreshChatWorkbenchWelcomeSession,
  discardDeletedChatWorkbenchSession,
} from "../core/workbenchScope";

type WorkspaceGroup = {
  id: string;
  name: string;
  rootPath?: string | null;
  isDefault?: boolean;
  threads: ChatThreadSummary[];
};

const sortByUpdatedAtDesc = (left: { updatedAt: string }, right: { updatedAt: string }) =>
  right.updatedAt.localeCompare(left.updatedAt);

// Legacy rows can retain a reserved name even when their root path no longer matches.
const isSystemDefaultWorkspace = (
  workspace: Pick<ChatWorkspace, "isDefault" | "name">,
) =>
  workspace.isDefault ||
  workspace.name === "Default Workspace" ||
  workspace.name === "Mira BASE";

export function UChatThreadListSidebar() {
  const { t, i18n } = useTranslation();
  const runtime = useChatRuntime();
  const workbenchRuntime = useWorkbenchRuntime();
  const { resetDraft } = useChatThreadDraftState();
  const allThreads = useChatRuntimeSelector((state) => state.threads);
  const threads = useMemo(()=>allThreads.filter(item=>!item.metadata?.temporary),[allThreads]);
  const runStatuses = useChatRuntimeSelector((state) => state.runStatuses);
  const activeThreadId = useChatRuntimeSelector((state) => state.activeThreadId);
  const threadListStatus = useChatRuntimeSelector((state) => state.threadListStatus);
  const capabilities = useChatRuntimeSelector((state) => state.capabilities);
  const openCreateWorkspace = useOpenCreateWorkspace();
  const { workspaces, removeWorkspace, retryLoad } = useChatWorkspaceList();
  const [toolsModalMode, setToolsModalMode] = useState<"search" | null>(null);
  const [workspaceInput, setWorkspaceInput] = useState("");

  const { workspaceGroups, regular, scheduled } = useMemo(() => {
    const groups = new Map<string, WorkspaceGroup>();
    const regular: ChatThreadSummary[] = [];
    const scheduled: ChatThreadSummary[] = [];
    for (const workspace of workspaces) {
      if (!isSystemDefaultWorkspace(workspace)) {
        groups.set(workspace.id, { ...workspace, threads: [] });
      }
    }
    for (const thread of threads) {
      const plan = thread.metadata?.schedulePlanId;
      if (typeof plan === "string" && plan) {
        scheduled.push(thread);
        continue;
      }
      regular.push(thread);
      if (thread.workspaceId) groups.get(thread.workspaceId)?.threads.push(thread);
    }
    for (const group of groups.values()) group.threads.sort(sortByUpdatedAtDesc);
    return { workspaceGroups: Array.from(groups.values()), regular, scheduled: scheduled.sort(sortByUpdatedAtDesc) };
  }, [workspaces, threads]);

  const temporary = !!allThreads.find(item=>item.id===activeThreadId)?.metadata?.temporary;
  const sidebarEntries = useMemo<ChatSidebarEntry[]>(
    () => [
      ...(!temporary ? [{id:"temporary-chat",label:t("chat.sidebar.temporary")}] : []),
      { id: "chat-search", label: t("chat.sidebar.tools.search") },
    ],
    [t,temporary],
  );

  const handleCreateThread = () => {
    // The one welcome draft still owns its pending admission until it becomes
    // a persisted thread. Do not reset it while preparation is in flight.
    if (runtime.isThreadBusy(null)) {
      runtime.enterWelcomeState();
      return;
    }
    activateFreshChatWorkbenchWelcomeSession(workbenchRuntime);
    resetDraft();
    runtime.enterWelcomeState();
    runtime.store.getState().resetComposer();
  };

  const handleSelectThread = async (threadId: string) => {
    activateExistingChatWorkbenchSession(workbenchRuntime, threadId);
    resetDraft();
    await runtime.selectThread(threadId);
  };

  const handleArchiveThread = async (threadId: string) => {
    if (!capabilities.archiveThread) return;
    await runtime.archiveThread(threadId);
  };

  const handleDeleteThread = async (threadId: string) => {
    if (!capabilities.deleteThread) return;
    Modal.confirm({
      title: t("chat.sidebar.threadDeleteTitle"),
      description: t("chat.sidebar.threadDeleteDescription"),
      confirmText: t("chat.sidebar.threadDeleteConfirm"),
      tone: "danger",
      onConfirm: async () => {
        await runtime.deleteThread(threadId);
        discardDeletedChatWorkbenchSession(workbenchRuntime, threadId);
      },
    });
  };

  const handleSidebarEntryClick = async (entry: ChatSidebarEntry) => {
    if (entry.id === "temporary-chat") {
      try { await startTemporaryChat(runtime); }
      catch { message.error(t("chat.sidebar.temporaryFailed")); }
      return;
    }
    if (entry.id === "chat-search") {
      setToolsModalMode("search");
      return;
    }
  };

  const handleWorkspaceDelete = async (workspaceId: string) => {
    Modal.confirm({
      title: t("chat.sidebar.workspaceDeleteTitle"),
      description: t("chat.sidebar.workspaceDeleteDescription"),
      confirmText: t("chat.sidebar.workspaceDeleteConfirm"),
      tone: "danger",
      onConfirm: () => removeWorkspace(workspaceId),
    });
  };

  return (
    <>
      <UChatSidebarView
        threads={regular}
        secondaryHistory={{
          label: i18n.language?.startsWith("en") ? "Scheduled runs" : "定时任务记录",
          threads: scheduled,
        }}
        activeThreadId={activeThreadId}
        runStatuses={runStatuses}
        threadListStatus={threadListStatus}
        capabilities={capabilities}
        sidebarEntries={sidebarEntries}
        workspaceGroups={workspaceGroups}
        onCreateThread={handleCreateThread}
        onCreateWorkspace={openCreateWorkspace}
        onRetryWorkspaces={retryLoad}
        onSidebarEntryClick={handleSidebarEntryClick}
        onToggleWorkspaceGroup={() => {}}
        onDeleteWorkspace={handleWorkspaceDelete}
        onSelectThread={handleSelectThread}
        onArchiveThread={handleArchiveThread}
        onDeleteThread={handleDeleteThread}
      />

      <UChatSidebarToolsModal
        mode={toolsModalMode}
        open={toolsModalMode !== null}
        threads={threads}
        activeThreadId={activeThreadId}
        workspaceSelection={null}
        workspaceInput={workspaceInput}
        isWorkspaceLoading={false}
        isWorkspaceSubmitting={false}
        onWorkspaceInputChange={setWorkspaceInput}
        onWorkspaceApply={() => {}}
        onSelectThread={handleSelectThread}
        onClose={() => setToolsModalMode(null)}
      />
    </>
  );
}
