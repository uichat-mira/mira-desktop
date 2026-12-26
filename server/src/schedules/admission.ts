import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { conflict, ScheduleRepository, type Plan } from "@/db/repositories/schedule.repository";
import { decideDue } from "./clock";
import { validateSource } from "./definition";
import type { Observation } from "./monitor";

export type Accepted =
  | { kind: "admitted"; threadId: string; runId: string }
  | { kind: "reminder" | "unchanged" | "failed" | "baseline" | "source_failed" | "source_invalid" };
type Outcome = Accepted | { kind: "expired" | "confirm" | "overlap" };
export type Offer = {
  plan: Plan;
  from: number;
  at: number;
  observedAt: number;
  requestId?: string;
  observation?: Observation;
  // Call synchronously inside onAdmitted, or before a local notification.
  commit: (result: Accepted) => void;
};
export type Receiver = (offer: Offer) => Promise<void>;
export type Receipt = { id: string; decision: string; runId: string | null };
export type Manual = { id: string; version: number; requestId: string };

export function receipt(db: Database.Database, owner: number, manual: Manual) {
  return db
    .prepare(
      `SELECT id,decision,run_id AS runId FROM schedule_occurrences
    WHERE owner=? AND plan_id=? AND request_id=?`,
    )
    .get(owner, manual.id, manual.requestId) as Receipt | undefined;
}

// Consult the specific bound Run, never a later user follow-up in the same thread.
function busy(db: Database.Database, plan: Plan, global = false) {
  return !!db
    .prepare(
      `SELECT 1 FROM schedule_occurrences o JOIN agent_runs r
    ON r.id=o.run_id AND r.user_id=o.owner AND r.thread_id=o.thread_id
    WHERE o.owner=? AND ${
      global
        ? "r.status IN ('running','queued')"
        : "o.plan_id=? AND r.status IN ('running','queued','waiting_approval','waiting_user')"
    } LIMIT 1`,
    )
    .get(...(global ? [plan.owner] : [plan.owner, plan.id]));
}

