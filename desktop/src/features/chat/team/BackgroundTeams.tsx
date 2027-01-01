import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { TeamReport } from "@ui-chat-mira/core";
import {
  getThreadRunStatus,
  type ChatMessage,
  type ChatRuntimeState,
} from "@/shared/uchat/core";
import MarkdownText from "@/shared/ui/MarkdownText";
import { useChatRuntimeSelector } from "../core/runtime";
import { TeamControls, teamActive } from "./TeamControls";
import { Bot, ChevronRight, SquareTerminal } from "lucide-react";
import { observeReports, present } from "./backgroundApi";

const Teams = createContext<TeamReport[]>([]);
const empty: TeamReport[] = [];
const Changes = createContext<(next?: TeamReport) => void>(() => {});
export const useTeamChanges = () => useContext(Changes);

// An older SSE snapshot can finish after a control or presentation receipt.
export function reconcileReports(
  current: TeamReport[],
  incoming: TeamReport[],
) {
  const byId = new Map(current.map((r) => [r.id, r]));
  return incoming.map((row) => {
    const old = byId.get(row.id);
    if (!old || (row.revision ?? 0) > (old.revision ?? 0)) return row;
    if ((old.revision ?? 0) > (row.revision ?? 0)) return old;
    return old.deliveredAfter && !row.deliveredAfter ? old : row;
  });
}
export const useReports = () => useContext(Teams);

function current(s: ChatRuntimeState) {
  return s.threads.find(
    (t) => t.id === s.activeThreadId && !t.metadata?.temporary,
  );
}

export function idleAnchor(s: ChatRuntimeState) {
  const thread = current(s);
  if (
    !thread ||
    s.composer.text ||
    s.composer.attachments.length ||
    s.threadStatus === "loading" ||
    getThreadRunStatus(s, thread.id).type === "running"
  )
    return;
  const last = thread.messages.at(-1);
  if (
    last?.role !== "assistant" ||
    ["pending", "streaming"].includes(last.status)
  )
    return;
  const agent = last.metadata?.agent as { status?: string } | undefined;
  if (agent?.status === "waiting_approval" || agent?.status === "running")
    return;
  return last.id;
}

