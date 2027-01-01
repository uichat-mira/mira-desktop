import { useTranslation } from "react-i18next";
import { formatDate } from "./api";
import { useScheduleLabels } from "./labels";
import { useHistoryLabels } from "./historyLabels";
import type { RunRecord } from "./useScheduleHistory";

export function ScheduleDetails({ item, zone }: { item: RunRecord; zone: string }) {
  const { i18n } = useTranslation();
  const l = useHistoryLabels();
  const names = useScheduleLabels();
  const date = (at?: number | null) => (at == null ? l.unknown : formatDate(at, i18n.language, zone));
  const { scheduledAt, fromAt, source } = item;
  const lines: [string, string][] = [
    [l.zone, zone],
    [l.scheduled, scheduledAt === null ? l.manual : date(scheduledAt)],
    [item.runId ? l.started : l.observed, item.runId ? date(item.startedAt) : date(item.recordedAt)],
  ];
  if (item.runId) lines.push([l.cutoff, date(item.cutoffAt)]);
  if (scheduledAt != null && fromAt != null && fromAt < scheduledAt)
    lines.push([l.range, date(fromAt) + " – " + date(scheduledAt)]);
  if (item.nextAt !== undefined) lines.push([l.next, item.nextAt === null ? l.none : date(item.nextAt)]);
  if (source)
    lines.push([l.source, [names[source.purpose], source.relativePath].filter(Boolean).join(" · ")]);
  if (item.artifactStatus === "available") lines.push([l.draft, l.ready]);
  if (item.runId)
    lines.push(
      [l.tokens, item.reportedUsageTokens?.toLocaleString(i18n.language) ?? l.unknown],
      [l.cost, item.cost?.toLocaleString(i18n.language) ?? l.unknown],
    );
  return (
    <dl className="my-2 grid grid-cols-[minmax(5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-ui-control bg-surface-secondary p-3 text-xs leading-5">
      {lines.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-text-tertiary">{label}</dt>
          <dd className="break-words tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
