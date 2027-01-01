import { useTranslation } from "react-i18next";
import { CalendarDays, Clock3 } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import type { AgendaItem, Plan } from "./api";
import { useScheduleLabels } from "./labels";
import { dayLabels, wording as tr } from "./timing";
import { dateStart, slotKey, Status, timeLabel, visual } from "./schedulePresentation";

export type Entry = { plan: Plan; item: AgendaItem };
type GridProps = {
  days: number[];
  entries: Entry[];
  onDate: (date: number) => void;
  onPick: (entry: Entry) => void;
};
const grid = "grid grid-cols-[3.25rem_repeat(7,minmax(0,1fr))]";

function EventButton({
  entry,
  onPick,
  full,
  selected,
}: {
  entry: Entry;
  onPick: GridProps["onPick"];
  full?: boolean;
  selected?: boolean;
}) {
  const { plan, item } = entry;
  const l = useScheduleLabels();
  const { i18n } = useTranslation();
  const { purpose, title } = plan.definition;
  const { ink, icon: Icon } = visual[purpose];
  const name = item.title || title;
  const expected = tr("预计", "Expected");
  return (
    <button
      type="button"
      aria-pressed={full ? !!selected : undefined}
      title={
        name +
        " · " +
        new Date(item.at).toLocaleString(i18n.language, { timeZoneName: "short" }) +
        (item.id ? "" : " · " + expected)
      }
      onClick={() => onPick(entry)}
      className={`w-full min-w-0 rounded-md border-l-2 border-current text-left transition-colors focus-visible:ring-2 focus-visible:ring-primary/30 ${ink} ${full ? "px-3 py-2.5" : "px-1 py-1 md:px-1.5 xl:px-2"} ${selected ? "ring-1 ring-current" : ""}`}
      style={{
        backgroundColor: "color-mix(in srgb,currentColor " + (selected ? 16 : item.id ? 6 : 10) + "%,transparent)",
      }}
    >
      <span className="flex items-center gap-1 text-xs tabular-nums">
        <Icon aria-hidden className={full ? "size-3.5 shrink-0" : "size-3 shrink-0"} />
        {full ? l[purpose] : timeLabel(item.at)}
        <span className="ml-auto flex min-w-0 items-center">
          {item.id ? (
            <Status value={item.status} iconOnly={!full} />
          ) : (
            <>
              <span className={full ? "" : "sr-only"}>{expected}</span>
              {!full && <Clock3 aria-hidden className="size-3 opacity-70" />}
            </>
          )}
        </span>
      </span>
      <span className={`mt-0.5 block truncate font-medium ${full ? "text-sm" : "text-xs"}`}>{name}</span>
    </button>
  );
}

