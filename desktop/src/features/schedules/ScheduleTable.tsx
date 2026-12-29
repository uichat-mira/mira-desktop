import { useEffect, useRef, useState } from "react";
import { ArrowDownUp, ChevronDown, Clock3, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { TextInput } from "@/shared/ui/Input";
import type { Plan } from "./api";
import { useScheduleLabels } from "./labels";
import { useHistoryLabels } from "./historyLabels";
import { summarizeTiming, wording as tr } from "./timing";
import {
  menuTrigger,
  planStatus,
  PurposeMark,
  relativeDay,
  Status,
  timeLabel,
  type PlanActions,
} from "./schedulePresentation";
import ScheduleInspector from "./ScheduleInspector";

const columns =
  "grid grid-cols-[minmax(0,1fr)_7.5rem_6rem] items-center gap-2 px-2 xl:grid-cols-[minmax(0,1fr)_9.5rem_8rem] xl:px-3";
const filters = ["all", "running", "attention", "paused", "ended"] as const;
const sorts = ["default", "next", "last", "name"] as const;
const match = (plan: Plan, filter: (typeof filters)[number]) => {
  if (filter === "all") return true;
  if (filter === "running" || filter === "attention") return planStatus(plan)[filter];
  return plan.state === filter;
};

type Props = PlanActions & {
  plans: Plan[];
  selectedId?: string;
  focusId?: string;
  visible: boolean;
  onSelect: (id: string) => void;
};

function PlanRow({
  plan,
  focus,
  selected,
  onSelect,
  busy,
}: {
  plan: Plan;
  focus: boolean;
  selected: boolean;
  busy: boolean;
  onSelect: () => void;
}) {
  const {
    i18n: { language },
  } = useTranslation();
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focus) row.current?.focus();
  }, [focus]);
  const { definition: d, nextAt } = plan;
  return (
    <li
      ref={row}
      tabIndex={-1}
      className="border-b border-border focus-visible:ring-2 focus-visible:ring-primary/20"
    >
      <button
        type="button"
        disabled={busy}
        aria-label={d.title}
        aria-pressed={selected}
        onClick={onSelect}
        className={`${columns} relative w-full py-3.5 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/20 ${selected ? "bg-primary/10 before:absolute before:inset-y-3 before:w-0.5 before:bg-primary" : "hover:bg-surface-soft"}`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <PurposeMark purpose={d.purpose} />
          <span className="min-w-0">
            <span
              className={`block truncate font-medium ${selected ? "text-primary" : "text-text-primary"}`}
              title={d.title}
            >
              {d.title}
            </span>
            <span className="mt-1 block truncate text-xs text-text-tertiary">{summarizeTiming(d, true)}</span>
          </span>
        </span>
        <span className="text-xs tabular-nums text-text-secondary">
          {nextAt === null ? "—" : relativeDay(nextAt, language) + " " + timeLabel(nextAt)}
        </span>
        <Status value={planStatus(plan).display} />
      </button>
    </li>
  );
}

