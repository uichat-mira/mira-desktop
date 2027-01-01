import type { ReactNode } from "react";
import { CalendarDays } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useRoleModelConfigs } from "@/app/providers/RoleModelConfigProvider";
import { type Definition, type Preview, formatDate } from "./api";
import { ScheduleSourceSummary } from "./ScheduleSource";
import { useScheduleLabels } from "./labels";
import { summarizeTiming } from "./timing";

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 py-2">
      <dt className="w-24 shrink-0 text-text-tertiary">{label}</dt>
      <dd className="min-w-0 flex-1 basis-48 break-words">{children}</dd>
    </div>
  );
}

function Model({ definition: d }: { definition: Definition }) {
  const { mainModel, loaded } = useRoleModelConfigs();
  const l = useScheduleLabels();
  if (d.purpose === "reminder") return <>{l.noModel}</>;
  const name = mainModel?.name || mainModel?.binding.modelId;
  return (
    <>
      {d.purpose === "monitor" && l.onChange + " · "}
      {d.model || (name ? l.main + " (" + name + ")" : loaded ? l.noMain : l.main)}
    </>
  );
}

export function ScheduleReview({ value, paused }: { value: Preview; paused: boolean }) {
  const { i18n } = useTranslation();
  const l = useScheduleLabels();
  const { definition: d, upcoming } = value;
  const { purpose, rule, workspace } = d;
  const date = (at: number) => formatDate(at, i18n.language, rule.zone);
  const missed = d.deadline
    ? l.deadline + " · " + date(Date.parse(d.deadline))
    : purpose === "monitor"
      ? l.missedMonitor
      : rule.kind === "once" && purpose !== "reminder"
        ? l.missedOnce
        : purpose === "morning"
          ? l.missedMorning
          : l.missedDay;
  return (
    <div className="space-y-3 leading-relaxed">
      <div>
        <h3 className="break-words text-heading-2 font-semibold">{d.title}</h3>
        <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap break-words text-text-secondary">
          {d.instructions}
        </p>
      </div>
      <div className="rounded-ui-control bg-surface-secondary px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
          <CalendarDays className="h-4 w-4 text-primary" aria-hidden />
          {summarizeTiming(d)}
        </div>
        <p className="mt-2 text-xs text-text-secondary">{l.upcoming}</p>
        <ol className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm tabular-nums">
          {upcoming.map((at) => (
            <li key={at}>
              <time dateTime={new Date(at).toISOString()}>{date(at)}</time>
            </li>
          ))}
        </ol>
        {paused && <p className="mt-2 text-xs text-warning-text">{l.keepPaused}</p>}
      </div>
      <dl className="divide-y divide-border">
        <Item label={l.subject}>
          {l[purpose]}
          {purpose !== "reminder" && " · " + l.draft}
        </Item>
        <Item label={l.scope}>
          {workspace ? (
            <>
              <ScheduleSourceSummary value={workspace} />
              <p className="text-xs text-text-secondary">{l.readOnly}</p>
            </>
          ) : (
            l.noSource
          )}
        </Item>
        <Item label={l.model}>
          <Model definition={d} />
        </Item>
        <Item label={l.missed}>{missed}</Item>
        <Item label={l.delivery}>{d.notification === "local" ? l.local : l.silent}</Item>
        <Item label={l.where}>{l.condition}</Item>
      </dl>
    </div>
  );
}
