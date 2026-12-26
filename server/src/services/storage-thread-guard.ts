import { getAgentRunSignal } from "@/agent/run-control";
import { agentRunStore } from "@/agent/run-store";
import { getSqlite } from "@/db";
import { hasSqliteTable } from "@/db/sqlite-utils";

type Run = { id: string; thread_id: string; status: string; user_id: number };

function settled(run: Run, userId: number) {
  // A final row may be committed while the native driver is still closing.
  return run.user_id === userId &&
    ["completed", "failed", "blocked", "cancelled"].includes(run.status) &&
    !getAgentRunSignal(run.id);
}

/** Read only. Optional integrations may not have installed their tables. A
 * query error in an installed integration must stop the preview or deletion. */
export function protectedThreadIds(userId: number): Set<string> {
  const db = getSqlite();
  const ids = new Set<string>();
  const runs = db.prepare(`SELECT r.id,r.thread_id,r.status,r.user_id
    FROM threads t JOIN agent_runs r ON r.thread_id=t.id WHERE t.user_id=?`);
  for (const run of runs.iterate(userId) as Iterable<Run>) {
    if (!settled(run, userId)) ids.add(run.thread_id);
  }

  function collect(sql: string) {
    for (const id of db.prepare(sql).pluck().iterate(userId)) {
      if (typeof id === "string") ids.add(id);
    }
  }

  // A remote append can precede run admission. Its pending marker on a user
  // message ceases to own the thread once a reply has been appended.
  collect(`SELECT t.id FROM threads t JOIN messages m ON m.rowid=(
    SELECT rowid FROM messages WHERE thread_id=t.id
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  ) WHERE t.user_id=? AND CASE
    WHEN NOT json_valid(coalesce(m.metadata,'{}')) THEN 1
    WHEN m.role='user' THEN json_extract(m.metadata,'$.remoteAppend.status')='pending'
    WHEN m.role='assistant' THEN json_extract(m.metadata,'$.agent.status')
      IN ('queued','running','waiting_approval','waiting_user')
    ELSE 0 END`);

  if (hasSqliteTable(db, "schedule_plans")) {
    collect(`SELECT json_extract(definition,'$.workspace.source.threadId')
      FROM schedule_plans WHERE owner=?`);
  }
  if (hasSqliteTable(db, "schedule_occurrences")) {
    collect("SELECT thread_id FROM schedule_occurrences WHERE owner=? AND thread_id IS NOT NULL");
  }
  if (hasSqliteTable(db, "remote_thread_workspaces")) {
    collect("SELECT thread_id FROM remote_thread_workspaces WHERE user_id=? AND status='active'");
  }
  if (hasSqliteTable(db, "pi_channel_bindings")) {
    collect("SELECT thread_id FROM pi_channel_bindings WHERE user_id=?");
  }
  if (hasSqliteTable(db, "pi_channel_deliveries")) {
    collect("SELECT thread_id FROM pi_channel_deliveries WHERE user_id=? AND state IN ('pending','unknown')");
  }
  if (hasSqliteTable(db, "notification_outbox")) {
    collect(`SELECT t.id FROM notification_outbox n
      JOIN messages m ON m.id=n.canonical_message_id JOIN threads t ON t.id=m.thread_id
      WHERE t.user_id=? AND n.state='pending'`);
  }
  return ids;
}

/** Caller rechecks protectedThreadIds in the same synchronous transaction
 * before removing messages. Agent runs have no cascading thread foreign key. */
export function deleteSettledThreadData(userId: number, threadId: string): void {
  const db = getSqlite();
  if (!db.inTransaction || !db.prepare("SELECT 1 FROM threads WHERE id=? AND user_id=?").get(threadId, userId)) {
    throw new Error("Thread cleanup requires a transaction and an owned thread");
  }
  const runs = db.prepare("SELECT id,thread_id,status,user_id FROM agent_runs WHERE thread_id=?").all(threadId) as Run[];
  if (!runs.every(run => settled(run, userId))) throw new Error("Thread still has a protected run");
  db.prepare("DELETE FROM agent_runs WHERE thread_id=? AND user_id=?").run(threadId, userId);
  // Evicting only the projection is also safe on rollback: the next lookup
  // reloads the authoritative row from SQLite.
  for (const run of runs) agentRunStore.evictCachedRun(run.id);
}
