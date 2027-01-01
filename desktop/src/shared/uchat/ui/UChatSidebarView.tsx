"use client";

import { ChevronDown, ChevronRight, Folder, FolderOpen, MoreHorizontal, Loader2, Plus, MessageSquareDashed, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChatSidebarEntry, ChatThreadSummary, ChatRunStatus } from "../core";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import Tooltip from "@/shared/ui/Tooltip";

type ChatWorkspaceGroup = {
  id: string;
  name: string;
  rootPath?: string | null;
  isDefault?: boolean;
  threads: ChatThreadSummary[];
  collapsed?: boolean;
};

const THREAD_TITLE_MAX_CHARS = 7;

const threadMenuButtonClassName =
  "mr-0.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[8px] border border-transparent bg-transparent text-text-secondary transition-all duration-150 hover:bg-surface-secondary/70 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 data-[state=open]:opacity-100";

const threadTitleButtonClassName =
  "flex min-w-0 flex-1 overflow-hidden text-left focus-visible:outline-none";

// The two section overlines ("workspaces", "history") share one row geometry so
// the groups keep the same vertical rhythm. They stay visually quiet: a filled
// hover surface reads as a form control, while these rows are only disclosure
// headers, so affordance is the pointer plus a one-step text-colour lift.
const sectionHeaderRowClassName =
  "mb-2 flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-ui-control px-1 text-left text-text-tertiary transition-colors hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20";

const sectionHeaderLabelClassName =
  "text-xs font-medium uppercase tracking-[0.18em]";

const sectionHeaderChevronClassName =
  "inline-flex h-4 w-4 shrink-0 items-center justify-center transition-transform duration-200 ease-out";

const formatThreadTitle = (title: string) => {
  const normalized = title.trim();
  const chars = Array.from(normalized);
  if (chars.length <= THREAD_TITLE_MAX_CHARS) {
    return normalized;
  }

  return `${chars.slice(0, THREAD_TITLE_MAX_CHARS).join("")}...`;
};

