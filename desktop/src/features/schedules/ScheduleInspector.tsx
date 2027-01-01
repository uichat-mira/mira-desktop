import {
  ArrowLeft,
  Bell,
  BellOff,
  Brain,
  CalendarDays,
  ChevronRight,
  Ellipsis,
  FolderOpen,
  History,
  Pencil,
  Play,
  SkipForward,
  CircleStop,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { Switch } from "@/shared/ui/Switch";
import type { AgendaItem, Plan } from "./api";
import { useHistoryLabels } from "./historyLabels";
import { useScheduleLabels } from "./labels";
import { ScheduleSourceSummary } from "./ScheduleSource";
import { dayLabels, days, summarizeTiming, wording as tr } from "./timing";
import { useScheduleHistory } from "./useScheduleHistory";
import {
  menuTrigger,
  dateLabel,
  planStatus,
  PurposeMark,
  relativeDay,
  Status,
  timeLabel,
  visual,
  type PlanActions,
} from "./schedulePresentation";

function Timeline({ plan, results, busy }: Pick<PlanActions, "results" | "busy"> & { plan: Plan }) {
  const { page, failed, busy: reading, more } = useScheduleHistory(plan.id, undefined, "all", 3);
  const { i18n } = useTranslation();
  const h = useHistoryLabels(),
    l = useScheduleLabels();
  return (
    <section className="mt-5 border-t border-border pt-4">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="text-sm font-medium">{tr("最近执行", "Recent runs")}</h3>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => results(plan)}>
          {tr("全部记录", "All runs")}
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
      {failed && (
        <Button size="sm" variant="ghost" onClick={more} disabled={reading}>
          {l.retry}
        </Button>
      )}
      {page?.results.map((row) => {
        const at = row.scheduledAt ?? row.recordedAt;
        return (
          <button
            type="button"
            key={row.id}
            disabled={busy}
            onClick={() => results(plan, row)}
            className="flex w-full items-center gap-3 rounded-ui-control px-1 py-3 text-left text-xs hover:bg-surface-soft focus-visible:ring-2 focus-visible:ring-primary/20"
          >
            <Status value={row.status} />
            <span className="shrink-0 tabular-nums text-text-secondary">
              {relativeDay(at, i18n.language)} {timeLabel(at)}
            </span>
            <span className="ml-auto truncate text-text-tertiary">
              {row.scheduledAt === null ? h.manual : h.more}
            </span>
            <ChevronRight className="size-3.5 shrink-0 text-icon-secondary" />
          </button>
        );
      })}
    </section>
  );
}

