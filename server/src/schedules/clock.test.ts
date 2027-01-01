import { describe, expect, it } from "vitest";
import { decideDue, ruleSchema, scheduleClock, type Purpose } from "./clock";

const t = Date.parse;
const h = 3600_000;
const start = "2026-12-25T18:00:00+08:00";
const at = t(start);
const zone = "Asia/Shanghai";
const base = { kind:"calendar", zone, start, frequency:"WEEKLY", weekdays:["FR"] };
const rule = ruleSchema.parse(base);
const once = ruleSchema.parse({kind:"once", zone, start});

describe("calendar and missed slots", () => {
  it("preserves the original cutoff on a Saturday restart, with the same result on wake", () => {
    const decide = () => decideDue({purpose:"report",rule}, at, at+19*h);
    expect(decide()).toEqual({from:at,at,next:at+168*h,late:19*h,action:"run"});
    expect(decide()).toEqual(decide());
    expect(scheduleClock(rule).preview(at)).toEqual([1,2,3].map(n=>at+n*168*h));
    expect(decideDue({purpose:"report",rule}, at+168*h, at)).toBeNull();
  });
  it.each([["morning",3],["report",24],["reminder",24]] as const)("inclusive %s window", (purpose,hours) => {
    const plan={rule,purpose};
    for(const ms of [0,hours*h-1,hours*h]) expect(decideDue(plan,at,at+ms)?.action).toBe("run");
    expect(decideDue(plan,at,at+hours*h+1)?.action).toBe("expired");
  });
  it("handles one-shot latency, explicit expiry and manual confirmation",()=>{
    const action=(purpose:Purpose,late:number,deadline?:string)=>decideDue({purpose,rule:once,deadline},at,at+late)?.action;
    expect(action("report",200)).toBe("run");
    expect(action("report",60_001)).toBe("confirm");
    expect(action("report",h,new Date(at+h).toISOString())).toBe("run");
    expect(action("reminder",h+1,new Date(at+h).toISOString())).toBe("expired");
    expect(action("monitor",h+1,new Date(at+h).toISOString())).toBe("expired");
    expect(scheduleClock(once).preview(at)).toEqual([]);
  });
  it("collapses four slots; pause resumes with the first strictly future slot",()=>{
    const r=ruleSchema.parse({...base,frequency:"DAILY",weekdays:undefined});
    const now=at+91*h;
    expect(decideDue({purpose:"monitor",rule:r},at,now)).toMatchObject({action:"check",from:at,at:at+72*h,next:at+96*h});
    expect(scheduleClock(r).next(now)).toBe(at+96*h);
    expect(decideDue({purpose:"report",rule:r},null,now)).toBeNull();
  });
  it("honors exclusions, fortnightly selection, count, weekdays and inclusive end",()=>{
    const next=(opts:object)=>scheduleClock(ruleSchema.parse({...base,...opts})).preview(at);
    expect(next({every:2,exclude:["2027-01-08"]})[0]).toBe(at+4*168*h);
    expect(next({count:2})).toEqual([at+168*h]);
    expect(next({weekdays:["MO","FR"]})[0]).toBe(at+72*h);
    expect(next({until:"2027-01-01T18:00:00+08:00"})).toEqual([at+168*h]);
  });
  it.each([
    ["MONTHLY","2025-01-31T09:00:00+08:00","2025-03-31T09:00:00+08:00"],
    ["YEARLY","2024-02-29T09:00:00+08:00","2028-02-29T09:00:00+08:00"],
  ])("skips nonexistent dates in %s", (frequency,start,expected)=>{
    const c=scheduleClock(ruleSchema.parse({kind:"calendar",zone,start,frequency}));
    expect(c.next(t(start))).toBe(t(expected));
  });
  it("keeps local Friday 18:00 across DST, unlike 168 elapsed hours",()=>{
    const b={start:"2026-03-06T18:00:00-05:00",zone:"America/New_York"};
    const after=t(b.start);
    expect(scheduleClock(ruleSchema.parse({...base,...b})).next(after)).toBe(after+167*h);
    expect(scheduleClock(ruleSchema.parse({...b,kind:"interval",everyMs:168*h})).next(after+1000)).toBe(after+168*h);
  });
  it("skips gaps and picks one fall-back occurrence; requires explicit one-shot offset",()=>{
    const zone="America/New_York";
    const daily=(start:string)=>scheduleClock(ruleSchema.parse({kind:"calendar",frequency:"DAILY",zone,start}));
    const spring="2026-03-07T02:30:00-05:00";
    expect(daily(spring).next(t(spring))).toBe(t("2026-03-09T02:30:00-04:00"));
    const fall="2026-10-31T01:30:00-04:00";
    const clock=daily(fall);
    const repeated="2026-11-01T01:30:00";
    expect(clock.preview(t(fall)).slice(0,2)).toEqual([t(repeated+"-04:00"),t("2026-11-02T01:30:00-05:00")]);
    expect(clock.latest(t(repeated+"-05:00"))).toBe(t(repeated+"-04:00"));
    expect(()=>ruleSchema.parse({kind:"once",zone,start:repeated})).toThrow();
    for(const s of ["-04:00","-05:00"]) expect(scheduleClock({...once, zone,start:repeated+s}).first).toBe(t(repeated+s));
    const second = repeated + "-05:00";
    const folded = scheduleClock(ruleSchema.parse({kind:"calendar",zone,start:second,frequency:"DAILY",count:1}));
    expect(folded.preview(t(second)-2*h)).toEqual([t(second)]);
    expect(folded.next(t(second)-1)).toBe(t(second));
    expect(folded.latest(t(second))).toBe(t(second));
    expect(()=>ruleSchema.parse({...base,until:repeated+"+24:00"})).toThrow();
    expect(()=>scheduleClock({...once,zone,start:"2026-03-08T02:30:00-05:00"})).toThrow();
  });
});
