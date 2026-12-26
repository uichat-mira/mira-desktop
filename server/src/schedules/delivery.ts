import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export type Notice = { id: string; event: "reminder" | "confirm" | "approval" | "result" | "failure" };
export const scheduleRunStatus = `CASE
  WHEN r.status='completed' AND o.fingerprint IS NOT NULL AND o.source_read IS NULL THEN 'source_unread'
  ELSE r.status END`;

type Signal = { occurrenceId: string } | { runId: string; approvalId?: string };

function eventFor(decision: string, status: string | null, approvalId?: string): Notice["event"] | undefined {
  switch (decision) {
    case "reminder":
    case "confirm":
      return decision;
    case "source_failed":
    case "source_invalid":
    case "failed":
      return "failure";
    case "admitted":
      if (approvalId) return status === "running" ? "approval" : undefined;
      if (status === "completed") return "result";
      if (status && status !== "cancelled") return "failure";
  }
}

// Claim before crossing the process boundary. Losing the acknowledgement
// leaves this one event unknown, never a reason to re-run or re-send.
export function deliver(
  db: Database.Database,
  owner: number,
  signal: Signal,
  send?: (notice: Notice) => void,
) {
  const byRun = "runId" in signal;
  const record = db
    .prepare(
      `SELECT o.id,o.plan_id,o.decision,o.notification,${scheduleRunStatus} AS status
    FROM schedule_occurrences o LEFT JOIN agent_runs r
    ON o.run_id=r.id AND o.owner=r.user_id AND o.thread_id=r.thread_id
    WHERE o.owner=? AND ${byRun ? "o.run_id=?" : "o.id=? AND o.run_id IS NULL"}`,
    )
    .get(owner, byRun ? signal.runId : signal.occurrenceId) as
    | { id: string; plan_id: string; decision: string; notification: string | null; status: string | null }
    | undefined;
  if (!record?.notification) return;
  const approvalId = byRun ? signal.approvalId : undefined;
  const event = eventFor(record.decision, record.status, approvalId);
  if (!event) return;
  const id = randomUUID();
  const repeated =
    event === "failure" &&
    db
      .prepare(
        `SELECT d.event FROM schedule_occurrences o
      LEFT JOIN schedule_deliveries d ON d.occurrence_id=o.id
      WHERE o.owner=? AND o.plan_id=? AND o.id<>? AND o.decision NOT IN ('overlap','skipped')
      ORDER BY o.recorded_at DESC,o.rowid DESC,d.rowid DESC LIMIT 1`,
      )
      .pluck()
      .get(owner, record.plan_id, record.id) === "failure";
  const status =
    record.notification === "silent" ? "silent" : repeated ? "suppressed" : send ? "unknown" : "unavailable";
  const { changes } = db
    .prepare(
      `INSERT INTO schedule_deliveries(id,occurrence_id,event,event_key,status)
    VALUES(?,?,?,?,?) ON CONFLICT(occurrence_id,event_key) DO NOTHING`,
    )
    .run(id, record.id, event, approvalId ? "approval:" + approvalId : event, status);
  if (changes && status === "unknown") send?.({ id, event });
}

export function receiveDelivery(db: Database.Database, owner: number, id: string, status: unknown) {
  if (
    status !== "submitted" &&
    status !== "failed" &&
    status !== "unavailable" &&
    status !== "suppressed" &&
    status !== "opened"
  )
    return;
  const receipt = db
    .prepare(
      `UPDATE schedule_deliveries SET status=?
    WHERE id=? AND (status='unknown' OR (status='submitted' AND ? IN ('opened','failed')))
    AND EXISTS(SELECT 1 FROM schedule_occurrences WHERE id=occurrence_id AND owner=?)
    RETURNING occurrence_id`,
    )
    .pluck()
    .get(status, id, status, owner);
  if (status === "opened" && receipt) {
    return db
      .prepare("SELECT plan_id AS planId,id AS occurrenceId FROM schedule_occurrences WHERE owner=? AND id=?")
      .get(owner, receipt) as { planId: string; occurrenceId: string } | undefined;
  }
}
