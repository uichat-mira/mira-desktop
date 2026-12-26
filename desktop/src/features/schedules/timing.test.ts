import { expect, it, vi } from "vitest";
import { days, makeTiming, summarizeTiming, toTiming, type Timing } from "./timing";

const zone = "Asia/Shanghai";
const start = "2027-01-01T18:00:00+08:00";
const rule = { kind: "once" as const, zone, start };

it("defaults to a future one-shot in the system zone and sends whole seconds", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(start) + 123);
  try {
    const timing = toTiming(makeTiming());
    expect(timing.rule.kind).toBe("once");
    expect(timing.rule.zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(Date.parse(timing.rule.start)).toBeGreaterThan(Date.now());
    expect(Date.parse(timing.rule.start) % 60_000).toBe(0);
  } finally {
    clock.mockRestore();
  }
});

it("keeps the local wall time on an explicit zone change, including a fractional offset", () => {
  const draft = makeTiming({ rule, deadline: "2027-01-01T11:00:03Z" });
  expect(draft.end).toBe("2027-01-01T19:00:03");
  expect(toTiming({ ...draft, zone: "Asia/Kathmandu" })).toEqual({
    rule: { ...rule, zone: "Asia/Kathmandu", start: "2027-01-01T18:00:00+05:45" },
    deadline: "2027-01-01T19:00:03+05:45",
  });
  expect(() => toTiming({ ...draft, end: "2027-01-01T17:59" })).toThrow(/截止/);
  expect(() => toTiming({ ...draft, zone: "+05:30" })).toThrow(/时区/);
});

it("rejects gaps, requires a choice in folds and checks the actual instants at both ends", () => {
  const draft = { ...makeTiming(), zone: "America/New_York", start: "2027-11-07T01:30" };
  expect(() => toTiming({ ...draft, start: "2027-03-14T02:15" })).toThrow(/不存在/);
  expect(() => toTiming(draft)).toThrow(/回拨/);
  const early = { ...draft, startOffset: "-04:00", end: "2027-11-07T01:10" };
  expect(() => toTiming(early)).toThrow(/回拨/);
  const timing = toTiming({ ...early, endOffset: "-05:00" });
  expect(Date.parse(timing.deadline!) - Date.parse(timing.rule.start)).toBe(40 * 60_000);
  expect(toTiming(makeTiming(timing))).toEqual(timing);
  expect(() => toTiming({ ...early, startOffset: "-05:00", endOffset: "-04:00" })).toThrow(/截止/);
  expect(summarizeTiming(timing)).toContain("UTC-04:00");
  expect(summarizeTiming(timing)).toContain("补跑截止 2027-11-07 01:10 UTC-05:00");
});

it("preserves fixed intervals and explicit count, cutoff and exclusions on edit", () => {
  const until = "2027-03-05T18:00:00+08:00";
  const inputs: Timing[] = [
    { rule: { ...rule, kind: "calendar", frequency: "WEEKLY", every: 2, weekdays: ["FR"], count: 10, exclude: ["2027-02-12"], until } },
    ...[60_001, 90_000, 3_600_000, 168 * 3_600_000].map(everyMs => ({
      rule: { ...rule, kind: "interval" as const, everyMs, until },
    })),
  ];
  for (const input of inputs) expect(toTiming(makeTiming(input))).toEqual(input);
  expect(summarizeTiming(inputs[0])).toContain("周五");
  const draft = makeTiming(inputs[0]);
  expect(() => toTiming({ ...draft, weekdays: [] })).toThrow(/选择/);
  expect(() => toTiming({ ...draft, exclude: "2027-02-29" })).toThrow(/排除/);
  expect(() => toTiming({ ...draft, count: "10001" })).toThrow(/次数/);
  expect(() => toTiming({ ...draft, every: "1.5" })).toThrow(/间隔/);
  expect(() => toTiming({ ...draft, frequency: "interval", unit: "seconds", interval: "59" })).toThrow(/间隔/);
  const weekdays = toTiming({ ...draft, weekdays: days.slice(0, 5) });
  expect(summarizeTiming(weekdays)).toContain("周一至周五");
  const monthly = toTiming({ ...draft, frequency: "MONTHLY" });
  expect(monthly.rule).not.toHaveProperty("weekdays");
  expect(monthly).not.toHaveProperty("deadline");
});

it("summarizes the weekly cadence, end and exclusions without dropping hidden dates", () => {
  const timing: Timing = {
    rule: {
      ...rule, kind: "calendar", frequency: "WEEKLY", weekdays: ["FR"],
      until: "2027-06-04T18:00:00+08:00",
      exclude: ["2027-01-08", "2027-01-15", "2027-01-22", "2027-01-29"],
    },
  };
  const summary = summarizeTiming(timing);
  expect(summary).toContain("每周五 18:00");
  expect(summary).toContain("结束时间 2027-06-04 18:00");
  expect(summary).toContain("排除 2027-01-08、2027-01-15、2027-01-22 等共 4 天");
  expect(toTiming(makeTiming(timing)).rule).toMatchObject(timing.rule);
});
