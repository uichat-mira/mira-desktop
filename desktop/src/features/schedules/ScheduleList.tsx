import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Clock3,
  Ellipsis,
  FileText,
  History,
  Play,
  Plus,
  RefreshCw,
  ScanText,
  Sunrise,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";
import { Switch } from "@/shared/ui/Switch";
import { formatDate, overview, type Action, type Plan, type ScheduleResult } from "./api";
import { useScheduleLabels } from "./labels";
import { summarizeTiming } from "./timing";

const icons = { reminder: Bell, report: FileText, monitor: ScanText, morning: Sunrise };
type Props = {
  onClose: () => void;
  edit: (plan?: Plan) => void;
  results: (plan?: Plan, result?: ScheduleResult) => void;
  act: (plan: Plan, action: Action) => void;
  notice?: string;
  focusId?: string;
  onReload: () => void;
  busy: boolean;
  error?: string;
};

function PlanRow({
  plan,
  edit,
  results,
  act,
  busy,
  focusId,
}: Pick<Props, "edit" | "results" | "act" | "busy" | "focusId"> & { plan: Plan }) {
  const l = useScheduleLabels();
  const { i18n, t } = useTranslation(undefined, { keyPrefix: "app.scheduleResults" });
  const [more, setMore] = useState(false);
  const { definition: d, latest, pending, nextAt, state } = plan;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focusId === plan.id) row.current?.focus();
  }, [focusId, plan.id]);
  const active = state === "active";
  const ended = state === "ended";
  const Icon = icons[d.purpose];
  const waiting = pending ?? latest;
  const needsAttention =
    waiting &&
    [
      "confirm",
      "waiting_approval",
      "waiting_user",
      "needs_recovery",
      "source_invalid",
      "source_failed",
      "source_unread",
      "failed",
      "blocked",
    ].includes(waiting.status);
  const next = nextAt === null ? null : formatDate(nextAt, i18n.language, d.rule.zone);
  const runPending =
    waiting &&
    ["running", "queued", "waiting_approval", "waiting_user", "needs_recovery"].includes(waiting.status);
  return (
    <li
      ref={row}
      tabIndex={-1}
      className="flex gap-3 py-4 first:pt-2 last:pb-1 focus:rounded-ui-control focus:bg-surface-secondary focus:outline-none"
    >
      <div className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary text-text-secondary sm:flex">
        <Icon aria-hidden className="h-[18px] w-[18px]" />
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-[15px] font-semibold" title={d.title}>
              {d.title}
            </h3>
            <p className="mt-0.5 break-words text-xs leading-5 text-text-secondary">
              {l[d.purpose]} · {summarizeTiming(d)}
            </p>
          </div>
          {!ended && (
            <Switch
              size="sm"
              checked={active}
              disabled={busy}
              ariaLabel={(active ? l.pause : l.resume) + " " + d.title}
              onChange={() => act(plan, active ? "pause" : "resume")}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className={active ? "text-text-primary" : "text-text-tertiary"}>
            {ended
              ? l.ended
              : !active
                ? l.paused
                : next
                  ? l.next + " · " + next
                  : latest?.status === "confirm"
                    ? l.confirmRun
                    : l.queued}
          </span>
          {waiting ? (
            <button
              type="button"
              className={`break-words text-left hover:underline ${needsAttention ? "text-warning-text" : "text-text-secondary"}`}
              disabled={busy}
              onClick={() => results(plan, waiting)}
            >
              {needsAttention ? l.attention : l.recent} · {t(["status." + waiting.status, "unknown"])}
            </button>
          ) : (
            <span className="text-text-tertiary">{l.noResult}</span>
          )}
        </div>
        <div className="-ml-2 flex flex-wrap items-center gap-1">
          {active && (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || !!runPending}
              onClick={() => act(plan, "run-now")}
            >
              <Play className="h-3 w-3" />
              {l["run-now"]}
            </Button>
          )}
          {!ended && (
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => edit(plan)}>
              {l.edit}
            </Button>
          )}
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => results(plan)}>
            {l.history}
          </Button>
          {!ended && (
            <IconButton
              size="xs"
              ariaLabel={l.more + " " + d.title}
              aria-expanded={more}
              disabled={busy}
              onClick={() => setMore(!more)}
            >
              <Ellipsis className="h-4 w-4" />
            </IconButton>
          )}
          {more && !ended && (
            <>
              {active && nextAt !== null && (
                <Button size="xs" variant="ghost" disabled={busy} onClick={() => act(plan, "skip")}>
                  {l.skip}
                </Button>
              )}
              <Button size="xs" variant="danger-ghost" disabled={busy} onClick={() => act(plan, "end")}>
                {l.end}
              </Button>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

export function ScheduleList(props: Props) {
  const { onClose, edit, results, busy, notice, error } = props;
  const l = useScheduleLabels();
  const [plans, setPlans] = useState<Plan[]>();
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const current = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setReading(true);
    setFailed(false);
    void overview(request.signal)
      .then(
        (data) => {
          if (!request.signal.aborted) setPlans(data);
        },
        () => {
          if (!request.signal.aborted) setFailed(true);
        },
      )
      .finally(() => {
        if (!request.signal.aborted) setReading(false);
      });
  }, []);
  useEffect(() => {
    reload();
    window.addEventListener("focus", reload);
    return () => {
      current.current?.abort();
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  return (
    <Modal open closable={!busy} onClose={onClose} width={720} title={l.title} footer={null}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm font-medium">{l.device}</p>
        <IconButton
          size="sm"
          ariaLabel={l.refresh}
          disabled={busy || reading}
          onClick={() => {
            props.onReload();
            reload();
          }}
        >
          <RefreshCw className="h-4 w-4" />
        </IconButton>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => results()}>
          <History className="h-4 w-4" />
          {l.recent}
        </Button>
        <Button size="sm" variant="primary" autoFocus disabled={busy} onClick={() => edit()}>
          <Plus className="h-4 w-4" />
          {l.add}
        </Button>
      </div>
      <p className="mb-2 mt-1.5 text-xs leading-5 text-text-secondary">{l.condition}</p>
      {notice && (
        <p role="status" className="py-1.5 text-sm font-medium">
          {notice}
        </p>
      )}
      {(failed || error) && (
        <div className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span role="alert" className="text-danger-text">
            {failed ? l.loadError : error}
          </span>
          <Button
            size="xs"
            disabled={reading}
            onClick={() => {
              props.onReload();
              reload();
            }}
          >
            {l.retry}
          </Button>
        </div>
      )}
      {!plans && !failed && (
        <p role="status" className="py-10 text-center text-text-secondary">
          {l.load}
        </p>
      )}
      {plans?.length === 0 && !failed && (
        <div className="mx-auto flex max-w-sm flex-col items-center gap-2 py-10 text-center">
          <Clock3 aria-hidden className="mb-2 h-9 w-9 text-primary" strokeWidth={1.5} />
          <h3 className="text-heading-2 font-semibold">{l.empty}</h3>
          <p className="text-sm leading-6 text-text-secondary">{l.emptyHint}</p>
        </div>
      )}
      {plans && plans.length > 0 && (
        <ul className="divide-y divide-border pt-2">
          {plans.map((plan) => (
            <PlanRow key={plan.id + "/" + plan.version} plan={plan} {...props} busy={busy || failed} />
          ))}
        </ul>
      )}
    </Modal>
  );
}
