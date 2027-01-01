import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/shared/ui/Button";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { agenda, type AgendaPage, type Plan, type Purpose } from "./api";
import { useScheduleLabels } from "./labels";
import { wording as tr } from "./timing";
import { addDays, dateStart, purposes, slotKey, visual, type PlanActions } from "./schedulePresentation";
import { AgendaFooter, DayAgenda, WeekGrid, type Entry } from "./ScheduleAgenda";
import ScheduleInspector from "./ScheduleInspector";

type Props = PlanActions & {
  visible: boolean;
  plans: Plan[];
  selectedId?: string;
  focusId?: string;
  onSelect: (id: string) => void;
  onRefresh: () => void;
};
type WindowData = { from: number; to: number; plans: Plan[]; page?: AgendaPage };

function useAgenda(from: number, to: number, plans: Plan[], visible: boolean) {
  const [snapshot, set] = useState<WindowData>();
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void agenda(from, to, signal).then(
      (page) => {
        if (!signal.aborted) set({ from, to, plans, page });
      },
      () => {
        if (!signal.aborted) set({ from, to, plans });
      },
    );
    return () => controller.abort();
  }, [from, to, plans, visible]);
  if (snapshot?.from === from && snapshot.to === to && snapshot.plans === plans) return snapshot;
}

type Period = "week" | "day";
export default function ScheduleCalendar(props: Props) {
  const { plans, onSelect, selectedId, focusId, onRefresh, busy } = props;
  const l = useScheduleLabels();
  const {
    i18n: { language },
  } = useTranslation();
  const [period, setPeriod] = useState<Period>("week");
  const [day, setDay] = useState(() => dateStart(Date.now()));
  const [filter, setFilter] = useState<Purpose>();
  const [key, setKey] = useState<string>();
  const [inspect, setInspect] = useState(false);
  const week = period === "week";
  const monday = addDays(day, -((new Date(day).getDay() + 6) % 7));
  const dates = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const from = week ? monday : day;
  const snapshot = useAgenda(from, addDays(from, week ? 7 : 1), plans, props.visible && !busy);
  const page = snapshot?.page;
  const byId = new Map(plans.map((p) => [p.id, p]));
  const entries: Entry[] = [];
  for (const item of page?.items ?? []) {
    const plan = byId.get(item.planId);
    if (plan && (!filter || plan.definition.purpose === filter)) entries.push({ item, plan });
  }
  const selected = key
    ? entries.find((e) => slotKey(e.item) === key)
    : (entries.find((e) => e.plan.id === selectedId) ?? entries[0]);
  function move(at: number, view: Period) {
    setDay(dateStart(at));
    setPeriod(view);
    setKey(undefined);
    setInspect(false);
  }
  function pick({ plan, item }: Entry) {
    onSelect(plan.id);
    setDay(dateStart(item.at));
    setPeriod("day");
    setKey(slotKey(item));
    setInspect(true);
  }
  const focusPlan = props.visible && plans.find((p) => p.id === focusId);
  useEffect(() => {
    if (!focusPlan) return;
    const at = focusPlan.nextAt ?? focusPlan.latest?.scheduledAt ?? focusPlan.latest?.recordedAt;
    if (at != null) {
      setFilter(undefined);
      move(at, "day");
    }
  }, [focusId, focusPlan]);
  const fmt = new Intl.DateTimeFormat(language, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(!week && { weekday: "short" }),
  });
  const heading = week ? fmt.formatRange(new Date(monday), new Date(dates[6])) : fmt.format(new Date(day));
  const grid = { days: dates, entries, onPick: pick, onDate: (d: number) => move(d, "day") };
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 py-3.5">
        <Button size="sm" variant="secondary" onClick={() => move(Date.now(), period)}>
          {tr("今天", "Today")}
        </Button>
        <IconButton
          size="sm"
          ariaLabel={week ? tr("上一周", "Previous week") : tr("上一天", "Previous day")}
          onClick={() => move(addDays(day, week ? -7 : -1), period)}
        >
          <ChevronLeft className="size-4" />
        </IconButton>
        <IconButton
          size="sm"
          ariaLabel={week ? tr("下一周", "Next week") : tr("下一天", "Next day")}
          onClick={() => move(addDays(day, week ? 7 : 1), period)}
        >
          <ChevronRight className="size-4" />
        </IconButton>
        <h2 className="mr-auto text-sm font-semibold">{heading}</h2>
        <div className="flex flex-wrap gap-1 xl:gap-3">
          {purposes.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={p === filter}
              onClick={() => {
                setFilter(p === filter ? undefined : p);
                setKey(undefined);
                setInspect(false);
              }}
              className={`inline-flex items-center gap-1.5 rounded-ui-control px-1 py-1 text-xs focus-visible:ring-2 focus-visible:ring-primary/20 ${filter && filter !== p ? "text-text-tertiary line-through" : "text-text-secondary"}`}
            >
              <span className={`size-2 rounded-[3px] bg-current ${visual[p].ink}`} />
              {l[p]}
            </button>
          ))}
        </div>
        <SegmentedTabs<Period>
          size="sm"
          value={period}
          onChange={(v) => move(day, v)}
          items={[
            { value: "week", label: tr("周", "Week") },
            { value: "day", label: tr("日", "Day") },
          ]}
        />
      </div>
      {!snapshot ? (
        <p className="py-6 text-center text-xs text-text-secondary" role="status">
          {l.load}
        </p>
      ) : !page ? (
        <div role="alert" className="flex items-center justify-center gap-2 py-8 text-sm text-danger-text">
          {l.loadError}
          <Button variant="secondary" size="sm" disabled={busy} onClick={onRefresh}>
            {l.retry}
          </Button>
        </div>
      ) : (
        <>
          {week ? (
            <WeekGrid {...grid} />
          ) : (
            <div className="grid min-h-0 flex-1 grid-rows-1 border-t border-border lg:grid-cols-[minmax(0,1.36fr)_minmax(23rem,1fr)]">
              <div
                className={`${inspect && selected ? "hidden lg:flex" : "flex"} min-h-0 min-w-0 flex-col lg:pr-6`}
              >
                <DayAgenda
                  {...grid}
                  day={day}
                  selected={selected}
                  add={day >= dateStart(Date.now()) ? () => props.edit(undefined, undefined, day) : undefined}
                />
              </div>
              {key && !selected && (
                <p role="status" className="hidden p-6 text-sm text-text-secondary lg:block">
                  {tr("这次安排已变更，请重新选择。", "This entry has changed. Select another event.")}
                </p>
              )}
              {props.visible && selected && (
                <div className={`${inspect ? "flex" : "hidden lg:flex"} min-h-0 min-w-0`}>
                  <ScheduleInspector
                    key={selected.plan.id}
                    {...props}
                    plan={selected.plan}
                    item={selected.item}
                    onBack={() => setInspect(false)}
                  />
                </div>
              )}
            </div>
          )}
          <AgendaFooter count={entries.length} truncated={page.truncated} week={week} />
        </>
      )}
    </>
  );
}