export function TeamReportsProvider({
  children,
  account,
  visible,
}: {
  children: ReactNode;
  account: string;
  visible: boolean;
}) {
  const thread = useChatRuntimeSelector((s) => {
    const t = current(s);
    return t?.messages.length ? t.id : undefined;
  });
  const anchor = useChatRuntimeSelector(idleAnchor);
  const scope = JSON.stringify([account, thread]);
  const [page, setPage] = useState<{ scope: string; rows: TeamReport[] }>();
  const [refresh, setRefresh] = useState(0);
  const change = useCallback(
    (next?: TeamReport) => {
      if (!next) {
        setRefresh((v) => v + 1);
        return;
      }
      if (next.threadId !== thread) return;
      setPage((prev) =>
        prev?.scope === scope
          ? {
              scope,
              rows: prev.rows.map((r) =>
                r.id === next.id && (next.revision ?? 0) > (r.revision ?? 0)
                  ? next
                  : r,
              ),
            }
          : prev,
      );
    },
    [scope, thread],
  );
  useEffect(() => setPage(undefined), [scope]);
  useEffect(() => {
    if (!thread) return;
    return observeReports(thread, (rows) =>
      setPage((prev) => ({
        scope,
        rows: prev?.scope === scope ? reconcileReports(prev.rows, rows) : rows,
      })),
    );
  }, [thread, scope, refresh]);
  const rows = page?.scope === scope ? page.rows : empty;
  const ready = rows.find(
    (r) => r.body && !r.deliveredAfter && r.phase !== "stopped",
  );
  useEffect(() => {
    if (!visible || !ready || !anchor) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 500;
    async function deliver(report: TeamReport, after: string) {
      try {
        const result = await present(report, after, signal);
        if (signal.aborted) return;
        if (result.after) {
          setPage((p) =>
            p?.scope === scope
              ? {
                  scope,
                  rows: p.rows.map((r) =>
                    r.id === report.id &&
                    (r.revision ?? 0) === (report.revision ?? 0)
                      ? { ...r, deliveredAfter: result.after! }
                      : r,
                  ),
                }
              : p,
          );
          return;
        }
      } catch {
        /* The foreground turn may still be committing. */
      }
      if (!signal.aborted) {
        timer = setTimeout(() => void deliver(report, after), delay);
        delay = Math.min(15000, delay * 2);
      }
    }
    void deliver(ready, anchor);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [scope, visible, ready, anchor]);
  return (
    <Changes.Provider value={change}>
      <Teams.Provider value={rows}>{children}</Teams.Provider>
    </Changes.Provider>
  );
}

export function TeamReportOutput({
  message,
  onRequestLayout,
}: {
  message: ChatMessage;
  onRequestLayout?: () => void;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t("app.workbench.agentTeam." + key);
  const update = useTeamChanges();
  const rows = useReports().filter((r) => r.threadId === message.threadId);
  const live = rows.find(
    (r) =>
      r.origin === message.id && (teamActive(r.phase) || r.phase === "stopped"),
  );
  const reports = rows.flatMap((r) => {
    const delivered = (r.history ?? [])
      .filter((h) => h.deliveredAfter === message.id)
      .map((h) => ({
        ...h,
        id: r.id,
        current: undefined as TeamReport | undefined,
      }));
    if (r.body && r.deliveredAfter === message.id)
      delivered.push({
        id: r.id,
        revision: r.revision ?? 0,
        body: r.body,
        deliveredAfter: message.id,
        phase: r.phase,
        current: r,
      });
    return delivered;
  });
  const layout = useRef(onRequestLayout);
  layout.current = onRequestLayout;
  useEffect(() => {
    if (reports.length) layout.current?.();
  }, [reports.length]);
  if ((!reports.length && !live) || message.role !== "assistant") return null;
  return (
    <>
      {live && (
        <div
          className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-secondary"
          data-background-team={live.id}
        >
          <Bot size={15} />
          {tr(
            live.phase === "stopped" || live.phase === "summarizing"
              ? live.phase
              : "inBackground",
          )}
          {live.phase !== "stopped" && (
            <span>
              {live.members.filter((m) => m.endedAt).length} /{" "}
              {live.members.length}
            </span>
          )}
          <TeamControls
            key={live.id + ":" + (live.revision ?? 0)}
            report={live}
            update={update}
          />
        </div>
      )}
      {reports.map((r) => (
        <section
          key={r.id + ":" + r.revision}
          data-team-report={r.id}
          data-team-revision={r.revision}
          data-team-history={r.current ? undefined : true}
          className="mt-4 min-w-0 border-t border-border pt-3"
        >
          <h3
            className="mb-2 text-xs font-medium text-text-secondary"
            role="status"
          >
            {tr("report")} ·{" "}
            {tr(r.phase === "partial" ? "partialReport" : r.phase)}
          </h3>
          <MarkdownText mode="static" isAnimating={false}>
            {r.body}
          </MarkdownText>
          {r.current && <TeamControls report={r.current} update={update} />}
        </section>
      ))}
    </>
  );
}

export function BackgroundRoster({
  reports,
  compact,
}: {
  reports: TeamReport[];
  compact: boolean;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t("app.workbench.agentTeam." + key);
  const update = useTeamChanges();
  if (!reports.length) return null;
  return (
    <div
      className={
        "min-h-0 overflow-y-auto border-b border-border px-4 " +
        (compact ? "max-h-[42%]" : "flex-1")
      }
    >
      {[...reports].reverse().map((r) => (
        <section
          key={r.id}
          className="border-b border-border py-3 last:border-0"
          data-team-id={r.id}
          data-team-phase={r.phase}
          data-team-revision={r.revision ?? 0}
        >
          {r.title && (
            <h3 className="mb-1 truncate text-sm font-medium" title={r.title}>
              {r.title}
            </h3>
          )}
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-xs text-text-secondary">
              {tr(r.phase === "partial" ? "partialReport" : r.phase)} ·{" "}
              {new Date(r.createdAt).toLocaleString()}
            </span>
            <TeamControls key={r.revision ?? 0} report={r} update={update} />
          </div>
          {r.members.map((m) => {
            const external = m.executor === "opencode";
            const Icon = external ? SquareTerminal : Bot;
            return (
              <details
                key={m.id}
                data-team-member={m.id}
                data-team-executor={m.executor ?? "native"}
                data-team-state={m.state}
                className="group min-w-0 py-2"
              >
                <summary className="flex cursor-pointer list-none items-center gap-2">
                  <span
                    className={
                      "flex size-8 shrink-0 items-center justify-center rounded-xl " +
                      (external
                        ? "bg-surface-tertiary"
                        : "bg-info-soft text-info-text")
                    }
                  >
                    <Icon size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-text-secondary">
                      {external ? "OpenCode" : tr("native")}
                    </span>
                    <span className="line-clamp-2 break-words group-open:line-clamp-none">
                      {m.goal}
                    </span>
                  </span>
                  <span
                    className={
                      "shrink-0 text-xs " +
                      (m.issue
                        ? "text-danger-text"
                        : m.state === "needs_input"
                          ? "text-primary"
                          : "text-text-secondary")
                    }
                  >
                    {tr(m.issue === "unconfirmed" ? "unconfirmed" : m.state)}
                  </span>
                  <ChevronRight
                    size={14}
                    className="shrink-0 text-text-secondary group-open:rotate-90"
                  />
                </summary>
                <div className="mt-2 space-y-2 break-words border-l border-border pl-3 leading-relaxed">
                  <p className="text-xs text-text-secondary">
                    {tr("handoff")} ·{" "}
                    {tr(m.mode === "task" ? "taskOnly" : m.mode)}
                  </p>
                  {m.issue && (
                    <p className="text-xs text-danger-text">
                      {tr(
                        m.issue === "unconfirmed"
                          ? "unconfirmedDetail"
                          : m.issue,
                      )}
                    </p>
                  )}
                  {m.updates?.map((entry, i) => (
                    <p
                      className="whitespace-pre-wrap text-xs text-text-secondary"
                      key={i}
                    >
                      {entry}
                    </p>
                  ))}
                  {m.followUp && (
                    <p className="whitespace-pre-wrap text-xs text-text-secondary">
                      {tr("supplementText")} · {m.followUp}
                    </p>
                  )}
                  {m.text && (
                    <MarkdownText
                      features="basic"
                      mode="static"
                      isAnimating={false}
                      className="overflow-x-auto text-sm [&_p]:leading-relaxed"
                    >
                      {m.text}
                    </MarkdownText>
                  )}
                </div>
              </details>
            );
          })}
        </section>
      ))}
    </div>
  );
}
