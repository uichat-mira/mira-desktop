import { createHash } from "node:crypto";
import { getSqlite } from "@/db";

export const CLAIM_WINDOW_MS = 15 * 60_000;

/** Deterministic JSON for write-claim keys (object keys sorted at every level). */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
}

export type OfficeWriteClaim = {
  /** An existing claim row blocked this write (unknown outcome, or a same-turn duplicate). */
  already: boolean;
  /** The blocking claim was already confirmed in this same turn. */
  duplicate: boolean;
  /** Mark the claimed write as confirmed (true) or release the claim (false). */
  done(done: boolean): void;
};

/**
 * Claim an external office write in the shared journal before handoff.
 * An unknown outcome within the window can only read back, never write a
 * second time; a write confirmed in an earlier turn may be requested again.
 * `status` stores the confirming turn id, or 'unknown'.
 */
export function claimOfficeWrite(parts: readonly unknown[], turn: string): OfficeWriteClaim {
  const key = createHash("sha256").update(canonicalJson(parts)).digest("hex");
  const db = getSqlite();
  const now = Date.now();
  db.prepare("DELETE FROM feishu_office_writes WHERE created_at < ?").run(now - CLAIM_WINDOW_MS);
  const claimed = db.prepare(
    "INSERT INTO feishu_office_writes(id,status,created_at) VALUES(?, 'unknown', ?) " +
    "ON CONFLICT(id) DO UPDATE SET status='unknown',created_at=excluded.created_at WHERE status <> 'unknown' AND status <> ?",
  ).run(key, now, turn);
  const already = !claimed.changes;
  let duplicate = false;
  if (already) {
    const prior = db.prepare("SELECT status FROM feishu_office_writes WHERE id=?").get(key) as { status?: string } | undefined;
    duplicate = prior?.status === turn;
  }
  return {
    already,
    duplicate,
    done(done: boolean) {
      if (done) db.prepare("UPDATE feishu_office_writes SET status=? WHERE id=?").run(turn, key);
      else db.prepare("DELETE FROM feishu_office_writes WHERE id=?").run(key);
    },
  };
}
