import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { badRequest, createRouteError, notFound } from "@/utils/route-errors";
import { preview, type Definition } from "@/schedules/definition";
import { scheduleClock } from "@/schedules/clock";

export type Plan = {
  id: string;
  owner: number;
  installation: string;
  version: number;
  state: "active" | "paused" | "ended";
  nextAt: number | null;
  definition: Definition;
  createdAt: number;
  updatedAt: number;
};
export type Change = "pause" | "resume" | "end" | "skip" | "edit";
type Row = Omit<Plan, "definition"> & { definition: string };
const SELECT = `SELECT id, owner, installation, definition, version, state,
  next_at AS nextAt, created_at AS createdAt, updated_at AS updatedAt FROM schedule_plans`;
const decode = (row: Row): Plan => ({ ...row, definition: JSON.parse(row.definition) });
export const conflict = () =>
  createRouteError({
    statusCode: 409,
    code: "SCHEDULE_CONFLICT",
    message: "The schedule changed or the request ID was reused. Refresh and retry.",
  });

function nextStart(definition: Definition, now: number) {
  const at = preview(definition, now)[0];
  if (at === undefined) throw badRequest("Schedule has no future occurrence");
  return at;
}

export class ScheduleRepository {
  constructor(readonly db: Database.Database) {}

  get(owner: number, id: string) {
    const row = this.db.prepare(SELECT + " WHERE owner=? AND id=?").get(owner, id) as Row | undefined;
    if (!row) throw notFound("Schedule not found");
    return decode(row);
  }

  list(owner: number) {
    return (this.db.prepare(SELECT + " WHERE owner=? ORDER BY updated_at DESC, id").all(owner) as Row[]).map(
      decode,
    );
  }

  create(owner: number, requestId: string, definition: Definition, now: number, resourceKey?: string) {
    const json = JSON.stringify(definition);
    const hash = createHash("sha256").update(json).digest("hex");
    return this.db
      .transaction(() => {
        const prior = this.db
          .prepare("SELECT id,request_hash FROM schedule_plans WHERE owner=? AND request_id=?")
          .get(owner, requestId) as { id: string; request_hash: string } | undefined;
        if (prior) {
          if (prior.request_hash !== hash) throw conflict();
          return this.get(owner, prior.id);
        }
        const id = randomUUID();
        this.db
          .prepare(
            `INSERT INTO schedule_plans
        (id,owner,installation,request_id,request_hash,definition,state,next_at,created_at,updated_at,resource_key)
        VALUES (?,?,(SELECT id FROM schedule_installation WHERE singleton=1),?,?,?,'active',?,?,?,?)`,
          )
          .run(id, owner, requestId, hash, json, nextStart(definition, now), now, now, resourceKey ?? null);
        return this.get(owner, id);
      })
      .immediate();
  }

  // Explicitly skipped future slots stay consumed across resume, edits and clock rollback.
  slotAvailable(owner: number, id: string) {
    const occupied = this.db.prepare(
      "SELECT 1 FROM schedule_occurrences WHERE owner=? AND plan_id=? AND scheduled_at=?",
    );
    return (at: number) => !occupied.get(owner, id, at);
  }

  freeSlot(owner: number, id: string, definition: Definition, at: number | null) {
    const available = this.slotAvailable(owner, id);
    if (at === null || available(at)) return at;
    const clock = scheduleClock(definition.rule);
    do {
      at = clock.next(at);
    } while (at !== null && !available(at));
    return at;
  }

  private restart(owner: number, id: string, definition: Definition, now: number) {
    const next = this.freeSlot(owner, id, definition, nextStart(definition, now));
    if (next === null) throw badRequest("No remaining occurrence");
    return next;
  }

  change(
    owner: number,
    id: string,
    version: number,
    action: Change,
    now: number,
    edited?: Definition,
    resourceKey?: string,
  ) {
    return this.db
      .transaction(() => {
        const old = this.get(owner, id);
        if (old.version !== version || old.state === "ended") throw conflict();
        let state: Plan["state"] = old.state;
        let { nextAt, definition } = old;
        switch (action) {
          case "pause":
            if (state !== "active") throw conflict();
            state = "paused";
            nextAt = null;
            break;
          case "resume":
            if (state !== "paused") throw conflict();
            nextAt = this.restart(owner, id, definition, now);
            state = "active";
            break;
          case "end":
            state = "ended";
            nextAt = null;
            break;
          case "skip":
            if (state !== "active" || nextAt === null || nextAt <= now) throw conflict();
            this.db
              .prepare(
                `INSERT INTO schedule_occurrences
            (id,owner,plan_id,version,scheduled_at,from_at,recorded_at,decision)
            VALUES (?,?,?,?,?,?,?,'skipped')`,
              )
              .run(randomUUID(), owner, id, version, nextAt, nextAt, now);
            nextAt = this.freeSlot(owner, id, definition, scheduleClock(definition.rule).next(nextAt));
            if (nextAt === null) state = "ended";
            break;
          case "edit":
            if (!edited) throw badRequest("Missing schedule definition");
            // Never apply a newly confirmed definition retroactively to a missed slot.
            const first = this.restart(owner, id, edited, now);
            if (state === "active") nextAt = first;
            definition = edited;
            break;
        }
        const result = this.db
          .prepare(
            `UPDATE schedule_plans SET state=?,next_at=?,definition=?,
        updated_at=?,version=version+1,scope_revision=scope_revision+?,
        resource_key=CASE WHEN ? THEN ? ELSE resource_key END WHERE owner=? AND id=? AND version=?`,
          )
          .run(
            state,
            nextAt,
            JSON.stringify(definition),
            now,
            Number(action === "edit" || action === "end"),
            Number(action === "edit"),
            resourceKey ?? null,
            owner,
            id,
            version,
          );
        if (result.changes !== 1) throw conflict();
        return this.get(owner, id);
      })
      .immediate();
  }
}
