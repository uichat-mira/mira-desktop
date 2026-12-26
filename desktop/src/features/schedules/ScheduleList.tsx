import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, Clock3, Ellipsis, FileText, History, Play, Plus, RefreshCw, ScanText, Sunrise } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/shared/ui/Button";
import { Switch } from "@/shared/ui/Switch";
import { formatDate, overview, type Action, type Plan, type ScheduleResult } from "./api";
import { useScheduleLabels } from "./labels";
import { summarizeTiming } from "./timing";
import { SchedulePanel } from "./SchedulePanel";
import { ScheduleSourceSummary } from "./ScheduleSource";

const icons = { reminder: Bell, report: FileText, monitor: ScanText, morning: Sunrise };
type Props = {
  edit: (plan?: Plan) => void;
  results: (plan?: Plan, result?: ScheduleResult) => void;
  act: (plan: Plan, action: Action) => void;
  onSelect: (id: string) => void;
  selectedId?: string;
  panel?: ReactNode;
  lockSelection?: boolean;
  notice?: string;
  focusId?: string;
  onReload: () => void;
  busy: boolean;
  error?: string;
};

const attentionStatuses = [
  "confirm", "waiting_approval", "waiting_user", "needs_recovery", "source_invalid",
  "source_failed", "source_unread", "failed", "blocked",
];
const pendingStatuses = ["running", "queued", "waiting_approval", "waiting_user", "needs_recovery"];

function usePlanStatus(plan: Plan) {
  const l = useScheduleLabels();
  const { i18n, t } = useTranslation(undefined, { keyPrefix: "app.scheduleResults" });
  const { definition: d, latest, pending, nextAt, state } = plan;
  const waiting = pending ?? latest;
  const needsAttention = waiting && attentionStatuses.includes(waiting.status);
  const next = nextAt === null ? null : formatDate(nextAt, i18n.language, d.rule.zone);
  const active = state === "active";
  const ended = state === "ended";
  return {
    active, ended, waiting, needsAttention,
    runPending: waiting && pendingStatuses.includes(waiting.status),
    next: ended ? l.ended : !active ? l.paused : next ??
      (latest?.status === "confirm" ? l.confirmRun : l.queued),
    showNext: active && next !== null,
    resultLabel: needsAttention ? l.attention : l.recent,
    result: waiting ? t(["status." + waiting.status, "unknown"]) : l.noResult,
  };
}

function PlanRow({ plan, selected, disabled, onSelect, focusId }: {
  plan: Plan; selected: boolean; disabled: boolean; onSelect: () => void; focusId?: string;
}) {
  const l = useScheduleLabels();
  const { definition: d } = plan;
  const status = usePlanStatus(plan);
  const Icon = icons[d.purpose];
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focusId === plan.id) row.current?.focus();
  }, [focusId, plan.id]);
  return (
    <li ref={row} tabIndex={-1} className="rounded-ui-control focus:outline-none focus:ring-2 focus:ring-primary/20">
      <button
        type="button"
        aria-label={d.title}
        aria-pressed={selected}
        disabled={disabled}
        onClick={onSelect}
        className={`flex w-full items-start gap-2.5 rounded-ui-control px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 disabled:cursor-default ${
          selected ? "bg-surface-secondary text-text-primary" : "hover:bg-surface-soft text-text-primary"
        }`}
      >
        <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-icon-secondary" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium" title={d.title}>{d.title}</span>
          <span className="mt-1 block break-words text-xs text-text-secondary">{l[d.purpose]} · {summarizeTiming(d, true)}</span>
          <span className="mt-1 block break-words text-xs text-text-tertiary">{status.showNext && l.next + " · "}{status.next}</span>
          <span className={`mt-0.5 block break-words text-xs ${status.needsAttention ? "text-warning-text" : "text-text-tertiary"}`}>{status.waiting && status.resultLabel + " · "}{status.result}</span>
        </span>
      </button>
    </li>
  );
}