export async function dispatch(
  db: Database.Database,
  owner: number,
  id: string,
  now: () => number,
  current: () => boolean,
  online: () => boolean,
  receiver: Receiver | undefined,
  manual?: Manual,
  readOnline?: () => Promise<boolean>,
) {
  const repo = new ScheduleRepository(db);
  const plan = repo.get(owner, id);
  if (!current() || plan.state !== "active" || (manual && plan.version !== manual.version)) throw conflict();
  const time = now();
  const due = manual ? null : decideDue(plan.definition, plan.nextAt, time);
  if (!manual && !due) return;
  const at = due?.at ?? time;
  const from = due?.from ?? time;
  // A previously skipped or bound slot can become the latest due time after
  // editing the cadence, even though the cursor itself was free.
  if (
    due &&
    db
      .prepare("SELECT 1 FROM schedule_occurrences WHERE owner=? AND plan_id=? AND scheduled_at=?")
      .get(owner, id, at)
  ) {
    db.transaction(() => {
      if (!current()) throw conflict();
      const next = repo.freeSlot(owner, id, plan.definition, due.next);
      db.prepare(
        `UPDATE schedule_plans SET next_at=?,state=?,updated_at=?
        WHERE owner=? AND id=? AND version=? AND state='active' AND next_at=?`,
      ).run(next, next === null ? "ended" : "active", now(), owner, id, plan.version, plan.nextAt);
    }).immediate();
    return;
  }
  const purpose = plan.definition.purpose;
  let observation: Observation | undefined;
  let recorded: Receipt | undefined;
  let closed = false;
  function commit(outcome: Outcome) {
    const isRun = outcome.kind === "admitted";
    if (closed || recorded || (isRun && !db.inTransaction)) throw conflict();
    const write = () => {
      const live = repo.get(owner, id);
      if (
        !current() ||
        live.state !== "active" ||
        live.version !== plan.version ||
        live.nextAt !== plan.nextAt
      )
        throw conflict();
      const stamp = now();
      const slot = manual ? null : decideDue(live.definition, live.nextAt, stamp);
      if (slot?.at !== due?.at || slot?.action !== due?.action) throw conflict();
      const taken = busy(db, live);
      if (taken !== (outcome.kind === "overlap")) throw conflict();
      if (isRun) {
        if (purpose === "reminder" || !online() || busy(db, live, true)) throw conflict();
        if (
          !db
            .prepare(
              "SELECT 1 FROM agent_runs WHERE id=? AND thread_id=? AND user_id=? AND status IN ('queued','running')",
            )
            .get(outcome.runId, outcome.threadId, owner)
        )
          throw conflict();
      }
      if (outcome.kind === "reminder" && purpose !== "reminder") throw conflict();
      if ((outcome.kind === "baseline" || outcome.kind === "unchanged") && !observation) throw conflict();
      const snapshot = isRun || outcome.kind === "baseline" ? observation : undefined;
      const occurrence = randomUUID();
      db.prepare(
        `INSERT INTO schedule_occurrences
        (id,owner,plan_id,version,scheduled_at,request_id,from_at,recorded_at,decision,thread_id,run_id,
          title,reminder,notification,fingerprint,source_revision)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        occurrence,
        owner,
        id,
        plan.version,
        manual ? null : at,
        manual?.requestId ?? null,
        from,
        stamp,
        outcome.kind,
        isRun ? outcome.threadId : null,
        isRun ? outcome.runId : null,
        plan.definition.title,
        purpose === "reminder" ? plan.definition.instructions : null,
        plan.definition.notification,
        snapshot?.digest ?? null,
        snapshot?.source.revision ?? null,
      );
      if (slot) {
        const next = repo.freeSlot(owner, id, live.definition, slot.next);
        const result = db
          .prepare(
            `UPDATE schedule_plans SET next_at=?,state=?,updated_at=?
          WHERE owner=? AND id=? AND version=? AND next_at=?`,
          )
          .run(
            next,
            next === null && outcome.kind !== "confirm" ? "ended" : "active",
            stamp,
            owner,
            id,
            plan.version,
            plan.nextAt,
          );
        if (result.changes !== 1) throw conflict();
      } else if (live.nextAt === null && live.definition.rule.kind === "once" && outcome.kind !== "failed") {
        // The overdue automatic slot was consumed as 'confirm'. Finish only this
        // pending one-shot on manual admission. A normal run-now never moves time.
        db.prepare("UPDATE schedule_plans SET state='ended',updated_at=? WHERE owner=? AND id=?").run(
          stamp,
          owner,
          id,
        );
      }
      return { id: occurrence, decision: outcome.kind, runId: isRun ? outcome.runId : null };
    };
    recorded = db.inTransaction ? write() : db.transaction(write).immediate();
  }

  if (busy(db, plan)) {
    if (manual) throw conflict();
    commit({ kind: "overlap" });
  } else if (due?.action === "expired" || due?.action === "confirm") {
    commit({ kind: due.action });
  } else {
    if (!receiver) return;
    if (purpose === "monitor") {
      const { inspectMonitor, monitorCursor } = await import("./monitor");
      if (!current()) throw conflict();
      const checked = await inspectMonitor(plan, at);
      if (typeof checked === "string") {
        commit({ kind: checked });
        return recorded;
      }
      observation = checked;
      const cursor = monitorCursor(owner, id);
      if (!cursor || cursor === checked.digest) {
        commit({ kind: cursor ? "unchanged" : "baseline" });
        return recorded;
      }
    }
    if (purpose !== "reminder") {
      if (busy(db, plan, true) || !(readOnline ? await readOnline() : online())) return;
      if (!current()) throw conflict();
      if (!observation) await validateSource(owner, plan.definition);
    }
    if (!current()) throw conflict();
    try {
      await receiver({ plan, from, at, observedAt: time, requestId: manual?.requestId, observation, commit });
    } finally {
      closed = true;
    }
    const stored = recorded as Receipt | undefined;
    if (!stored || !db.prepare("SELECT 1 FROM schedule_occurrences WHERE id=?").get(stored.id))
      throw new Error("Schedule receiver returned without committed admission");
  }
  return recorded;
}
