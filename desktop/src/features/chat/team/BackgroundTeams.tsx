import {
  createContext,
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
import { Bot, ChevronRight } from "lucide-react";
import { observeReports, present } from "./backgroundApi";

const Teams = createContext<TeamReport[]>([]);
const empty: TeamReport[] = [];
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
  useEffect(() => {
    setPage(undefined);
    if (!thread) return;
    return observeReports(thread, (rows) => setPage({ scope, rows }));
  }, [thread, scope]);
  const rows = page?.scope === scope ? page.rows : empty;
  const ready = rows.find((r) => r.body && !r.deliveredAfter);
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
                    r.id === report.id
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
  return <Teams.Provider value={rows}>{children}</Teams.Provider>;
}

export function TeamReportOutput({
  message,
  onRequestLayout,
}: {
  message: ChatMessage;
  onRequestLayout?: () => void;
}) {
  const { t } = useTranslation();
  const rows = useReports();
  const live = rows.find(
    (r) =>
      r.threadId === message.threadId && r.origin === message.id && !r.body,
  );
  const reports = rows.filter(
    (r) =>
      r.threadId === message.threadId &&
      r.deliveredAfter === message.id &&
      r.body,
  );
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
          className="mt-2 flex items-center gap-2 text-xs text-text-secondary"
          data-background-team={live.id}
        >
          <Bot size={15} />
          {t(
            "app.workbench.agentTeam." +
              (live.phase === "summarizing" ? "summarizing" : "inBackground"),
          )}
          <span>
            {live.members.filter((m) => m.endedAt).length} /{" "}
            {live.members.length}
          </span>
        </div>
      )}
      {reports.map((r) => (
        <section
          key={r.id}
          data-team-report={r.id}
          className="mt-4 min-w-0 border-t border-border pt-3"
        >
          <h3
            className="mb-2 text-xs font-medium text-text-secondary"
            role="status"
          >
            {t("app.workbench.agentTeam.report")} ·{" "}
            {t(
              "app.workbench.agentTeam." +
                (r.phase === "partial" ? "partialReport" : r.phase),
            )}
          </h3>
          <MarkdownText mode="static" isAnimating={false}>
            {r.body!}
          </MarkdownText>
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
  if (!reports.length) return null;
  return (
    <div
      className={
        "min-h-0 overflow-y-auto border-b border-border px-4 " +
        (compact ? "max-h-[42%]" : "flex-1")
      }
    >
      {[...reports].reverse().map((r) => (
        <section key={r.id} className="py-3" data-team-phase={r.phase}>
          <h3 className="pb-1 text-xs font-medium text-text-secondary">
            {tr("native")} ·{" "}
            {tr(r.phase === "partial" ? "partialReport" : r.phase)}
          </h3>
          {r.members.map((m) => (
            <details key={m.id} className="py-2">
              <summary className="group flex cursor-pointer list-none items-center gap-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-info-soft text-info-text">
                  <Bot size={16} />
                </span>
                <span className="line-clamp-2 min-w-0 flex-1 break-words group-open:line-clamp-none">
                  {m.goal}
                </span>
                <span className="float-right ml-2 text-xs text-text-secondary">
                  {tr(m.state)}
                </span>
                <ChevronRight
                  size={14}
                  className="shrink-0 text-text-secondary group-open:rotate-90"
                />
              </summary>
              <p className="my-1 text-xs text-text-secondary">{tr(m.mode)}</p>
              {m.text && (
                <p className="whitespace-pre-wrap break-words leading-relaxed">
                  {m.text}
                </p>
              )}
            </details>
          ))}
        </section>
      ))}
    </div>
  );
}