function PlanDetails({ plan, edit, results, act, busy }: Pick<Props, "edit" | "results" | "act" | "busy"> & { plan: Plan }) {
  const l = useScheduleLabels();
  const [more, setMore] = useState(false);
  const { definition: d, nextAt } = plan;
  const status = usePlanStatus(plan);
  return (
    <SchedulePanel
      title={d.title}
      actions={!status.ended && (
        <Switch
          size="sm"
          checked={status.active}
          disabled={busy}
          ariaLabel={(status.active ? l.pause : l.resume) + " " + d.title}
          onChange={() => act(plan, status.active ? "pause" : "resume")}
        />
      )}
    >
      <div className="max-w-3xl space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          {status.active && (
            <Button size="sm" variant="primary" disabled={busy || !!status.runPending} onClick={() => act(plan, "run-now")}>
              <Play className="h-3.5 w-3.5" />{l["run-now"]}
            </Button>
          )}
          {!status.ended && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => edit(plan)}>{l.edit}</Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => results(plan)}>
            <History className="h-4 w-4" />{l.history}
          </Button>
          {!status.ended && (
            <IconButton size="sm" ariaLabel={l.more + " " + d.title} aria-expanded={more} disabled={busy} onClick={() => setMore(!more)}>
              <Ellipsis className="h-4 w-4" />
            </IconButton>
          )}
          {more && !status.ended && (
            <>
              {status.active && nextAt !== null && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(plan, "skip")}>{l.skip}</Button>
              )}
              <Button size="sm" variant="danger-ghost" disabled={busy} onClick={() => act(plan, "end")}>{l.end}</Button>
            </>
          )}
        </div>
        <dl className="grid gap-x-5 gap-y-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-text-tertiary">{l.next}</dt>
            <dd className="mt-1 break-words text-sm font-medium">{status.next}</dd>
          </div>
          <div>
            <dt className="text-xs text-text-tertiary">{status.resultLabel}</dt>
            <dd className="mt-1 break-words text-sm">
              {status.waiting ? (
                <button type="button" disabled={busy} onClick={() => results(plan, status.waiting)}
                  className={`text-left underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${status.needsAttention ? "text-warning-text" : "text-text-primary"}`}>
                  {status.result}
                </button>
              ) : <span className="text-text-secondary">{status.result}</span>}
            </dd>
          </div>
          <div className="border-t border-border pt-4 sm:col-span-2">
            <dt className="text-xs text-text-tertiary">{l.subject}</dt>
            <dd className="mt-1 break-words text-sm">{l[d.purpose]}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs text-text-tertiary">{l.timing}</dt>
            <dd className="mt-1 break-words text-sm">{summarizeTiming(d)}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs text-text-tertiary">{d.purpose === "reminder" ? l.body : l.instructions}</dt>
            <dd className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{d.instructions}</dd>
          </div>
          <div className="sm:col-span-2">
            <dt className="text-xs text-text-tertiary">{l.scope}</dt>
            <dd className="mt-1 break-words text-sm">
              {d.workspace ? <ScheduleSourceSummary value={d.workspace} /> : l.noSource}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-text-tertiary">{l.model}</dt>
            <dd className="mt-1 break-words text-sm">{d.purpose === "reminder" ? l.noModel : d.model || l.main}</dd>
          </div>
          <div>
            <dt className="text-xs text-text-tertiary">{l.delivery}</dt>
            <dd className="mt-1 text-sm">{d.notification === "local" ? l.local : l.silent}</dd>
          </div>
        </dl>
      </div>
    </SchedulePanel>
  );
}

export function ScheduleList(props: Props) {
  const { edit, results, busy, notice, error, panel, lockSelection, selectedId } = props;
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
        (data) => { if (!request.signal.aborted) setPlans(data); },
        () => { if (!request.signal.aborted) setFailed(true); },
      )
      .finally(() => { if (!request.signal.aborted) setReading(false); });
  }, []);
  useEffect(() => {
    reload();
    window.addEventListener("focus", reload);
    return () => {
      current.current?.abort();
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  const selected = plans?.find((plan) => plan.id === selectedId) ?? plans?.[0];
  const locked = busy || !!lockSelection;
  const refresh = () => { props.onReload(); reload(); };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium">{l.device}</p>
          <p className="mt-0.5 text-xs text-text-secondary">{l.condition}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <IconButton size="sm" ariaLabel={l.refresh} disabled={locked || reading} onClick={refresh}>
            <RefreshCw className="h-4 w-4" />
          </IconButton>
          <Button size="sm" variant="ghost" disabled={locked} onClick={() => results()}>
            <History className="h-4 w-4" />{l.recent}
          </Button>
          <Button size="sm" variant="primary" disabled={locked} onClick={() => edit()}>
            <Plus className="h-4 w-4" />{l.add}
          </Button>
        </div>
      </div>
      {notice && <p role="status" className="shrink-0 text-sm font-medium text-success-text">{notice}</p>}
      {(failed || error) && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <span role="alert" className="text-danger-text">{failed ? l.loadError : error}</span>
          <Button size="xs" disabled={reading || locked} onClick={refresh}>{l.retry}</Button>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,34%)_minmax(0,1fr)] gap-4 md:grid-cols-[minmax(13rem,21rem)_minmax(0,1fr)] md:grid-rows-1 md:gap-6">
        <aside aria-label={l.title} className="stable-scrollbar min-h-0 min-w-0 overflow-y-auto border-b border-border pb-2 md:border-b-0 md:border-r md:pb-0 md:pr-4">
          {!plans && !failed && <p role="status" className="py-4 text-center text-xs text-text-secondary">{l.load}</p>}
          <ul className="space-y-1">
            {plans?.map((plan) => (
              <PlanRow key={plan.id + "/" + plan.version} plan={plan} focusId={props.focusId} selected={(!panel || !!selectedId) && selected?.id === plan.id}
                disabled={locked} onSelect={() => props.onSelect(plan.id)} />
            ))}
          </ul>
        </aside>
        <div className="min-h-0 min-w-0 overflow-hidden">
          {panel ?? (selected ? (
            <PlanDetails key={selected.id} plan={selected} {...props} busy={busy || failed} />
          ) : plans?.length === 0 && !failed ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 overflow-y-auto px-4 text-center">
              <Clock3 aria-hidden className="h-9 w-9 text-icon-secondary" strokeWidth={1.5} />
              <h2 className="text-heading-2 font-semibold">{l.empty}</h2>
              <p className="max-w-sm text-sm leading-6 text-text-secondary">{l.emptyHint}</p>
            </div>
          ) : null)}
        </div>
      </div>
    </div>
  );
}
