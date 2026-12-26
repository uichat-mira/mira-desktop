import { getSqlite } from "@/db";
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

const select = `SELECT o.id, o.plan_id AS planId,o.version,o.title,o.reminder,
    o.scheduled_at AS scheduledAt,o.from_at AS fromAt,o.recorded_at AS recordedAt,
    o.decision,o.thread_id AS threadId,o.run_id AS runId,
    CASE WHEN o.run_id IS NULL THEN o.decision ELSE COALESCE(${scheduleRunStatus},'blocked') END AS status,
    d.event, d.status AS receipt
    FROM schedule_occurrences o LEFT JOIN agent_runs r ON r.id=o.run_id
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

// Use the same live projection as the detail for unsettled Runs only.
export async function recentScheduleResults(owner: number) {
  const rows = getSqlite()
    .prepare(
      select +
        ` AND o.decision NOT IN ('skipped','baseline','unchanged','overlap')
    ORDER BY o.recorded_at DESC,o.rowid DESC LIMIT 50`,
    )
    .all(owner) as Row[];
  return Promise.all(
    rows.map((row) =>
      row.status === "running" ? readScheduleExecution(owner, row.planId, row.id) : result(row),
    ),
  );
}

// Read the bound Run, never the newest turn of its thread. Observing an
// interrupted driver must not acquire the native lock or resubmit the chat.
export async function readScheduleExecution(owner: number, planId: string, occurrenceId: string) {
  const row = getSqlite()
    .prepare(select + " AND o.plan_id=? AND o.id=?")
    .get(owner, planId, occurrenceId) as Row | undefined;
  if (!row) throw notFound("Schedule occurrence not found");
  const item = result(row);
  if (!item.runId) return { ...item, status: item.decision };
  const run = agentRunRepository.get(item.runId);
  const source = run?.runtimeInput?.scheduleSource;
  if (
    !run ||
    run.threadId !== item.threadId ||
    run.userId !== owner ||
    source?.planId !== planId ||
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
