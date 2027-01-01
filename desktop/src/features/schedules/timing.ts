import i18n from "@/shared/i18n";

export const days = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;
type Day = (typeof days)[number];
type Frequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
type Anchor = { zone: string; start: string };
export type Rule = Anchor & (
  | { kind: "once" }
  | { kind: "interval"; everyMs: number; until?: string }
  | {
      kind: "calendar"; frequency: Frequency; every?: number; weekdays?: Day[];
      count?: number; exclude?: string[]; until?: string;
    }
);
export type Timing = { rule: Rule; deadline?: string };

const units = { seconds: 1000, minutes: 60_000, hours: 3600_000, days: 86400_000 };
export type TimingDraft = {
  frequency: "once" | "interval" | Frequency;
  zone: string;
  start: string;
  startOffset?: string;
  end: string;
  endOffset?: string;
  interval: string;
  unit: keyof typeof units;
  every: string;
  weekdays: Day[];
  count: string;
  exclude: string;
};

export const wording = (zh: string, en: string) => i18n.language?.startsWith("en") ? en : zh;
export const dayLabels = () => wording("周一 周二 周三 周四 周五 周六 周日", "Mon Tue Wed Thu Fri Sat Sun").split(" ");
export const frequencyLabels = () => ({
  once: wording("仅一次", "Once"), interval: wording("固定间隔", "Fixed interval"),
  DAILY: wording("每天", "Daily"), WEEKLY: wording("每周", "Weekly"),
  MONTHLY: wording("每月", "Monthly"), YEARLY: wording("每年", "Yearly"),
});
export const unitLabels = () => ({
  minutes: wording("分钟", "minutes"), hours: wording("小时", "hours"),
  days: wording("天", "days"), seconds: wording("秒", "seconds"),
});

// Electron 45 and Node 26 provide Temporal. Our ES2022 TypeScript lib does
// not yet declare the native methods used to resolve a single wall time.
type Zoned = { toString(options: { smallestUnit: "second"; timeZoneName: "never" }): string };
declare const Temporal: {
  Instant: { fromEpochMilliseconds(ms: number): { toZonedDateTimeISO(zone: string): Zoned } };
  ZonedDateTime: { from(text: string, options: { disambiguation: "earlier" | "later" }): Zoned };
  PlainDate: { from(text: string): { dayOfWeek: number } };
};
const format = (zoned: Zoned) => zoned.toString({ smallestUnit: "second", timeZoneName: "never" });
const inZone = (ms: number, zone: string) => format(Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone));
const wall = (s: string) => s.slice(0, s.slice(16, 19) === ":00" ? 16 : 19);

