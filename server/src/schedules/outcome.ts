import { getSqlite } from "@/db";
import type { Plan } from "@/db/repositories/schedule.repository";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { activeTrajectorySource, readDurableChatRun } from "@/agent/durable-runtime/chat-transport";
import { notFound } from "@/utils/route-errors";

import { scheduleRunStatus } from "./delivery";

type Row = {
  id: string;
  planId: string;
  version: number;
  title: string | null;
  reminder: string | null;
  scheduledAt: number | null;
  fromAt: number;
  recordedAt: number;
  decision: string;
  threadId: string | null;
  runId: string | null;
  status: string;
  event: string | null;
  receipt: string | null;
};

const select = (overview = false) => `SELECT o.id, o.plan_id AS planId,o.version,o.title,
    ${overview ? "NULL" : "o.reminder"} AS reminder,
    o.scheduled_at AS scheduledAt,o.from_at AS fromAt,o.recorded_at AS recordedAt,
    o.decision,o.thread_id AS threadId,o.run_id AS runId,
    CASE WHEN o.run_id IS NULL THEN o.decision ELSE COALESCE(${scheduleRunStatus},'blocked') END AS status,
    d.event, d.status AS receipt
    FROM ${overview ? "picked CROSS JOIN schedule_occurrences o ON o.rowid=picked.id" : "schedule_occurrences o"}
    LEFT JOIN agent_runs r ON r.id=o.run_id
      AND r.user_id=o.owner AND r.thread_id=o.thread_id
    LEFT JOIN schedule_deliveries d ON d.rowid=(
      SELECT rowid FROM schedule_deliveries WHERE occurrence_id=o.id ORDER BY rowid DESC LIMIT 1)
    WHERE o.owner=?`;

function result({ event, receipt, title, reminder, ...item }: Row) {
  return {
    ...item,
    ...(title && { title }),
    ...(reminder && { reminder }),
    ...(event && receipt && { delivery: { event, status: receipt } }),
  };
}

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
  for (const item of await project(owner, rows)) {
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
  return project(owner, rows);
}

// Only an unsettled Run needs its live projection. Never open a driver.
function project(owner: number, rows: Row[]) {
  return Promise.all(rows.map(row => row.status === "running" ? resolveExecution(owner, row) : result(row)));
}

// Read the bound Run, never the newest turn of its thread. Observing an
// interrupted driver must not acquire the native lock or resubmit the chat.
export async function readScheduleExecution(owner: number, planId: string, occurrenceId: string) {
  const row = getSqlite()
    .prepare(select() + " AND o.plan_id=? AND o.id=?")
    .get(owner, planId, occurrenceId) as Row | undefined;
  if (!row) throw notFound("Schedule occurrence not found");
  return resolveExecution(owner, row);
}

async function resolveExecution(owner: number, row: Row) {
  const item = result(row);
  if (!item.runId) return { ...item, status: item.decision };
  const run = agentRunRepository.get(item.runId);
  const source = run?.runtimeInput?.scheduleSource;
  if (
    !run ||
    run.threadId !== item.threadId ||
    run.userId !== owner ||
    source?.planId !== item.planId ||
    source.version !== item.version
  )
    return { ...item, status: "blocked", reason: "原定时任务的运行记录不可用。" };
  if (run.status === "running" && activeTrajectorySource(run) === undefined)
    return { ...item, status: "needs_recovery", reason: "原运行已中断，请从原线程核对并恢复。" };
  if (item.status === "source_unread")
    return { ...item, reason: "本次运行未能读取监测文件，保留变化等待下次检查。" };
  const current = await readDurableChatRun(run, owner);
  if (current.terminalReason === "durable_not_admitted")
    return { ...item, status: current.status, reason: "原生运行未受理该请求，已停止自动重试。" };
  return { ...item, status: current.status };
}
