import { RRuleTemporal } from "rrule-temporal";
import { z } from "zod";

const zone = z.string().max(80).regex(/^[\w+/-]+$/).refine(value => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return !/^[+-]/.test(value);
  } catch { return false; }
}, "Expected an IANA time zone");
export const dateTime = z.string().datetime({ offset: true, precision: 0 })
  .refine(value => Number.isFinite(Date.parse(value)), "Invalid instant");
const start = { zone, start: dateTime };
const day = z.enum(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);
export const ruleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("once"), ...start }).strict(),
  z.object({ kind: z.literal("interval"), ...start,
    everyMs: z.number().int().min(60_000).max(366 * 86400_000),
    until: dateTime.optional() }).strict(),
  z.object({ kind: z.literal("calendar"), ...start,
    frequency: z.enum(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]),
    every: z.number().int().min(1).max(365).default(1),
    weekdays: z.array(day).min(1).max(7).optional(),
    exclude: z.array(z.string().date()).max(366).default([]),
    count: z.number().int().min(1).max(10000).optional(),
    until: dateTime.optional() }).strict(),
]);
export type Rule = z.infer<typeof ruleSchema>;
export const purposeSchema = z.enum(["reminder", "morning", "report", "monitor"]);
export type Purpose = z.infer<typeof purposeSchema>;
export type Timing = { rule: Rule; purpose: Purpose; deadline?: string };

// An explicit offset selects a real instant even inside a repeated wall hour.
// Verify that the chosen offset is actually in use in this zone at that instant.
function anchor(rule: Rule) {
  const ms = Date.parse(rule.start);
  const local = new Intl.DateTimeFormat("sv-SE", {
    timeZone: rule.zone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).format(ms).replace(" ", "T");
  if (local !== rule.start.slice(0, 19)) throw new RangeError("Time or offset does not exist in this zone");
  return ms;
}

function calendar(rule: Extract<Rule, {kind: "calendar"}>) {
  const compact = rule.start.slice(0, 19).replace(/[-:]/g, "");
  const lines = ["DTSTART;TZID=" + rule.zone + ":" + compact];
  const parts = ["FREQ=" + rule.frequency, "INTERVAL=" + rule.every];
  if (rule.weekdays) {
    if (rule.frequency !== "WEEKLY") throw new RangeError("Weekdays require WEEKLY");
    parts.push("BYDAY=" + [...new Set(rule.weekdays)].join(","));
  }
  if (rule.count) parts.push("COUNT=" + rule.count);
  lines.push("RRULE:" + parts.join(";"));
  if (rule.exclude.length) {
    const dates = rule.exclude.map(d => d.replace(/-/g, "") + compact.slice(8));
    lines.push("EXDATE;TZID=" + rule.zone + ":" + dates.join(","));
  }
  return new RRuleTemporal({ rruleString: lines.join("\n"), strict: true });
}

// UTC milliseconds cross both storage and API boundaries. Seek directly, never replay a backlog.
export function scheduleClock(rule: Rule) {
  const first = anchor(rule);
  const end = rule.kind !== "once" && rule.until ? Date.parse(rule.until) : Infinity;
  if (end < first) throw new RangeError("End precedes start");
  const recurrence = rule.kind === "calendar" ? calendar(rule) : null;
  function next(after: number): number | null {
    if (after >= end) return null;
    // DTSTART in iCalendar has no UTC offset. At a fold the library chooses the earlier
    // instant. For the initial slot only, honor an explicitly selected later offset.
    const seek = after < first ? first - 86400_000 : after;
    const at = recurrence ? recurrence.next(new Date(seek), false)?.epochMilliseconds
      : after < first ? first
      : rule.kind === "interval" ? first + (Math.floor((after - first) / rule.everyMs) + 1) * rule.everyMs
      : undefined;
    return at !== undefined && at <= end ? Math.max(at, first) : null;
  }
  function latest(now: number): number | null {
    const before = Math.min(now, end);
    if (before < first) return null;
    if (recurrence) {
      const at = recurrence.previous(new Date(before), true)?.epochMilliseconds;
      return at === undefined ? null : Math.max(first, at);
    }
    return rule.kind === "interval" ? first + Math.floor((before - first) / rule.everyMs) * rule.everyMs : first;
  }
  function preview(after: number, available?: (at: number) => boolean) {
    const times: number[] = [];
    for (let at = next(after); at !== null && times.length < 3; at = next(at)) {
      if (!available || available(at)) times.push(at);
    }
    return times;
  }
  return { first, next, latest, preview };
}

const HOUR = 3600_000;
// A normally delivered one-shot can be slightly late due to event-loop latency.
export const ONCE_GRACE_MS = 60_000;
export function decideDue(plan: Timing, cursor: number | null, now: number) {
  if (cursor === null || cursor > now) return null;
  const clock = scheduleClock(plan.rule);
  const at = clock.latest(now);
  if (at === null || at < cursor) return null;
  const once = plan.rule.kind === "once";
  const late = now - at;
  const expires = once && plan.deadline ? Date.parse(plan.deadline)
    : at + (plan.purpose === "morning" ? 3 : 24) * HOUR;
  const action = once && plan.deadline && now > expires ? "expired"
    : plan.purpose === "monitor" ? "check"
    : once && !plan.deadline && plan.purpose !== "reminder" && late > ONCE_GRACE_MS ? "confirm"
    : now > expires ? "expired" : "run";
  return { from: cursor, at, next: clock.next(now), action, late } as const;
}