// A gap round-trips to neither candidate. A fold has two distinct offsets.
// Calendar expansion, exclusions, and missed slots belong only to the Host.
export function wallOffsets(value: string, zone: string): string[] {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(value) || !/^[a-z][\w+/-]{0,79}$/i.test(zone)) return [];
  const text = value.length === 16 ? value + ":00" : value;
  const offsets = new Set<string>();
  try {
    for (const disambiguation of ["earlier", "later"] as const) {
      const stamp = format(Temporal.ZonedDateTime.from(text + "[" + zone + "]", { disambiguation }));
      if (stamp.startsWith(text) && stamp.length === 25) offsets.add(stamp.slice(19));
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  return [...offsets];
}

function resolve(value: string, zone: string, offset?: string) {
  const options = wallOffsets(value, zone);
  if (!options.length) throw Error(wording("该时区不存在这个时刻，请检查日期、时间和时区。", "Check the date, time and zone. This local time does not exist."));
  const chosen = options.length === 1 ? options[0] : offset;
  if (!chosen || !options.includes(chosen))
    throw Error(wording("当地时钟回拨，请选择第一次或第二次出现的时刻。", "Clocks turn back here. Choose the first or second occurrence."));
  return (value.length === 16 ? value + ":00" : value) + chosen;
}

export function makeTiming(input?: Timing): TimingDraft {
  const rule = input?.rule;
  const zone = rule?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const start = inZone(rule ? Date.parse(rule.start) : Math.ceil(Date.now() / 60_000) * 60_000 + 600_000, zone);
  const last = rule?.kind === "once" ? input?.deadline : rule?.until;
  const end = last ? inZone(Date.parse(last), zone) : "";
  const calendar = rule?.kind === "calendar" ? rule : undefined;
  const ms = rule?.kind === "interval" ? rule.everyMs : units.hours;
  const unit = ms % units.days === 0 ? "days" : ms % units.hours === 0 ? "hours" : ms % units.minutes === 0 ? "minutes" : "seconds";
  return {
    frequency: calendar?.frequency ?? (rule?.kind === "interval" ? "interval" : "once"),
    zone, start: wall(start), startOffset: rule ? start.slice(19) : undefined,
    end: wall(end), endOffset: end.slice(19) || undefined,
    interval: String(ms / units[unit]), unit, every: String(calendar?.every ?? 1),
    weekdays: calendar?.frequency === "WEEKLY"
      ? [...(calendar.weekdays ?? [days[Temporal.PlainDate.from(start.slice(0, 10)).dayOfWeek - 1]])] : [],
    count: calendar?.count?.toString() ?? "", exclude: calendar?.exclude?.join(", ") ?? "",
  };
}

function validDate(value: string) {
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function toTiming(draft: TimingDraft): Timing {
  const { zone, frequency } = draft;
  if (!draft.start) throw Error(wording("请填写开始时间。", "Enter a start time."));
  const start = resolve(draft.start, zone, draft.startOffset);
  const end = draft.end ? resolve(draft.end, zone, draft.endOffset) : undefined;
  if (end && Date.parse(end) < Date.parse(start))
    throw Error(wording("截止时间不能早于开始时间。", "The cutoff cannot precede the start."));
  if (frequency === "once")
    return { rule: { kind: "once", zone, start }, ...(end && { deadline: end }) };

  const anchor = { zone, start, ...(end && { until: end }) };
  if (frequency === "interval") {
    const duration = Number(draft.interval) * units[draft.unit];
    const everyMs = Math.round(duration);
    if (!Number.isFinite(duration) || Math.abs(duration - everyMs) > 0.00001 || everyMs < units.minutes || everyMs > 366 * units.days)
      throw Error(wording("固定间隔应为 1 分钟到 366 天，精确到毫秒。", "Enter an interval from 1 minute to 366 days, to millisecond precision."));
    return { rule: { ...anchor, kind: "interval", everyMs } };
  }
  const every = Number(draft.every);
  if (!Number.isInteger(every) || every < 1 || every > 365)
    throw Error(wording("重复间隔应为 1 至 365 的整数。", "Enter a whole number from 1 to 365."));
  const count = Number(draft.count);
  if (draft.count && (!Number.isInteger(count) || count < 1 || count > 10000))
    throw Error(wording("次数应为 1 至 10000 的整数。", "Enter a whole count from 1 to 10,000."));
  const exclude = draft.exclude.split(/[,\s，]+/).filter(Boolean);
  if (exclude.length > 366 || !exclude.every(validDate))
    throw Error(wording("最多排除 366 个日期，按 YYYY-MM-DD 填写，用逗号隔开。", "Enter up to 366 comma-separated dates in YYYY-MM-DD format."));
  if (frequency === "WEEKLY" && !draft.weekdays.length)
    throw Error(wording("请至少选择一天。", "Select at least one weekday."));
  return { rule: {
    ...anchor, kind: "calendar", frequency, every, exclude,
    ...(count && { count }), ...(frequency === "WEEKLY" && { weekdays: [...draft.weekdays] }),
  } };
}

function calendarSummary(draft: TimingDraft, frequency: Frequency) {
  const { start, every } = draft;
  let label = frequencyLabels()[frequency];
  if (every !== "1") {
    const unit = {
      DAILY: wording("天", "days"), WEEKLY: wording("周", "weeks"),
      MONTHLY: wording("个月", "months"), YEARLY: wording("年", "years"),
    };
    label = wording("每 ", "Every ") + every + " " + unit[frequency];
  }
  if (frequency === "WEEKLY") {
    const selected = days.filter(day => draft.weekdays.includes(day));
    const labels = dayLabels();
    const list = selected.join() === days.slice(0, 5).join()
      ? wording("周一至周五", "Mon–Fri")
      : selected.map(day => labels[days.indexOf(day)]).join(wording("、", ", "));
    label = every === "1" ? wording("每", "Every ") + list : label + " · " + list;
  }
  if (frequency === "MONTHLY") label += wording(" " + Number(start.slice(8, 10)) + " 日", " on day " + Number(start.slice(8, 10)));
  if (frequency === "YEARLY") label += " " + start.slice(5, 10);
  return label + " " + start.slice(11);
}

export function summarizeTiming(input: Timing, compact = false): string {
  const draft = makeTiming(input);
  const { frequency, zone, start, end } = draft;
  const fold = (time: string, offset?: string) => wallOffsets(time, zone).length > 1 ? " UTC" + offset : "";
  const parts: string[] = [];
  if (frequency === "once" || frequency === "interval") {
    parts.push(frequency === "once" ? frequencyLabels().once
      : wording("每隔 ", "Every ") + draft.interval + " " + unitLabels()[draft.unit]);
    parts.push(start.replace("T", " ") + fold(start, draft.startOffset));
  } else {
    parts.push(calendarSummary(draft, frequency) + fold(start, draft.startOffset));
    parts.push(wording("始于 ", "From ") + start.slice(0, 10));
  }
  if (compact) return parts[0];
  parts.push(zone);
  if (draft.count) parts.push(draft.count + wording(" 次", " runs"));
  if (end) {
    const label = frequency === "once" ? wording("补跑截止 ", "Catch-up deadline ") : wording("结束时间 ", "Until ");
    parts.push(label + end.replace("T", " ") + fold(end, draft.endOffset));
  }
  const skipped = input.rule.kind === "calendar" ? input.rule.exclude ?? [] : [];
  if (skipped.length) {
    const count = skipped.length > 3 ? wording(" 等共 " + skipped.length + " 天", " (" + skipped.length + " days total)") : "";
    parts.push(wording("排除 ", "Except ") + skipped.slice(0, 3).join(wording("、", ", ")) + count);
  }
  return parts.join(" · ");
}
