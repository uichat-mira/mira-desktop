import type Database from "better-sqlite3";
import type { Manual, Receiver, Receipt } from "./admission";
import type { Purpose } from "./clock";
import { createRouteError } from "@/utils/route-errors";

// Only a trusted desktop lifecycle bridge can provide this live proof. A saved
// browser profile or a request to the local HTTP port is not a login event.
export type LocalSession = { owner: number; profileId: string; isCurrent: () => boolean };
type Wake = "start" | "session" | "change" | "resume" | "network" | "timer" | "receiver" | "settled";
type HostOptions = {
  db: () => Database.Database;
  now?: () => number;
  onError: (error: unknown, planId?: string) => void;
};
function unavailable() {
  return createRouteError({
    statusCode: 409,
    code: "SCHEDULE_UNAVAILABLE",
    message: "The desktop session, receiver or execution slot is unavailable",
  });
}

export class ScheduleHost {
  private started = false;
  private session?: LocalSession;
  private online = false;
  private epoch = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private receivers = new Map<Purpose, Receiver>();
  private pending = new Map<string, { request?: string; work: Promise<Receipt | undefined> }>();
  private readonly now: () => number;
  constructor(private options: HostOptions) {
    this.now = options.now ?? Date.now;
  }

  start() {
    if (this.started) return;
    this.started = true;
    return this.wake("start");
  }
  stop() {
    this.started = false;
    this.epoch++;
    this.session = undefined;
    this.online = false;
    this.generation++;
    this.receivers.clear();
    this.pending.clear();
    clearTimeout(this.timer);
  }
  setSession(live: LocalSession | undefined) {
    this.pending.clear();
    this.session = live;
    this.epoch++;
    return this.wake("session");
  }
  setOnline(online: boolean) {
    this.online = online;
    return this.wake("network");
  }
  setReceiver(purpose: Purpose, receiver: Receiver | undefined) {
    if (receiver) this.receivers.set(purpose, receiver);
    else this.receivers.delete(purpose);
    return this.wake("receiver");
  }
  private current(epoch: number) {
    const s = this.session;
    return (
      this.started &&
      epoch === this.epoch &&
      !!s &&
      s.isCurrent() &&
      !!this.options
        .db()
        .prepare(
          `SELECT 1 FROM browser_profile_identities b
        JOIN users u ON u.id=b.user_id WHERE b.user_id=? AND b.profile_id=? AND u.is_active=1`,
        )
        .get(s.owner, s.profileId)
    );
  }

  // Timer ownership is independent of downstream preflight. A slow or obsolete
  // receiver must never hold the next wake, a different plan, or a new login.
  async wake(_reason: Wake) {
    const generation = ++this.generation;
    const epoch = this.epoch;
    clearTimeout(this.timer);
    if (!this.started || !this.session) return;
    try {
      if (!this.current(epoch)) return;
      const owner = this.session.owner;
      const cutoff = this.now();
      const rows = this.options
        .db()
        .prepare(
          `SELECT id FROM schedule_plans
        WHERE owner=? AND state='active' AND next_at<=? ORDER BY next_at,id`,
        )
        .all(owner, cutoff) as { id: string }[];
      this.arm(cutoff);
      if (!rows.length) return;
      await Promise.all(
        rows.map(async (row) => {
          try {
            await this.offer(owner, row.id, epoch);
          } catch (error) {
            this.options.onError(error, row.id);
          }
        }),
      );
      if (generation === this.generation) {
        clearTimeout(this.timer);
        if (this.current(epoch)) this.arm(cutoff);
      }
    } catch (error) {
      this.options.onError(error);
    }
  }
  private arm(cutoff: number) {
    const db = this.options.db(),
      owner = this.session!.owner,
      now = this.now();
    const next = db
      .prepare(
        `SELECT next_at FROM schedule_plans WHERE owner=?
      AND state='active' AND next_at>? ORDER BY next_at LIMIT 1`,
      )
      .pluck()
      .get(owner, cutoff) as number | undefined;
    const outstanding =
      next !== undefined ||
      db
        .prepare(
          `SELECT 1 FROM schedule_plans
      WHERE owner=? AND state='active' AND next_at IS NOT NULL LIMIT 1`,
        )
        .get(owner);
    if (!outstanding) return;
    const delay = next === undefined ? 60_000 : Math.max(0, Math.min(60_000, next - now));
    this.timer = setTimeout(() => void this.wake("timer"), delay);
    this.timer.unref();
  }
  private async offer(owner: number, id: string, epoch: number, manual?: Manual) {
    const key = epoch + "/" + id;
    const live = this.pending.get(key);
    if (live) {
      if (manual && live.request === manual.requestId) return live.work;
      if (manual) throw unavailable();
      return;
    }
    const work = (async () => {
      const { dispatch, receipt } = await import("./admission");
      const db = this.options.db();
      if (!this.current(epoch)) throw unavailable();
      if (manual) {
        const existing = receipt(db, owner, manual);
        if (existing) return existing;
      }
      const row = db
        .prepare("SELECT json_extract(definition,'$.purpose') FROM schedule_plans WHERE id=? AND owner=?")
        .pluck()
        .get(id, owner) as Purpose | undefined;
      const handler = row ? this.receivers.get(row) : undefined;
      return dispatch(
        db,
        owner,
        id,
        this.now,
        () => this.current(epoch) && (!row || handler === this.receivers.get(row)),
        () => this.online,
        handler,
        manual,
      );
    })();
    this.pending.set(key, { request: manual?.requestId, work });
    try {
      return await work;
    } finally {
      this.pending.delete(key);
    }
  }
  async runNow(owner: number, command: Manual) {
    if (this.session?.owner !== owner || !this.current(this.epoch)) throw unavailable();
    const result = await this.offer(owner, command.id, this.epoch, command);
    if (!result) throw unavailable();
    return result;
  }
}
