import {
  Bell,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CirclePause,
  CircleStop,
  FileText,
  LoaderCircle,
  ScanText,
  ShieldCheck,
  Sunrise,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Action, AgendaItem, Plan, Purpose, ScheduleResult } from "./api";
import { useScheduleLabels } from "./labels";
import { wording as tr } from "./timing";

// Radix uses the trigger's native ref for positioning and keyboard focus.
export const menuTrigger =
  "inline-grid size-8 shrink-0 place-items-center rounded-ui-control text-icon-secondary hover:bg-surface-secondary focus-visible:ring-2 focus-visible:ring-primary/20";
export type PlanActions = {
  edit: (plan?: Plan, purpose?: Purpose, date?: number) => void;
  results: (plan?: Plan, record?: Pick<ScheduleResult, "planId" | "id">) => void;
  act: (plan: Plan, action: Action) => void;
  busy: boolean;
};

export const purposes: Purpose[] = ["reminder", "report", "morning", "monitor"];
export const visual = {
  reminder: { icon: Bell, ink: "text-warning-text" },
  report: { icon: FileText, ink: "text-info-text" },
  morning: { icon: Sunrise, ink: "text-success-text" },
  monitor: { icon: ScanText, ink: "text-[color:oklch(from_rgb(var(--color-info-text))_l_0.10_300)]" },
};
export function PurposeMark({ purpose, large }: { purpose: Purpose; large?: boolean }) {
  const { icon: Icon, ink } = visual[purpose];
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center rounded-ui-control bg-[color-mix(in_srgb,currentColor_10%,transparent)] ${ink} ${large ? "size-11" : "size-9"}`}
    >
      <Icon className={large ? "size-5" : "size-4"} />
    </span>
  );
}

export function planStatus(plan: Plan) {
  const record = plan.pending ?? plan.latest;
  const key = record?.status ?? "";
  const running = key === "running" || key === "queued";
  const waiting = ["waiting_approval", "waiting_user", "needs_recovery"].includes(key);
  const attention =
    waiting || ["confirm", "source_invalid", "source_failed", "source_unread", "failed", "blocked"].includes(key);
  const state = plan.state;
  return {
    record,
    attention,
    running,
    locked: running || waiting,
    display: attention || running || state === "active" ? key : state,
  };
}

function tone(key: string) {
  if (["failed", "blocked", "source_failed"].includes(key)) return [CircleAlert, "text-danger-text"] as const;
  if (
    ["confirm", "source_invalid", "source_unread", "waiting_user", "waiting_approval", "needs_recovery"].includes(
      key,
    )
  )
    return [key === "waiting_approval" ? ShieldCheck : CircleAlert, "text-warning-text"] as const;
  if (key === "running" || key === "queued") return [LoaderCircle, "text-info-text"] as const;
  if (key === "reminder" || key === "completed") return [CircleCheck, "text-success-text"] as const;
  return [
    key === "paused" ? CirclePause : key === "ended" ? CircleStop : key ? CircleMinus : CircleDashed,
    "text-text-tertiary",
  ] as const;
}

export function Status({ value, iconOnly }: { value: string; iconOnly?: boolean }) {
  const { t } = useTranslation(undefined, { keyPrefix: "app.scheduleResults" });
  const l = useScheduleLabels();
  const [Icon, color] = tone(value);
  const label = !value
    ? l.noResult
    : value === "paused" || value === "ended"
      ? l[value]
      : t(["status." + value, "unknown"]);
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 text-xs ${color}`} title={label}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className={iconOnly ? "sr-only" : "truncate"}>{label}</span>
    </span>
  );
}

export function dateStart(at: number) {
  const d = new Date(at);
  return d.setHours(0, 0, 0, 0);
}
export function addDays(at: number, n: number) {
  const d = new Date(at);
  d.setDate(d.getDate() + n);
  return dateStart(d.getTime());
}
export function dateLabel(at: number, lang: string) {
  const date = new Date(at);
  return date.toLocaleDateString(lang, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
  });
}
export function relativeDay(at: number, lang: string) {
  const today = dateStart(Date.now());
  const day = dateStart(at);
  return day === today
    ? tr("今天", "Today")
    : day === addDays(today, 1)
      ? tr("明天", "Tomorrow")
      : day === addDays(today, -1)
        ? tr("昨天", "Yesterday")
        : dateLabel(at, lang);
}
export function timeLabel(at: number) {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
}
export function slotKey(item: AgendaItem) {
  return item.id ?? item.planId + "/" + item.at;
}