export function WeekGrid({ days, entries, onPick, onDate }: GridProps) {
  const today = dateStart(Date.now());
  const buckets = new Map<number, Entry[][]>();
  const counts = days.map(() => 0);
  for (const e of entries) {
    const d = new Date(e.item.at);
    const index = days.indexOf(dateStart(e.item.at));
    if (index < 0) continue;
    const hour = d.getHours();
    let row = buckets.get(hour);
    if (!row) {
      row = days.map(() => []);
      buckets.set(hour, row);
    }
    row[index].push(e);
    counts[index]++;
  }
  const labels = dayLabels();
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-auto border-t border-border">
      <div className="flex min-h-0 min-w-[44rem] flex-1 flex-col">
        <div className={grid + " shrink-0 border-b border-border"}>
          <div className="flex items-center text-icon-secondary">
            <CalendarDays className="size-4" />
          </div>
          {days.map((d, i) => (
            <button
              type="button"
              key={d}
              onClick={() => onDate(d)}
              aria-current={today === d ? "date" : undefined}
              className={`flex items-center gap-1.5 border-l border-border px-2 py-2.5 text-xs hover:bg-surface-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/20 ${d === today ? "bg-primary/5 text-primary" : "text-text-secondary"}`}
            >
              <span
                className={`grid size-8 place-items-center rounded-full text-lg font-semibold ${d === today ? "bg-primary text-white" : "text-text-primary"}`}
              >
                {new Date(d).getDate()}
              </span>
              {today === d ? tr("今天", "Today") : labels[i]}
              <span className="ml-auto hidden text-text-tertiary lg:inline">{counts[i] + tr(" 项", "")}</span>
            </button>
          ))}
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {!entries.length && (
            <p className="m-auto py-6 text-sm text-text-secondary">{tr("本周没有安排", "No events this week")}</p>
          )}
          {[...buckets]
            .sort(([a], [b]) => a - b)
            .map(([hour, row]) => (
              <div key={hour} className={grid + " min-h-14 grow shrink-0 border-b border-border"}>
                <span className="pt-2.5 text-xs tabular-nums text-text-tertiary">
                  {String(hour).padStart(2, "0")}:00
                </span>
                {row.map((slots, i) => (
                  <div
                    key={days[i]}
                    className={`flex min-w-0 flex-col gap-1 border-l border-border p-1 ${days[i] === today ? "bg-primary/5" : i >= 5 ? "bg-surface-soft/50" : ""}`}
                  >
                    {slots.map((e) => (
                      <EventButton key={slotKey(e.item)} entry={e} onPick={onPick} />
                    ))}
                  </div>
                ))}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}

export function DayAgenda({
  days,
  entries,
  onDate,
  onPick,
  day,
  selected,
  add,
}: GridProps & {
  day: number;
  selected?: Entry;
  add?: () => void;
}) {
  return (
    <>
      <div className="grid grid-cols-7 gap-1 py-3">
        {days.map((d, i) => (
          <button
            type="button"
            key={d}
            aria-pressed={d === day}
            onClick={() => onDate(d)}
            className={`flex flex-col items-center gap-1 rounded-ui-control py-1.5 text-xs hover:bg-surface-secondary focus-visible:ring-2 focus-visible:ring-primary/20 ${d === day ? "bg-primary/10 text-primary" : "text-text-secondary"}`}
          >
            {dayLabels()[i]}
            <span className="text-lg font-medium">{new Date(d).getDate()}</span>
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {!entries.length && (
          <p className="py-8 text-center text-sm text-text-secondary">{tr("当天没有安排", "No events today")}</p>
        )}
        {entries.map((e) => (
          <div key={slotKey(e.item)} className="grid grid-cols-[4.5rem_minmax(0,1fr)]">
            <span className="pt-5 text-sm font-medium tabular-nums">{timeLabel(e.item.at)}</span>
            <div className="relative border-l border-border py-1.5 pl-5">
              <span
                aria-hidden
                className={`absolute -left-1 top-6 size-2 rounded-full bg-current ring-4 ring-surface-primary ${visual[e.plan.definition.purpose].ink}`}
              />
              <EventButton entry={e} full selected={e === selected} onPick={onPick} />
            </div>
          </div>
        ))}
      </div>
      {add && (
        <div className="flex justify-end pt-1">
          <Button size="xs" variant="link" onClick={add}>
            {tr("在这天新建", "New on this day")}
          </Button>
        </div>
      )}
    </>
  );
}

export function AgendaFooter({ count, truncated, week }: { count: number; truncated: boolean; week: boolean }) {
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border pt-2 text-xs text-text-tertiary">
      <CalendarDays className="size-3.5" />
      {tr("显示 " + count + " 次安排", count + " events shown")}
      {truncated && (
        <span role="status" className="text-warning-text">
          {tr("仅显示部分安排，请查看单日或执行历史", "Partial range. See a day or run history.")}
        </span>
      )}
      <span className="ml-auto inline-flex items-center gap-2">
        <Clock3 className="size-3.5" />
        {Intl.DateTimeFormat().resolvedOptions().timeZone}
      </span>
      {week && <span>{tr("仅显示有安排的时段", "Scheduled hours only")}</span>}
    </footer>
  );
}
