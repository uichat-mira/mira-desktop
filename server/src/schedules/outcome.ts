import { getSqlite } from "@/db";
import type { Plan } from "@/db/repositories/schedule.repository";
import { resolveExecution, result, select, type Row } from "./history";
export { readScheduleExecution, listScheduleHistory } from "./history";

// Seek one indexed tail per plan, plus any still-active original Run. A
// later overlap must not bury an older approval or interrupted submission.
export async function scheduleOverview(owner: number, plans: Plan[]) {
  if (!plans.length) return [];
  const rows = getSqlite()
    .prepare(
      `WITH picked(id) AS (
        SELECT (SELECT rowid FROM schedule_occurrences
          WHERE owner=p.owner AND plan_id=p.id ORDER BY recorded_at DESC,rowid DESC LIMIT 1)
        FROM schedule_plans p WHERE p.owner=?
        UNION
        SELECT o.rowid FROM agent_runs r INDEXED BY idx_agent_runs_status
        CROSS JOIN schedule_occurrences o ON o.run_id=r.id
        WHERE r.status IN ('running','waiting_approval','waiting_user')
          AND r.user_id=? AND o.owner=r.user_id AND o.thread_id=r.thread_id
      )
      ${select(true)} ORDER BY o.recorded_at DESC,o.rowid DESC`,
    )
    .all(owner, owner, owner) as Row[];
  const summaries = new Map<string, { latest: ReturnType<typeof result>; pending?: ReturnType<typeof result> }>();
  for (const item of await projectResults(owner, rows)) {
    const summary = summaries.get(item.planId);
    if (!summary) summaries.set(item.planId, { latest: item });
    else if (!summary.pending && ["waiting_approval", "waiting_user", "needs_recovery"].includes(item.status))
      summary.pending = item;
  }
  return plans.map(plan => ({ ...plan, ...summaries.get(plan.id) }));
}

// The default inbox stays quiet. Explicit history includes every decision.
export async function recentScheduleResults(owner: number, planId?: string) {
  const filter = planId ? "o.plan_id=?" : "o.decision NOT IN ('skipped','baseline','unchanged','overlap')";
  const rows = getSqlite()
    .prepare(`${select()} AND ${filter} ORDER BY o.recorded_at DESC,o.rowid DESC LIMIT 50`)
    .all(...(planId ? [owner, planId] : [owner])) as Row[];
  return projectResults(owner, rows);
}

// Only an unsettled Run needs its live projection. Never open a driver.
export function projectResults(owner: number, rows: Row[]) {
  return Promise.all(rows.map(row => row.status === "running" ? resolveExecution(owner, row) : result(row)));
}