export default function ScheduleTable(props: Props) {
  const { plans, selectedId, focusId, onSelect, busy } = props;
  const l = useScheduleLabels(),
    h = useHistoryLabels();
  const {
    i18n: { language },
  } = useTranslation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const [sort, setSort] = useState<(typeof sorts)[number]>("default");
  const [inspecting, setInspecting] = useState(!!focusId);
  const search = useRef<HTMLDivElement>(null);
  function clear() {
    setFilter("all");
    setQuery("");
    setInspecting(false);
  }
  useEffect(() => {
    if (focusId) {
      clear();
      setInspecting(true);
    }
  }, [focusId]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && search.current?.offsetWidth) {
        e.preventDefault();
        search.current.querySelector("input")?.focus();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const labels = {
    all: h.all,
    running: tr("执行中", "Running"),
    attention: h.pending,
    paused: l.paused,
    ended: l.ended,
  };
  const order = {
    default: tr("默认顺序", "Default"),
    next: h.next,
    last: tr("最近执行", "Last run"),
    name: l.name,
  };
  const term = query.trim().toLocaleLowerCase();
  const rows = plans.filter(
    (p) =>
      match(p, filter) &&
      (!term ||
        [
          p.definition.title,
          p.definition.instructions,
          p.definition.workspace?.relativePath,
          l[p.definition.purpose],
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(term)),
  );
  if (sort === "next") rows.sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity));
  if (sort === "last") rows.sort((a, b) => (b.latest?.recordedAt ?? 0) - (a.latest?.recordedAt ?? 0));
  if (sort === "name") rows.sort((a, b) => a.definition.title.localeCompare(b.definition.title, language));
  const selected = rows.find((p) => p.id === selectedId) ?? rows[0];
  const inspect = inspecting && selected;
  return (
    <>
      <div
        className={`${inspect ? "hidden lg:flex" : "flex"} shrink-0 flex-wrap items-center justify-between gap-2 py-3.5`}
      >
        <div role="group" aria-label={tr("筛选计划", "Filter schedules")} className="flex flex-wrap gap-1">
          {filters.map((f) => {
            const n = plans.filter((p) => match(p, f)).length;
            return (
              <Button
                key={f}
                size="sm"
                variant="ghost"
                aria-pressed={filter === f}
                onClick={() => {
                  setFilter(f);
                  setInspecting(false);
                }}
                className={
                  filter === f ? "bg-surface-secondary font-medium text-text-primary" : "text-text-secondary"
                }
              >
                {labels[f]}
                <span
                  className={`ml-1 rounded px-1 text-xs tabular-nums ${n && f === "attention" ? "bg-warning-soft text-warning-text" : "text-text-tertiary"}`}
                >
                  {n}
                </span>
              </Button>
            );
          })}
        </div>
        <div ref={search} className="flex items-center gap-1.5">
          <div className="relative w-48 xl:w-64">
            <TextInput
              type="search"
              compact
              ariaLabel={tr("搜索任务", "Search schedules")}
              value={query}
              placeholder={tr("搜索任务", "Search schedules")}
              onChange={(q) => {
                setQuery(q);
                setInspecting(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
              }}
            />
            {!query && (
              <Search
                aria-hidden
                className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-icon-secondary"
              />
            )}
          </div>
          <DropdownMenu
            align="end"
            trigger={
              <button type="button" aria-label={tr("排序", "Sort")} className={menuTrigger}>
                <ArrowDownUp className="size-4" />
              </button>
            }
            items={sorts.map((id) => ({ id, label: order[id], checked: sort === id }))}
            onSelect={({ id }) => setSort(id as typeof sort)}
          />
        </div>
      </div>
      <div className="grid min-h-0 flex-1 grid-rows-1 border-t border-border lg:grid-cols-[minmax(0,1.36fr)_minmax(23rem,1fr)]">
        <aside
          aria-label={l.title}
          className={`${inspect ? "hidden lg:flex" : "flex"} min-h-0 min-w-0 flex-col lg:pr-5 xl:pr-7`}
        >
          <div className={`${columns} shrink-0 border-b border-border py-2.5 text-xs text-text-tertiary`}>
            <span>{l.name}</span>
            <button
              type="button"
              onClick={() => setSort(sort === "next" ? "default" : "next")}
              className="flex items-center gap-1 focus-visible:ring-2 focus-visible:ring-primary/20"
            >
              {h.next}
              <ChevronDown className={`size-3.5 ${sort === "next" ? "text-primary" : ""}`} />
            </button>
            <span>{tr("最近状态", "Status")}</span>
          </div>
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {rows.map((p) => (
              <PlanRow
                key={p.id}
                plan={p}
                focus={focusId === p.id}
                selected={selected === p}
                busy={busy}
                onSelect={() => {
                  onSelect(p.id);
                  setInspecting(true);
                }}
              />
            ))}
            {!selected && (
              <li className="flex flex-col items-center gap-3 py-12 text-sm text-text-secondary">
                {h.noMatch}
                <Button size="sm" variant="secondary" onClick={clear}>
                  {tr("清除筛选", "Clear filters")}
                </Button>
              </li>
            )}
          </ul>
          <footer className="flex items-center gap-1.5 border-t border-border pt-2 text-xs text-text-tertiary">
            <span className="mr-auto">{tr("共 " + rows.length + " 项", rows.length + " schedules")}</span>
            <Clock3 className="size-3.5" />
            {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </footer>
        </aside>
        {props.visible && selected && (
          <div className={`${inspect ? "flex" : "hidden lg:flex"} min-h-0 min-w-0`}>
            <ScheduleInspector key={selected.id} plan={selected} {...props} onBack={() => setInspecting(false)} />
          </div>
        )}
      </div>
    </>
  );
}
