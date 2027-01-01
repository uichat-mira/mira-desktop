import { EventEmitter } from "node:events";
import { isRunning, staleTeam, transition } from "./control";
import type { TeamControl, TeamReport } from "@ui-chat-mira/core";
import { getSqlite } from "@/db";
import type { GenericTaskSpec } from "../../delegation/contract";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { AgentEffort } from "@ui-chat-mira/core/agent-effort";

export interface Assignment extends GenericTaskSpec {
  id: string;
  executor?: "native" | "opencode";
  material: string;
  workspaceRoot?: string | null;
  mode: TeamReport["members"][number]["mode"];
  reads: string[];
}
export interface TeamWork {
  userId: number;
  resumedAt?: number;
  request: string;
  model: ModelRef;
  effort?: AgentEffort;
  turns: number;
  items: Assignment[];
  report: TeamReport;
}

const updates = new EventEmitter();
export function observeTeam(
  userId: number,
  threadId: string,
  update: () => void,
) {
  const key = JSON.stringify([userId, threadId]);
  updates.on(key, update);
  return () => updates.off(key, update);
}
function changed(work: TeamWork) {
  updates.emit(JSON.stringify([work.userId, work.report.threadId]));
}

const initialized = new WeakSet<object>();
function database() {
  const db = getSqlite();
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS chat_team_reports (
      run_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      origin TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      work TEXT, report TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_team_thread ON chat_team_reports(user_id,thread_id);
    CREATE INDEX IF NOT EXISTS chat_team_pending ON chat_team_reports(user_id) WHERE work IS NOT NULL;`);
    initialized.add(db);
  }
  return db;
}

type Stored = { work: string | null; report: string };
function readRow(id: string, user: number) {
  return database()
    .prepare(
      "SELECT work,report FROM chat_team_reports WHERE user_id=? AND run_id=?",
    )
    .get(user, id) as Stored | undefined;
}

function savedWork(id: string, user: number): TeamWork | undefined {
  const row = readRow(id, user);
  if (!row?.work) return;
  return { ...JSON.parse(row.work), report: JSON.parse(row.report) };
}

export function pendingWork(id: string, user: number) {
  const work = savedWork(id, user);
  return work && isRunning(work.report) ? work : undefined;
}

export function controlTeam(
  user: number,
  thread: string,
  id: string,
  action: TeamControl,
  valid: (work: TeamWork) => boolean,
) {
  const db = database();
  const work = db
    .transaction(() => {
      const work = savedWork(id, user);
      if (!work || work.report.threadId !== thread || !valid(work))
        throw staleTeam();
      transition(work, action);
      const { report, ...input } = work;
      db.prepare(
        "UPDATE chat_team_reports SET work=?,report=? WHERE user_id=? AND thread_id=? AND run_id=?",
      ).run(JSON.stringify(input), JSON.stringify(report), user, thread, id);
      return work;
    })
    .immediate();
  changed(work);
  return work.report;
}

export function pendingTeams(user: number) {
  return database()
    .prepare(
      "SELECT run_id FROM chat_team_reports WHERE user_id=? AND work IS NOT NULL AND json_extract(report,'$.phase') IN ('queued','running','summarizing') ORDER BY rowid",
    )
    .pluck()
    .all(user) as string[];
}

// One foreground Run can issue several independent tool calls in one round.
// The synchronous append is the acceptance boundary. Never append to a sealed group.
export function enqueueTeam(proposed: TeamWork) {
  const db = database();
  const { report, userId } = proposed;
  if (
    !proposed.items.length ||
    proposed.items.length > 3 ||
    proposed.items.length !== report.members.length
  )
    throw Error("Invalid team size.");
  const work = db
    .transaction(() => {
      const prior = readRow(report.id, userId);
      if (!prior) {
        const { report: view, ...input } = proposed;
        db.prepare(
          "INSERT INTO chat_team_reports(run_id,user_id,thread_id,origin,work,report) VALUES (?,?,?,?,?,?)",
        ).run(
          view.id,
          userId,
          view.threadId,
          view.origin,
          JSON.stringify(input),
          JSON.stringify(view),
        );
        return proposed;
      }
      const existing = pendingWork(report.id, userId);
      if (
        !existing ||
        existing.report.threadId !== report.threadId ||
        existing.report.origin !== report.origin
      )
        throw Error("This assignment is already closed.");
      for (const [index, item] of proposed.items.entries()) {
        const match = existing.items.find((i) => i.id === item.id);
        if (match) {
          if (JSON.stringify(match) !== JSON.stringify(item))
            throw Error("Assignment changed during retry.");
          continue;
        }
        if (
          existing.report.phase !== "queued" ||
          existing.report.revision ||
          existing.items.length >= 3
        )
          throw Error("A team is already working. Do not dispatch again.");
        existing.items.push(item);
        existing.report.members.push(report.members[index]);
      }
      const { report: view, ...input } = existing;
      db.prepare(
        "UPDATE chat_team_reports SET work=?,report=? WHERE run_id=? AND user_id=?",
      ).run(JSON.stringify(input), JSON.stringify(view), view.id, userId);
      return existing;
    })
    .immediate();
  changed(work);
}

export function saveProgress(work: TeamWork) {
  const view = work.report;
  const saved = database()
    .prepare(
      `UPDATE chat_team_reports SET report=?,
    work=CASE WHEN ? THEN NULL ELSE work END WHERE run_id=? AND user_id=? AND thread_id=? AND work IS NOT NULL
    AND coalesce(json_extract(report,'$.revision'),0)=? AND json_extract(report,'$.phase') IN ('queued','running','summarizing')`,
    )
    .run(
      JSON.stringify(view),
      view.body &&
        !view.retryable &&
        !view.members.some((m) => m.state === "needs_input")
        ? 1
        : 0,
      view.id,
      work.userId,
      view.threadId,
      view.revision ?? 0,
    );
  if (saved.changes) changed(work);
  return saved.changes > 0;
}

export function reports(userId: number, threadId: string): TeamReport[] {
  const rows = database()
    .prepare(
      "SELECT report FROM chat_team_reports WHERE user_id=? AND thread_id=? ORDER BY rowid DESC",
    )
    .pluck()
    .all(userId, threadId) as string[];
  return rows.map((value) => JSON.parse(value)).reverse();
}

// Anchor only after the desktop has an idle assistant row. A late acknowledgement
// cannot move an already visible report or create another chat message.
export function markPresented(
  userId: number,
  threadId: string,
  id: string,
  after: string,
  revision = 0,
) {
  const db = database();
  return (
    db
      .prepare(
        `UPDATE chat_team_reports SET report=json_set(report,'$.deliveredAfter',?)
    WHERE user_id=? AND thread_id=? AND run_id=? AND json_extract(report,'$.body') IS NOT NULL AND coalesce(json_extract(report,'$.revision'),0)=?
    AND json_extract(report,'$.deliveredAfter') IS NULL
    AND EXISTS(SELECT 1 FROM messages m JOIN messages o ON o.id=chat_team_reports.origin
      WHERE m.id=? AND m.thread_id=chat_team_reports.thread_id AND m.role='assistant' AND m.rowid>=o.rowid
      AND NOT EXISTS (SELECT 1 FROM messages later WHERE later.thread_id=m.thread_id AND later.rowid>m.rowid))`,
      )
      .run(after, userId, threadId, id, revision, after).changes > 0
  );
}

export function presentedReports(user: number, thread: string) {
  return reports(user, thread).flatMap((r) => {
    const prior = (r.history ?? []).map((h) => ({
      after: h.deliveredAfter,
      body: h.body,
    }));
    if (r.deliveredAfter && r.body)
      prior.push({ after: r.deliveredAfter, body: r.body });
    return prior;
  });
}
