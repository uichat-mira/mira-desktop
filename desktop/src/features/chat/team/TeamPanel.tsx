import { BackgroundRoster, useReports, useTeamChanges } from "./BackgroundTeams";
import { FORGE_CLI } from "@ui-chat-mira/core";
import { readActivity } from "@/shared/uchat/ui/durableActivityPresentation";
import { useEffect, useMemo, useState } from "react";
import {
  Bot,
  ChevronRight,
  Plus,
  RefreshCw,
  SquareTerminal,
  UsersRound,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/shared/ui/Button";
import {
  useWorkbenchRuntime,
  useWorkbenchSelector,
} from "@/app/workbench/react";
import type { WorkbenchSurfaceContext } from "@/app/workbench/types";
import { useChatRuntime, useChatRuntimeSelector } from "../core/runtime";
import {
  CHAT_WORKBENCH_WELCOME_SESSION_ID,
  chatWorkbenchThreadSessionId,
} from "../core/workbenchScope";
import { forgeApi } from "@/shared/api/forge";
import { useTrajectoryNavigation } from "@/features/trajectory/navigation";
import {
  nativeMembers,
  cliMembers,
  forgeScope,
  lastTurn,
  delegation,
  type Member,
  type CliMember,
} from "./members";
import Invite, { type Invitation } from "./Invite";
import { MemberNoteRow } from "./MemberNotes";
import "./team.css";

function useCopy() {
  const { t } = useTranslation();
  return (key: string) => t("app.workbench.agentTeam." + key);
}

type Props = { context: WorkbenchSurfaceContext; userId: number };
export default function TeamPanel({ context, userId }: Props) {
  const tr = useCopy();
  const runtime = useWorkbenchRuntime();
  const chat = useChatRuntime();
  const visible = useWorkbenchSelector((s) => s.auxiliaryVisible);
  const thread = useChatRuntimeSelector((s) =>
    s.threads.find((x) => x.id === s.activeThreadId),
  );
  if (
    !thread &&
    context.owner.sessionId === CHAT_WORKBENCH_WELCOME_SESSION_ID
  ) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-text-secondary">
        <UsersRound size={26} strokeWidth={1.4} />
        <p>{tr("start")}</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            const state = chat.store.getState();
            if (
              state.activeThreadId ||
              runtime.getActiveSessionId() !== CHAT_WORKBENCH_WELCOME_SESSION_ID
            )
              return;
            chat.setComposerText(tr("delegate") + "\n" + state.composer.text);
            runtime.setAuxiliaryVisible(false);
          }}
        >
          {tr("inviteNative")}
        </Button>
      </div>
    );
  }
  if (
    !thread ||
    chatWorkbenchThreadSessionId(thread.id) !== context.owner.sessionId ||
    thread.metadata?.temporary
  )
    return (
      <p className="p-6 text-center text-sm text-text-secondary">
        {tr("noThread")}
      </p>
    );
  return (
    <Board
      key={thread.id}
      threadId={thread.id}
      context={context}
      scope={forgeScope(userId, thread.id)}
      visible={visible && context.active}
    />
  );
}

function revealMember(element: HTMLButtonElement | null) {
  element?.scrollIntoView?.({ block: "nearest" });
}

