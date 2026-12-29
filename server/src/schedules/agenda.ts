import type { ScheduleRepository } from "@/db/repositories/schedule.repository";
import { scheduleClock } from "./clock";
import { type Row, select } from "./history";
import { projectResults } from "./outcome";

const maxItems = 600;
const maxSlotsPerPlan = 168;
type Slot = { planId: string; at: number };

// A skipped slot still belongs to its original date. Only manual runs have
// no scheduled instant. Reuse the public projection without reading bodies.
export async function scheduleAgenda(repo: ScheduleRepository, owner: number, from: number, to: number) {
  const rows = repo.db
    .prepare(
      `WITH picked(id) AS (
    SELECT rowid FROM schedule_occurrences WHERE owner=? AND scheduled_at>=? AND scheduled_at<?
    UNION ALL
    SELECT rowid FROM schedule_occurrences WHERE owner=? AND scheduled_at IS NULL
      AND recorded_at>=? AND recorded_at<?
  ) ${select(true)}
    ORDER BY COALESCE(o.scheduled_at,o.recorded_at), o.rowid LIMIT ?`,
    )
    .all(owner, from, to, owner, from, to, owner, maxItems + 1) as Row[];

  const now = Date.now();
  const expected: Slot[] = [];
  let truncated = rows.length > maxItems;
  if (truncated) rows.length = maxItems;
  if (to > now && rows.length < maxItems) {
    const occupied = new Set(rows.map((r) => r.planId + "/" + r.scheduledAt));
    for (const plan of repo.list(owner)) {
      if (plan.state !== "active" || plan.nextAt === null || plan.nextAt >= to) continue;
      const clock = scheduleClock(plan.definition.rule);
      const start = Math.max(from, now + 1, plan.nextAt);
      let count = 0;
      for (let at = clock.next(start - 1); at !== null && at < to; at = clock.next(at)) {
        if (occupied.has(plan.id + "/" + at)) continue;
        if (++count > maxSlotsPerPlan || expected.length + rows.length >= maxItems) {
          truncated = true;
          break;
        }
        expected.push({ planId: plan.id, at });
      }
      if (expected.length + rows.length >= maxItems) {
        truncated = true;
        break;
      }
    }
  } else if (to > now && rows.length === maxItems) {
    truncated = true;
  }

  const records = (await projectResults(owner, rows)).map(
    ({ id, planId, title, scheduledAt, recordedAt, status }) => ({
      planId,
      at: scheduledAt ?? recordedAt,
      id,
      title,
      status,
      manual: scheduledAt === null,
    }),
  );
  return { items: [...records, ...expected].sort((a, b) => a.at - b.at), truncated };
}
