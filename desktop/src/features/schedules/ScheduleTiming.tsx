import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Button } from "@/shared/ui/Button";
import GroupedSearchSelect from "@/shared/ui/GroupedSearchSelect";
import {
  days, dayLabels, frequencyLabels, unitLabels, wallOffsets, wording as tr, type TimingDraft,
} from "./timing";

type Props = { value: TimingDraft; onChange: (value: TimingDraft) => void };
const columns = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,210px),1fr))] gap-3";
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

function WallTime({ label, time, offset, zone, onChange }: {
  label: string; time: string; offset?: string; zone: string;
  onChange: (time: string, offset?: string) => void;
}) {
  const offsets = useMemo(() => wallOffsets(time, zone), [time, zone]);
  return (
    <div className="min-w-0 space-y-1">
      <TextInput
        compact label={label} type="datetime-local" value={time}
        step={time.length > 16 ? 1 : 60} onChange={next => onChange(next)}
        error={time && !offsets.length ? tr("该时刻不存在，请重新选择。", "Choose a valid local time.") : undefined}
      />
      {offsets.length > 1 && (
        <Select
          compact label={tr("时钟回拨，请选择", "Time occurs twice")}
          ariaLabel={label + tr("的时差", " offset")} value={offset ?? ""}
          onChange={next => onChange(time, next)}
          options={[
            { value: "", label: tr("选择对应的时刻", "Choose an occurrence") },
            ...offsets.map((value, index) => ({
              value, label: (index ? tr("第二次", "Second") : tr("第一次", "First")) + " · UTC" + value,
            })),
          ]}
        />
      )}
    </div>
  );
}

export function ScheduleTiming({ value, onChange }: Props) {
  useTranslation();
  const change = (patch: Partial<TimingDraft>) => onChange({ ...value, ...patch });
  const { frequency, zone, weekdays } = value;
  const zones = useMemo(() => {
    const supported = new Set([zone, "UTC", ...Intl.supportedValuesOf("timeZone")]);
    return [{ id: "zones", options: [...supported].map(value => ({ value, label: value })) }];
  }, [zone]);
  const [advanced, setAdvanced] = useState(value.every !== "1" || !!value.count || !!value.exclude);
  const calendar = frequency !== "once" && frequency !== "interval";
  const weekdayLabels = dayLabels();

  return (
    <div className="space-y-3">
      <div className={columns}>
        <Select
          compact label={tr("重复频率", "Repeats")} options={options(frequencyLabels())} value={frequency}
          onChange={next => change({ frequency: next as TimingDraft["frequency"] })}
        />
        <div className="min-w-0 space-y-1">
          <div className="flex h-5 items-center text-xs font-medium text-text-secondary">{tr("时区", "Time zone")}</div>
          <GroupedSearchSelect
            ariaLabel={tr("时区", "Time zone")} value={zone} selectedLabel={zone} groups={zones}
            searchPlaceholder={tr("搜索时区，如 Asia/Shanghai", "Search time zones")}
            emptyText={tr("没有匹配的时区", "No matching time zone")}
            onChange={next => change({ zone: next, startOffset: undefined, endOffset: undefined })}
          />
        </div>
      </div>

      {frequency === "WEEKLY" && (
        <div role="group" aria-label={tr("选择星期", "Days of the week")} className="flex flex-wrap gap-1.5">
          {days.map((day, index) => {
            const checked = weekdays.includes(day);
            return (
              <Button
                key={day} size="xs" aria-pressed={checked} variant={checked ? "primary" : "secondary"}
                onClick={() => change({ weekdays: checked ? weekdays.filter(d => d !== day) : [...weekdays, day] })}
              >
                {weekdayLabels[index]}
              </Button>
            );
          })}
          <Button size="xs" variant="ghost" onClick={() => change({ weekdays: days.slice(0, 5) })}>
            {tr("周一至周五", "Mon–Fri")}
          </Button>
        </div>
      )}

      {frequency === "interval" && (
        <div className={columns}>
          <TextInput compact type="number" step="any" label={tr("间隔", "Every")} value={value.interval}
            onChange={interval => change({ interval })} />
          <Select compact label={tr("单位", "Unit")} value={value.unit} options={options(unitLabels())}
            onChange={unit => change({ unit: unit as TimingDraft["unit"] })} />
        </div>
      )}

      <div className={columns}>
        <WallTime label={tr("开始时间", "Start")} time={value.start} zone={zone} offset={value.startOffset}
          onChange={(start, startOffset) => change({ start, startOffset })} />
        <WallTime label={frequency === "once" ? tr("补跑截止（可选）", "Catch-up deadline (optional)") : tr("结束时间（可选）", "Until (optional)")}
          time={value.end} zone={zone} offset={value.endOffset}
          onChange={(end, endOffset) => change({ end, endOffset })} />
      </div>

      {calendar && (
        <details className="space-y-2" open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)}>
          <summary className="cursor-pointer text-xs text-text-secondary">{tr("重复间隔、次数和排除日期", "Repeat interval, count and exceptions")}</summary>
          <div className={columns}>
            <TextInput compact type="number" label={{
              DAILY: tr("每几天", "Every (days)"), WEEKLY: tr("每几周", "Every (weeks)"),
              MONTHLY: tr("每几个月", "Every (months)"), YEARLY: tr("每几年", "Every (years)"),
            }[frequency]} min={1} max={365}
              value={value.every} onChange={every => change({ every })} />
            <TextInput compact type="number" label={tr("次数上限（可选）", "Run limit (optional)")} min={1} max={10000}
              value={value.count} onChange={count => change({ count })} />
          </div>
          <TextInput compact label={tr("排除日期（逗号分隔）", "Excluded dates (comma-separated)")}
            placeholder="2027-01-01, 2027-02-01" value={value.exclude} onChange={exclude => change({ exclude })} />
        </details>
      )}
    </div>
  );
}