function Board({
  threadId,
  scope,
  context,
  visible,
}: {
  threadId: string;
  scope: string;
  context: WorkbenchSurfaceContext;
  visible: boolean;
}) {
  const tr = useCopy();
  const runtime = useWorkbenchRuntime();
  const chat = useChatRuntime();
  const thread = useChatRuntimeSelector(
    (s) => s.threads.find((x) => x.id === threadId)!,
  );
  const native = useMemo(
    () => nativeMembers(threadId, thread.messages),
    [threadId, thread.messages],
  );
  // A CLI tool starts before Forge creates the thread. Refresh on native
  // lifecycle transitions, not on streamed text or other tools.
  const last = thread.messages.at(-1);
  const calls = last?.parts
    .map(readActivity)
    .filter((item) => item?.kind === "tool" && item.toolId === FORGE_CLI);
  const revision = calls?.length ? JSON.stringify([last?.id, calls]) : "";
  const dispatching =
    last?.status === "streaming" &&
    calls?.some(
      (item) =>
        item?.kind === "tool" &&
        ["requested", "running", "approval_resumed"].includes(item.status),
    );
  const [threads, setThreads] = useState<CliMember[]>();
  const { t } = useTranslation();
  const [error, setError] = useState(false);
  const [version, setVersion] = useState(0);
  const [request, setRequest] = useState<Invitation>();
  const reloadTeams = useTeamChanges();
  const refresh = () => setVersion((v) => v + 1);
  useEffect(() => {
    if (!visible) return;
    let active = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const list = cliMembers(
          scope,
          await forgeApi.listChatThreads(threadId),
        );
        if (!active) return;
        setThreads(list);
        setError(false);
        if (dispatching || list.some((t) => t.thread.status === "running"))
          timer = setTimeout(load, 2500);
      } catch {
        if (active) {
          setError(true);
          setThreads(undefined);
        }
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [visible, threadId, scope, version, revision, dispatching]);
  const reports = useReports().filter(r => r.threadId === threadId);
  const members: Member[] = [...native, ...(threads ?? [])];
  const selected =
    members.find((m) => m.id === context.instance.resourceAddress) ??
    members[0];
  function select(id: string) {
    runtime.updateSurfaceMetadata(context.owner, { resourceAddress: id });
  }
  const older = thread.history?.olderCount ?? 0;
  return (
    <section
      className="team-board flex h-full min-h-0 flex-col bg-surface-secondary text-sm text-text-primary"
      aria-label={tr("title")}
    >
      <header className="mira-window-no-drag flex h-[var(--mira-workspace-header-height)] shrink-0 items-center gap-2 border-b border-border px-4">
        <h2 className="font-medium">{tr("members")}</h2>
        <span className="rounded bg-surface-tertiary px-1.5 text-xs">
          {members.length + reports.reduce((total, r) => total + r.members.length, 0)}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <IconButton size="sm" ariaLabel={tr("refresh")} onClick={() => { reloadTeams(); refresh(); }}>
            <RefreshCw size={14} />
          </IconButton>
          <Button
            variant="ghost"
            size="xs"
            className="!text-primary"
            onClick={() => setRequest({})}
          >
            <Plus size={15} />
            {tr("invite")}
          </Button>
        </div>
      </header>
      {error && (
        <p role="alert" className="px-4 py-2 text-xs text-danger">
          {tr("forgeError")}
        </p>
      )}
      {older > 0 && (
        <button
          disabled={thread.history?.status === "loading"}
          className="px-4 py-1.5 text-xs text-primary"
          onClick={() => void chat.loadOlderMessages(threadId)}
        >
          {tr("older")}
        </button>
      )}
      <BackgroundRoster reports={reports} compact={!!selected} />
      {!selected ? reports.length ? null : (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-text-secondary">
          <UsersRound size={26} strokeWidth={1.4} />
          <p>
            {tr(
              !threads && !error ? "loading" : error ? "emptyNative" : "empty",
            )}
          </p>
        </div>
      ) : (
        <>
          <div className="max-h-[34%] shrink-0 overflow-y-auto border-b border-border p-2">
            {members.map((m) => {
              const isCli = m.kind === "cli",
                Icon = isCli ? SquareTerminal : Bot;
              const status = isCli ? m.thread.status : m.child.status;
              const name = isCli
                ? m.thread.title
                : t("chat.thread.durableActivity.child", { number: m.ordinal });
              return (
                <button
                  key={m.id}
                  type="button"
                  className="roster"
                  aria-current={m.id === selected.id}
                  ref={m.id === selected.id ? revealMember : undefined}
                  onClick={() => select(m.id)}
                >
                  <span
                    className={
                      "flex size-9 shrink-0 items-center justify-center rounded-xl " +
                      (isCli
                        ? "bg-surface-tertiary"
                        : "bg-info-soft text-info-text")
                    }
                  >
                    <Icon size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{name}</span>
                    <span className="block truncate text-xs text-text-secondary">
                      {isCli ? m.thread.adapter : tr("native")} ·{" "}
                      {new Date(
                        isCli ? m.thread.updatedAt : m.message.createdAt,
                      ).toLocaleString()}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-xs text-text-secondary">
                    <span
                      className={
                        "size-1.5 rounded-full " +
                        (status === "running" || status === "started"
                          ? "animate-pulse bg-primary"
                          : status === "completed"
                            ? "bg-success-text"
                            : status === "error" || status === "failed"
                              ? "bg-danger"
                              : "bg-text-tertiary")
                      }
                    />
                    {!isCli && status === "completed" && m.notes.some(note => note.toolId === "ask_parent")
                    ? t("chat.thread.durableActivity.tool.questionRaised")
                    : tr(status)}
                  </span>
                  <ChevronRight size={13} />
                </button>
              );
            })}
          </div>
          {visible && (
            <Details
              key={selected.id}
              threadId={threadId}
              member={selected}
              version={version}
              invite={setRequest}
            />
          )}
        </>
      )}
      {request && visible && (
        <Invite
          request={request}
          threadId={threadId}
          scope={scope}
          close={() =>
            setRequest((current) => (current === request ? undefined : current))
          }
          opened={(t) => {
            select(t.id);
            refresh();
          }}
          refresh={refresh}
        />
      )}
    </section>
  );
}

type RecordView = {
  task?: string;
  reply?: string;
  partial?: boolean;
  error?: string;
  activity?: string[];
};
async function readMember(
  threadId: string,
  m: Member,
  signal: AbortSignal,
): Promise<RecordView> {
  if (m.kind === "native") {
    const d = await delegation(m, signal);
    return {
      task: d.arguments.preview,
      reply: d.result.preview,
      partial: d.arguments.truncated || d.result.truncated,
    };
  }
  const data = lastTurn(m, await forgeApi.getChatThread(threadId, m.id));
  return {
    task: data.task,
    reply: data.reply,
    error: data.thread.lastError ?? undefined,
    activity: data.events.flatMap((e) =>
      e.type === "tool" && e.tool
        ? [e.tool.name + " · " + (e.tool.status ?? "")]
        : e.type === "message" &&
            e.text &&
            (e.role === "user" || e.role === "assistant")
          ? [e.role + " · " + e.text]
          : [],
    ),
  };
}
function Details({
  threadId,
  member,
  version,
  invite,
}: {
  threadId: string;
  member: Member;
  version: number;
  invite: (r: Invitation) => void;
}) {
  const tr = useCopy();
  const navigation = useTrajectoryNavigation();
  const [tab, setTab] = useState("reply");
  const question = member.kind === "native" && member.notes.some(note => note.toolId === "ask_parent");
  const [record, setRecord] = useState<RecordView>();
  const [failed, setFailed] = useState(false);
  const revision =
    member.kind === "native"
      ? member.child.status
      : member.thread.status + member.thread.updatedAt;
  useEffect(() => {
    const controller = new AbortController();
    setRecord(undefined);
    setFailed(false);
    readMember(threadId, member, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setRecord(value);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [threadId, member.id, revision, version]);
  const running =
    member.kind === "native"
      ? member.child.status === "started"
      : member.thread.status === "running";
  return (
    <>
      <nav className="flex shrink-0 gap-5 border-b border-border px-4">
        {["reply", "handoff", "activity"].map((id) => (
          <button
            key={id}
            aria-pressed={id === tab}
            onClick={() => setTab(id)}
            className="border-b-2 border-transparent py-2.5 text-xs text-text-secondary aria-pressed:border-primary aria-pressed:text-primary"
          >
            {tr(id)}
          </button>
        ))}
      </nav>
      <div
        key={tab}
        className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words p-4 leading-6 [overflow-wrap:anywhere]"
      >
        {tab === "reply" && member.kind === "native" && member.notes.map(note => (
          <MemberNoteRow key={note.id + ":" + note.entryId + ":" + version}
            member={member} note={note} reply={reply => invite({ reply, toMira: true })} />
        ))}
        {tab === "activity" && member.kind === "native" ? (
          <>
            {navigation?.available ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => navigation.open(member.message, member.child)}
              >
                {tr("trace")}
              </Button>
            ) : (
              tr("noTrace")
            )}
          </>
        ) : tab === "reply" && question ? null : failed ? (
          <p role="alert" className="text-danger">
            {tr("detailError")}
          </p>
        ) : !record ? (
          tr("loading")
        ) : (
          <>
            {record.error && (
              <p role="alert" className="text-danger">
                {record.error}
              </p>
            )}
            {tab === "activity" ? (
              record.activity?.length ? (
                record.activity.map((line, i) => (
                  <p key={i} className="mb-3">
                    {line}
                  </p>
                ))
              ) : (
                tr("unrecorded")
              )
            ) : tab === "handoff" ? (
              <>
                <h3 className="mb-1 text-xs text-text-secondary">
                  {tr(member.kind === "native" ? "arguments" : "sentText")}
                  {member.kind === "cli" &&
                    member.thread.chatMode &&
                    " · " + tr(member.thread.chatMode)}
                </h3>
                <p>{record.task || tr("unrecorded")}</p>
              </>
            ) : (
              <>
                <h3 className="mb-1 text-xs text-text-secondary">
                  {tr(member.kind === "native" ? "receipt" : "reply")}
                </h3>
                <p>{record.reply || tr(running ? "running" : "unrecorded")}</p>
              </>
            )}
            {record.partial && (
              <p className="mt-3 text-xs text-text-secondary">
                {tr("partial")}
              </p>
            )}
          </>
        )}
      </div>
      {!question && <footer className="flex shrink-0 flex-wrap gap-2 border-t border-border p-3">
        {record?.reply && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => invite({ reply: record.reply, toMira: true })}
          >
            {tr("toMira")}
          </Button>
        )}
        {record?.reply && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => invite({ reply: record.reply })}
          >
            {tr("forward")}
          </Button>
        )}
        {member.kind === "cli" && member.thread.chatMode && (
          <Button
            className="flex-1"
            variant="primary"
            size="sm"
            disabled={running}
            onClick={() => invite({ follow: member })}
          >
            {tr("ask")}
          </Button>
        )}
      </footer>}
    </>
  );
}