function ThreadActionsMenu({
  threadId,
  isActive,
  capabilities,
  onArchiveThread,
  onDeleteThread,
}: {
  threadId: string;
  isActive: boolean;
  capabilities: {
    archiveThread?: boolean;
    deleteThread?: boolean;
  };
  onArchiveThread: (threadId: string) => void | Promise<void>;
  onDeleteThread: (threadId: string) => void | Promise<void>;
}) {
  const { t } = useTranslation();

  if (!capabilities.archiveThread && !capabilities.deleteThread) {
    return null;
  }

  return (
    <DropdownMenu
      trigger={
        <button
          type="button"
          aria-label={t("common.actions.more")}
          className={`${threadMenuButtonClassName} ${
            isActive ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          <MoreHorizontal className="size-4" />
        </button>
      }
      items={[
        ...(capabilities.archiveThread
          ? [
              {
                id: "archive",
                label: t("chat.sidebar.archive"),
              },
            ]
          : []),
        ...(capabilities.deleteThread
          ? [
              {
                id: "delete",
                label: t("chat.sidebar.delete"),
                tone: "danger" as const,
              },
            ]
          : []),
      ]}
      onSelect={(item) => {
        if (item.id === "archive") {
          void onArchiveThread(threadId);
          return;
        }
        if (item.id === "delete") {
          void onDeleteThread(threadId);
        }
      }}
      align="end"
      sideOffset={4}
    />
  );
}

// UChatSidebarView is the pure presentational sidebar for thread creation,
// selection, archiving, and deletion.
export function UChatSidebarView({
  threads,
  activeThreadId,
  runStatuses = {},
  threadListStatus,
  capabilities,
  sidebarEntries,
  workspaceGroups,
  secondaryHistory,
  onCreateThread,
  onCreateWorkspace,
  onRetryWorkspaces,
  onSidebarEntryClick,
  onToggleWorkspaceGroup,
  onDeleteWorkspace,
  onSelectThread,
  onArchiveThread,
  onDeleteThread,
}: {
  threads: ChatThreadSummary[];
  activeThreadId: string | null;
  runStatuses?: Record<string, ChatRunStatus>;
  threadListStatus: "idle" | "loading" | "ready" | "error";
  capabilities: {
    archiveThread?: boolean;
    deleteThread?: boolean;
  };
  sidebarEntries?: ChatSidebarEntry[];
  workspaceGroups?: ChatWorkspaceGroup[];
  secondaryHistory?: { label: string; threads: ChatThreadSummary[] };
  onCreateThread: () => void | Promise<void>;
  onCreateWorkspace?: () => void | Promise<void>;
  onRetryWorkspaces?: () => void;
  onSidebarEntryClick?: (entry: ChatSidebarEntry) => void | Promise<void>;
  onToggleWorkspaceGroup?: (workspaceId: string) => void | Promise<void>;
  onDeleteWorkspace?: (workspaceId: string) => void | Promise<void>;
  onSelectThread: (threadId: string) => void | Promise<void>;
  onArchiveThread: (threadId: string) => void | Promise<void>;
  onDeleteThread: (threadId: string) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [collapsedWorkspaceIds, setCollapsedWorkspaceIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [isHistoryCollapsed, setHistoryCollapsed] = useState(false);
  const [secondaryCollapsed, setSecondaryCollapsed] = useState(true);

  const workspaceList = workspaceGroups ?? [];
  const hasWorkspaceSection = workspaceList.length > 0 || Boolean(onCreateWorkspace);
  const hasWorkspaceGroups = workspaceList.length > 0;

  // Only threads in visible groups leave history. Default or missing workspaces
  // must not hide their threads, and run-status updates need no regrouping.
  const visibleThreads = useMemo(() => {
    const grouped = new Set<string>();
    for (const group of workspaceGroups ?? []) {
      for (const thread of group.threads) grouped.add(thread.id);
    }
    return threads
      .filter((thread) => !grouped.has(thread.id))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }, [threads, workspaceGroups]);

  const history = [{
    id: "history", label: t("chat.sidebar.historyThreads"), rows: visibleThreads,
    collapsed: isHistoryCollapsed, toggle: () => setHistoryCollapsed(current => !current),
  }];
  if (secondaryHistory?.threads.length) {
    history.unshift({
      id: "secondary", label: secondaryHistory.label,
      rows: secondaryCollapsed ? [] : secondaryHistory.threads,
      collapsed: secondaryCollapsed, toggle: () => setSecondaryCollapsed(current => !current),
    });
  }

  const toggleWorkspaceExpanded = (workspaceId: string) => {
    setCollapsedWorkspaceIds((current) => {
      const next = new Set(current);
      if (next.has(workspaceId)) {
        next.delete(workspaceId);
      } else {
        next.add(workspaceId);
      }
      return next;
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-transparent">
      <div className="shrink-0 px-2 pb-2 pr-4 pt-0">
        <button
          type="button"
          onClick={() => {
            void onCreateThread();
          }}
          className="flex h-8 w-full cursor-pointer items-center justify-start rounded-[10px] bg-transparent px-3 text-sm font-medium text-text-primary transition-all duration-150 hover:bg-[rgb(var(--color-primary)/0.045)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary"
        >
          {t("chat.sidebar.newConversation")}
        </button>
      </div>

      {sidebarEntries && sidebarEntries.length > 0 ? (
        <div className="shrink-0 px-2 pb-2 pr-4">
          <div className="space-y-1">
            {sidebarEntries.map((entry) => {
              const isWorkspaceCreate = entry.id === "workspace-create";
              return (
                <button
                  key={entry.id}
                  type="button"
                  disabled={entry.disabled}
                  onClick={() => {
                    void onSidebarEntryClick?.(entry);
                  }}
                  className="flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-left transition-all duration-150 hover:bg-[rgb(var(--color-primary)/0.045)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {entry.id === "temporary-chat" ? <MessageSquareDashed className="h-3.5 w-3.5 shrink-0 text-text-tertiary" /> : isWorkspaceCreate ? (
                      <Plus className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
                    ) : (
                      <Search data-testid="chat-search-icon" className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
                    )}
                    <span className="block truncate text-sm font-medium text-text-primary">
                      {entry.label}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-3 pr-4">
        {hasWorkspaceSection ? (
          <div className="pb-2">
            <div className="mb-2 flex h-7 items-center justify-between px-1 text-text-tertiary">
              <span className={sectionHeaderLabelClassName}>
                {t("chat.sidebar.workspaces")}
              </span>
              {onCreateWorkspace ? (
                <button
                  type="button"
                  aria-label={t("chat.sidebar.workspaceCreate")}
                  onClick={() => {
                    void onCreateWorkspace();
                  }}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-ui-control border border-transparent bg-transparent p-0 text-text-secondary transition-all duration-150 hover:bg-surface-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            {onRetryWorkspaces && (
              <div role="alert" className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-danger-text">
                {t("chat.sidebar.workspaceLoadFailed")}
                <button type="button" className="shrink-0 text-primary underline" onClick={onRetryWorkspaces}>
                  {t("common.actions.refresh")}
                </button>
              </div>
            )}
            <div className="space-y-1">
              {hasWorkspaceGroups
                ? workspaceList.map((workspace) => {
              const isCollapsed =
                collapsedWorkspaceIds.has(workspace.id) || (workspace.collapsed ?? false);
              const hasThreads = workspace.threads.length > 0;

              return (
                <div key={workspace.id} className="space-y-0.5">
                  <div className="group flex items-center gap-1 rounded-[10px] px-1 py-1 transition-colors hover:bg-[rgb(var(--color-primary)/0.04)]">
                    <button
                      type="button"
                      onClick={() => {
                        toggleWorkspaceExpanded(workspace.id);
                        void onToggleWorkspaceGroup?.(workspace.id);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 py-1 text-left focus-visible:outline-none"
                    >
                      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-text-tertiary transition-transform duration-200 ease-out">
                        {isCollapsed ? (
                          <Folder className="h-3.5 w-3.5" />
                        ) : (
                          <FolderOpen className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-text-tertiary transition-transform duration-200 ease-out">
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <Tooltip
                          text={workspace.rootPath?.trim() || workspace.name}
                          placement="top"
                        >
                          <span className="block truncate text-sm font-medium text-text-primary">
                            {workspace.name}
                            {workspace.isDefault ||
                            workspace.name === "Default Workspace" ||
                            workspace.name === "Mira BASE" ? (
                              <span className="ml-1 text-[10px] font-normal text-text-tertiary">
                                {t("chat.sidebar.workspaceDefault")}
                              </span>
                            ) : null}
                          </span>
                        </Tooltip>
                      </span>
                    </button>

                    <div className="flex items-center gap-1">
                      {onDeleteWorkspace &&
                      !workspace.isDefault &&
                      workspace.name !== "Default Workspace" &&
                      workspace.name !== "Mira BASE" ? (
                        <DropdownMenu
                          trigger={
                            <button
                              type="button"
                              aria-label={t("common.actions.more")}
                              className={`mr-0.5 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center text-text-tertiary transition-all duration-150 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
                                "opacity-0 group-hover:opacity-100"
                              }`}
                            >
                              <MoreHorizontal className="size-4" />
                            </button>
                          }
                          items={[
                            {
                              id: "workspace-delete",
                              label: t("chat.sidebar.delete"),
                              leadingIcon: null,
                              tone: "danger" as const,
                            },
                          ]}
                          onSelect={(item) => {
                            if (item.id !== "workspace-delete") return;
                            void onDeleteWorkspace(workspace.id);
                          }}
                          align="end"
                        />
                      ) : null}
                    </div>
                  </div>

                  <div
                    className={`grid overflow-hidden pl-[21px] transition-[grid-template-rows,opacity] duration-200 ease-out ${
                      !isCollapsed && hasThreads
                        ? "grid-rows-[1fr] opacity-100"
                        : "grid-rows-[0fr] opacity-0"
                    }`}
                  >
                    <div className="min-h-0">
                      <div className="space-y-0.5 pb-0.5">
                      {workspace.threads.map((thread) => {
                        const isActive = thread.id === activeThreadId;

                        return (
                          <div
                            key={thread.id}
                            className={`group relative flex items-center rounded-[8px] px-1 py-0 text-text-secondary motion-safe:transition-[background-color] motion-safe:duration-100 hover:bg-[rgb(var(--color-primary)/0.04)] hover:text-text-primary ${
                              isActive
                                ? "bg-[rgb(var(--color-primary)/0.04)] text-text-primary"
                                : ""
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                void onSelectThread(thread.id);
                              }}
                              data-run-status={runStatuses[thread.id]?.type ?? "idle"}
                              aria-description={runStatuses[thread.id]?.type === "running" ? t("chat.thread.agent.running") : undefined}
                              className={`${threadTitleButtonClassName} px-3 py-2 pr-10`}
                            >
                              {runStatuses[thread.id]?.type === "running" && <Loader2 aria-hidden="true" className="mr-1.5 size-3.5 shrink-0 self-center animate-spin" />}
                              <span className="min-w-0 flex-1 overflow-hidden">
                                <span className="block truncate text-sm leading-5">
                                  {formatThreadTitle(
                                    thread.title || t("chat.sidebar.untitledConversation"),
                                  )}
                                </span>
                              </span>
                            </button>
                            <div className="absolute right-1 top-1/2 z-10 -translate-y-1/2 shrink-0">
                              <ThreadActionsMenu
                                threadId={thread.id}
                                isActive={isActive}
                                capabilities={runStatuses[thread.id]?.type === "running" ? {} : capabilities}
                                onArchiveThread={onArchiveThread}
                                onDeleteThread={onDeleteThread}
                              />
                            </div>
                          </div>
                        );
                      })}
                      </div>
                    </div>
                  </div>
                </div>
              );
                })
                : null}
            </div>
          </div>
        ) : null}

        {history.map(({ id, label, rows, collapsed, toggle }) => (
          <div key={id} className="flex min-h-0 flex-col overflow-hidden">
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={toggle}
              className={sectionHeaderRowClassName}
            >
              <span className={sectionHeaderLabelClassName}>{label}</span>
              <span className={sectionHeaderChevronClassName}>
                {collapsed ? (
                  <ChevronRight className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
              </span>
            </button>
            <div
              className={`grid overflow-hidden transition-[grid-template-rows,opacity] duration-200 ease-out ${
                !collapsed ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
              }`}
            >
              <div className="min-h-0 pr-0.5">
              {id === "history" && threadListStatus === "loading" && !rows.length ? (
                <div className="px-4 py-3 text-sm text-text-secondary">
                  {t("common.status.loading")}
                </div>
              ) : null}

              {rows.map((thread) => {
                const isActive = thread.id === activeThreadId;

                return (
                  <div
                    key={thread.id}
                    className={`group relative mb-0.5 flex items-center px-0.5 py-0 text-text-secondary motion-safe:transition-[background-color] motion-safe:duration-100 hover:bg-[rgb(var(--color-primary)/0.04)] hover:text-text-primary ${
                      isActive
                        ? "bg-[rgb(var(--color-primary)/0.04)] text-text-primary"
                        : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        void onSelectThread(thread.id);
                      }}
                      title={id === "secondary" ? thread.title : undefined}
                      data-run-status={runStatuses[thread.id]?.type ?? "idle"}
                      aria-description={runStatuses[thread.id]?.type === "running" ? t("chat.thread.agent.running") : undefined}
                      className={`${threadTitleButtonClassName} px-4 py-2 pr-11`}
                    >
                      {runStatuses[thread.id]?.type === "running" && <Loader2 aria-hidden="true" className="mr-1.5 size-3.5 shrink-0 self-center animate-spin" />}
                      <span className="min-w-0 flex-1 overflow-hidden">
                        <span className="block truncate text-sm leading-5">
                          {id === "secondary" && thread.title
                            ? thread.title
                            : formatThreadTitle(thread.title || t("chat.sidebar.untitledConversation"))}
                        </span>
                      </span>
                    </button>

                    <div className="absolute right-1 top-1/2 z-10 -translate-y-1/2 shrink-0">
                      <ThreadActionsMenu
                        threadId={thread.id}
                        isActive={isActive}
                        capabilities={runStatuses[thread.id]?.type === "running" ? {} : capabilities}
                        onArchiveThread={onArchiveThread}
                        onDeleteThread={onDeleteThread}
                      />
                    </div>
                  </div>
                );
              })}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