type Props = PlanActions & { plan: Plan; item?: AgendaItem; onBack: () => void };
export default function ScheduleInspector({ plan, item, onBack, edit, results, act, busy }: Props) {
  const l = useScheduleLabels(),
    h = useHistoryLabels();
  const {
    i18n: { language },
  } = useTranslation();
  const { definition: d, state, nextAt } = plan;
  const active = state === "active",
    ended = state === "ended";
  const { record, attention, locked } = planStatus(plan);
  const at = item?.at ?? nextAt;
  const rule = d.rule;
  const pausedOrEmpty = ended
    ? l.ended
    : !active
      ? l.paused
      : record?.status === "confirm"
        ? l.confirmRun
        : l.queued;
  const week =
    rule.kind === "calendar" && (rule.frequency === "WEEKLY" || (rule.frequency === "DAILY" && rule.every === 1));
  const weekdays = rule.kind === "calendar" ? rule.weekdays : undefined;
  return (
    <section className="stable-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto py-4 lg:border-l lg:border-border lg:pl-7 lg:pr-1 lg:pt-6">
      <div className="mb-3 lg:hidden">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ArrowLeft className="size-4" />
          {item ? tr("返回日程", "Back to agenda") : l.list}
        </Button>
      </div>
      <div className="flex items-start gap-3">
        <PurposeMark purpose={d.purpose} large />
        <div className="min-w-0 flex-1">
          <p className={`text-xs font-medium ${visual[d.purpose].ink}`}>{l[d.purpose]}</p>
          <h2 className="mt-0.5 break-words font-serif text-xl font-semibold">{d.title}</h2>
          {item?.title && item.title !== d.title && (
            <p className="mt-1 break-words text-xs text-text-secondary">
              {tr("当时名称", "Original title")} · {item.title}
            </p>
          )}
        </div>
        {ended ? (
          <Status value="ended" />
        ) : (
          <div className="mt-1 flex shrink-0 items-center gap-2 text-xs text-text-secondary">
            {active ? tr("已启用", "Enabled") : l.paused}
            <Switch
              size="sm"
              checked={active}
              disabled={busy}
              ariaLabel={(active ? l.pause : l.resume) + " " + d.title}
              onChange={() => act(plan, active ? "pause" : "resume")}
            />
          </div>
        )}
      </div>
      {attention && record && !item && (
        <button
          type="button"
          disabled={busy}
          onClick={() => results(plan, record)}
          className="mt-4 flex w-full items-center gap-2 rounded-ui-control bg-warning-soft px-3 py-2.5 text-xs focus-visible:ring-2 focus-visible:ring-primary/20"
        >
          <Status value={record.status} />
          <span className="ml-auto shrink-0">{tr("查看本次执行", "View run")}</span>
          <ChevronRight className="size-4" />
        </button>
      )}
      <div className="my-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-text-tertiary">
            {!item
              ? h.next
              : item.id
                ? item.manual
                  ? h.manual
                  : tr("本次记录", "This run")
                : tr("预计运行", "Expected")}
          </p>
          {at !== null ? (
            <p className="flex items-baseline gap-2">
              <span className="text-3xl font-medium tabular-nums">{timeLabel(at)}</span>
              <span className="text-sm">{item ? dateLabel(at, language) : relativeDay(at, language)}</span>
            </p>
          ) : (
            <p className="mt-1 text-sm">{pausedOrEmpty}</p>
          )}
        </div>
        {item?.id ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => results(plan, item)}>
            <Status value={item.status} />
            <ChevronRight className="size-4" />
          </Button>
        ) : (
          week &&
          (rule.frequency === "DAILY" || weekdays) && (
            <div className="flex gap-1" aria-hidden>
              {days.map((day, index) => (
                <span
                  key={day}
                  className={`grid size-6 place-items-center rounded-md text-xs ${rule.frequency === "DAILY" || weekdays?.includes(day) ? "bg-primary/10 font-medium text-primary" : "bg-surface-soft text-text-tertiary"}`}
                >
                  {dayLabels()[index].replace("周", "").slice(0, 2)}
                </span>
              ))}
            </div>
          )
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {active && (
          <Button size="sm" variant="secondary" disabled={busy || locked} onClick={() => act(plan, "run-now")}>
            <Play className="size-3.5" />
            {l["run-now"]}
          </Button>
        )}
        {!ended && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => edit(plan)}>
            <Pencil className="size-3.5" />
            {l.edit}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => results(plan)}>
          <History className="size-4" />
          {l.history}
        </Button>
        {!ended && (
          <DropdownMenu
            align="end"
            trigger={
              <button type="button" className={menuTrigger} aria-label={l.more + " " + d.title} disabled={busy}>
                <Ellipsis className="size-4" />
              </button>
            }
            items={[
              ...(active && nextAt !== null
                ? [{ id: "skip", label: l.skip, leadingIcon: <SkipForward className="size-4" /> }]
                : []),
              { id: "end", label: l.end, tone: "danger", leadingIcon: <CircleStop className="size-4" /> },
            ]}
            onSelect={({ id }) => act(plan, id === "skip" ? "skip" : "end")}
          />
        )}
      </div>
      <section className="mt-5 border-t border-border pt-4">
        <h3 className="text-sm font-medium">{d.purpose === "reminder" ? l.body : l.instructions}</h3>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-text-secondary">
          {d.instructions}
        </p>
        <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-xs leading-5 text-text-tertiary [&_dd]:break-words [&_dd]:text-text-secondary [&_svg]:mr-1.5 [&_svg]:inline [&_svg]:size-3.5">
          {item && (
            <>
              <dt>{h.next}</dt>
              <dd>{nextAt === null ? pausedOrEmpty : relativeDay(nextAt, language) + " " + timeLabel(nextAt)}</dd>
            </>
          )}
          <dt>{l.timing}</dt>
          <dd>
            <CalendarDays />
            {summarizeTiming(d)}
          </dd>
          {d.purpose !== "reminder" && (
            <>
              <dt>{l.scope}</dt>
              <dd>
                <FolderOpen />
                {d.workspace ? <ScheduleSourceSummary value={d.workspace} /> : l.noSource}
              </dd>
            </>
          )}
          <dt>{l.model}</dt>
          <dd>
            <Brain />
            {d.purpose === "reminder"
              ? l.noModel
              : (d.purpose === "monitor" ? l.onChange + " · " : "") + (d.model || l.main)}
          </dd>
          <dt>{l.delivery}</dt>
          <dd>
            {d.notification === "local" ? (
              <>
                <Bell />
                {l.local}
              </>
            ) : (
              <>
                <BellOff />
                {l.silent}
              </>
            )}
          </dd>
        </dl>
      </section>
      {plan.latest ? (
        <Timeline key={plan.latest.id + "/" + plan.latest.status} plan={plan} busy={busy} results={results} />
      ) : (
        <p className="mt-5 border-t border-border pt-4 text-xs text-text-tertiary">{l.noResult}</p>
      )}
    </section>
  );
}
