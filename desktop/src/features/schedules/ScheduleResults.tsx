import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ScheduleTarget } from "@/shared/platform/desktopRuntime";
import { Button } from "@/shared/ui/Button";
import { SchedulePanel } from "./SchedulePanel";
import { formatDate, type Plan } from "./api";
import { useScheduleLabels } from "./labels";
import { useHistoryLabels } from "./historyLabels";
import { useScheduleHistory, readOccurrence, type Filter, type RunRecord } from "./useScheduleHistory";
import { ScheduleDetails } from "./ScheduleDetails";
import { useScheduleThread } from "./useScheduleThread";

type Props = { target?: ScheduleTarget; plan?: Plan; onClose: () => void; onBack: () => void };
type Detail = { id: string; record?: RunRecord; failed?: boolean };
type ResultsProps = Pick<Props, "plan" | "target" | "onClose"> & { filter: Filter };

function Results({ target, plan, onClose, filter }: ResultsProps) {
  const l = useHistoryLabels();
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "app.scheduleResults" });
  const names = useScheduleLabels();
  const zone = plan?.definition.rule.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { page, failed, busy, more } = useScheduleHistory(plan?.id, target, filter);
  const open = useScheduleThread();
  const [detail, setDetail] = useState<Detail>();
  const [opening, setOpening] = useState<string>();
  const [problem, setProblem] = useState<{ id: string; message: string }>();
  const read = useRef<AbortController | null>(null);
  const jump = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      read.current?.abort();
      jump.current?.abort();
    },
    [],
  );

  async function expand(item: RunRecord) {
    read.current?.abort();
    if (detail?.id === item.id && !detail.failed) {
      setDetail(undefined);
      return;
    }
    const controller = new AbortController();
    read.current = controller;
    setDetail({ id: item.id });
    try {
      const record = await readOccurrence({ planId: item.planId, occurrenceId: item.id }, controller.signal);
      if (!controller.signal.aborted) setDetail({ id: item.id, record });
    } catch {
      if (!controller.signal.aborted) setDetail({ id: item.id, failed: true });
    }
  }

  async function locate(item: RunRecord) {
    if (jump.current || !item.threadId || !item.runId) return;
    const controller = new AbortController();
    jump.current = controller;
    setOpening(item.id);
    setProblem(undefined);
    const approving = item.status === "waiting_approval";
    try {
      const resolved = approving
        ? await readOccurrence({ planId: item.planId, occurrenceId: item.id }, controller.signal)
        : item;
      if (
        approving &&
        (resolved.threadId !== item.threadId ||
          resolved.runId !== item.runId ||
          resolved.status !== "waiting_approval" ||
          !resolved.approvalId ||
          !resolved.toolCallId ||
          (item.approvalId && resolved.approvalId !== item.approvalId) ||
          (item.toolCallId && resolved.toolCallId !== item.toolCallId))
      )
        throw Error("Stale approval");
      await open(
        {
          threadId: item.threadId,
          runId: item.runId,
          assistantMessageId: resolved.assistantMessageId,
          approvalId: resolved.approvalId,
          toolCallId: resolved.toolCallId,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) onClose();
    } catch {
      if (!controller.signal.aborted)
        setProblem({ id: item.id, message: approving ? l.changed : t("openFailed") });
    } finally {
      jump.current = null;
      if (!controller.signal.aborted) setOpening(undefined);
    }
  }
  return (
    <>
      {page?.results.length === 0 && (
        <p role="status" className="py-5 text-text-secondary">
          {filter === "all" ? t("empty") : l.noMatch}
        </p>
      )}
      <ul className="divide-y divide-border">
        {page?.results.map((summary) => {
          const selected = detail?.id === summary.id ? detail : undefined;
          const item = selected?.record ?? summary;
          const time = item.scheduledAt ?? item.recordedAt;
          const deleted =
            item.artifactStatus === "missing" ||
            (!!item.runId && (item.threadAvailable === false || item.messageAvailable === false));
          return (
            <li key={item.id} className="space-y-2 py-3 first:pt-1 last:pb-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h3 className="min-w-0 break-words font-medium">
                  {item.title || plan?.definition.title || t("detail")}
                </h3>
                <time
                  className="text-xs tabular-nums text-text-tertiary"
                  dateTime={new Date(time).toISOString()}
                >
                  {item.scheduledAt === null ? l.manual + " · " : ""}
                  {formatDate(time, i18n.language, zone, item.scheduledAt === null ? "medium" : "short")}
                </time>
              </div>
              {item.reminder && <p className="whitespace-pre-wrap break-words">{item.reminder}</p>}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
                <span className={["failed", "source_failed", "blocked"].includes(item.status) ? "text-danger-text" :
                  ["waiting_approval", "waiting_user", "needs_recovery", "confirm", "source_invalid", "source_unread"].includes(item.status) ? "text-warning-text" : ""}>
                  {t(["status." + item.status, "unknown"])}
                </span>
                <span>
                  {t(item.delivery?.event === "approval" ? "approvalNotification" : "notification")} ·{" "}
                  {t(["delivery." + item.delivery?.status, "noReceipt"])}
                </span>
              </div>
              {(item.reason || deleted) && (
                <p className="break-words text-xs text-text-secondary">{item.reason || l.missing}</p>
              )}
              {(target || selected?.record) && <ScheduleDetails item={item} zone={zone} />}
              {selected && !selected.record && (
                <p role="status" className="text-xs">
                  {selected.failed ? l.unavailable : t("loading")}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {!target && (
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-expanded={!!selected}
                    onClick={() => void expand(item)}
                  >
                    {selected?.failed ? names.retry : selected ? l.less : l.more}
                  </Button>
                )}
                {item.threadId && item.runId && !deleted && (
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={!!opening}
                    onClick={() => void locate(item)}
                  >
                    {opening === item.id
                      ? t("opening")
                      : item.status === "waiting_approval"
                        ? l.approve
                        : item.artifactStatus === "available"
                          ? l.follow
                          : t("open")}
                  </Button>
                )}
              </div>
              {problem?.id === item.id && (
                <p role="alert" className="text-xs text-danger-text">
                  {problem.message}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {busy && (
        <p role="status" className="py-3 text-xs text-text-secondary">
          {t("loading")}
        </p>
      )}
      {failed && (
        <p role="alert" className="py-2 text-text-secondary">
          {target ? t("unavailable") : l.unavailable}
        </p>
      )}
      {(failed || page?.nextCursor) && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={more}>
          {failed ? names.retry : l.older}
        </Button>
      )}
    </>
  );
}

const filters: Filter[] = ["all", "pending", "failed"];
export default function ScheduleResults({ target, plan, onClose, onBack }: Props) {
  const l = useHistoryLabels();
  const names = useScheduleLabels();
  const { t } = useTranslation(undefined, { keyPrefix: "app.scheduleResults" });
  const [filter, setFilter] = useState<Filter>("all");
  const [revision, setRevision] = useState(0);
  return (
    <SchedulePanel
      title={target ? t("detail") : plan ? names.history : t("title")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onBack}>
            {names.list}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setRevision((v) => v + 1)}>
            {l.refresh}
          </Button>
        </div>
      }
    >
      {plan && !target && (
        <div className="mb-3 space-y-2">
          <p className="break-words text-text-secondary">
            {plan.definition.title} · {plan.definition.rule.zone}
          </p>
          <div className="flex flex-wrap gap-1">
            {filters.map((f) => (
              <Button
                key={f}
                size="xs"
                variant={f === filter ? "secondary" : "ghost"}
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
              >
                {l[f]}
              </Button>
            ))}
          </div>
        </div>
      )}
      <Results
        key={[plan?.id, target?.planId, target?.occurrenceId, filter, revision].join("/")}
        plan={plan}
        target={target}
        filter={filter}
        onClose={onClose}
      />
    </SchedulePanel>
  );
}
