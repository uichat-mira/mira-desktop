import type Database from "better-sqlite3";
import { bindScheduleSession } from "./session";
import { deliver, receiveDelivery, type Notice } from "./delivery";
import type { Manual, Receiver, Receipt } from "./admission";
import type { Purpose } from "./clock";
import { createRouteError } from "@/utils/route-errors";

// Only a trusted desktop lifecycle bridge can provide this live proof. A saved
// browser profile or a request to the local HTTP port is not a login event.
export type LocalSession = { owner: number; profileId: string; expiresAt?: number; isCurrent: () => boolean };
type Wake = "start" | "session" | "change" | "resume" | "network" | "timer" | "receiver" | "settled";
type HostOptions = {
  db: () => Database.Database;
  now?: () => number;
  // undefined = unavailable, null = verified but no scheduled time.
  onStatus?: (nextAt: number | null | undefined) => void;
  onLogin?: (owner: number) => void;
  readOnline?: () => Promise<boolean>;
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
  private delivery?: (notice: Notice) => void;
  private started = false;
  private session?: LocalSession;
  private unbind?: () => void;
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
    this.unbind?.();
    this.unbind = undefined;
    this.session = undefined;
    this.online = false;
    this.generation++;
    this.receivers.clear();
    this.delivery = undefined;
    this.pending.clear();
    clearTimeout(this.timer);
  }
  setSession(live: LocalSession | undefined, online = this.online) {
    this.online = online;
    this.pending.clear();
    this.unbind?.();
    this.session = undefined;
    this.epoch++;
    if (live) {
      try {
        const epoch = this.epoch;
        this.unbind = bindScheduleSession(this.options.db(), live, (runId, approvalId) =>
          this.notify(epoch, { runId, approvalId }),
        );
        this.session = live;
        this.options.onLogin?.(live.owner);
      } catch (error) {
        this.options.onError(error);
      }
    }
    return this.wake("session");
  }
  setOnline(online: boolean, reason: "network" | "resume" = "network") {
    this.online = online;
    return this.wake(reason);
  }
  setReceiver(purpose: Purpose, receiver: Receiver | undefined) {
    if (receiver) this.receivers.set(purpose, receiver);
    else this.receivers.delete(purpose);
    return this.wake("receiver");
  }
  setDelivery(send: (notice: Notice) => void) {
    this.delivery = send;
  }
  private notify(epoch: number, signal: Parameters<typeof deliver>[2]) {
    try {
      if (this.session && this.current(epoch))
        deliver(this.options.db(), this.session.owner, signal, this.delivery);
    } catch (error) {
      // Delivery must not change the outcome of an already committed task.
      this.options.onError(error);
    }
  }
  acknowledge(id: string, status: unknown) {
    try {
      if (this.session && this.current(this.epoch))
        return receiveDelivery(this.options.db(), this.session.owner, id, status);
    } catch (error) {
      this.options.onError(error);
    }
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
    if (!this.started) return;
    try {
      if (!this.session || !this.current(epoch)) return this.options.onStatus?.(undefined);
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
        else this.options.onStatus?.(undefined);
      }
    } catch (error) {
      this.options.onStatus?.(undefined);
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
      next ??
      (db
        .prepare(
          `SELECT next_at FROM schedule_plans
      WHERE owner=? AND state='active' AND next_at IS NOT NULL ORDER BY next_at LIMIT 1`,
        )
        .pluck()
        .get(owner) as number | undefined);
    this.options.onStatus?.(outstanding ?? null);
    if (outstanding === undefined) return;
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
      const readOnline = this.options.readOnline;
      const result = await dispatch(
        db,
        owner,
        id,
        this.now,
        () => this.current(epoch) && (!row || handler === this.receivers.get(row)),
        () => this.online,
        handler,
        manual,
        readOnline &&
          (async () => {
            const online = await readOnline();
            if (this.epoch !== epoch) return false;
            this.online = online;
            return online;
          }),
      );
      if (result && !result.runId) this.notify(epoch, { occurrenceId: result.id });
      return result;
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
