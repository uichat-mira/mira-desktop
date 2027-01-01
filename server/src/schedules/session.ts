import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { LocalSession } from "./host";
import { forbidden } from "@/utils/route-errors";

type RunEvent = (runId: string, approvalId?: string) => void;
const sessions = new WeakMap<Database.Database, { live: LocalSession; id: string; onRun?: RunEvent }>();

export function scheduleRunChanged(db: Database.Database, runId: string, approvalId?: string) {
  sessions.get(db)?.onRun?.(runId, approvalId);
}

// A persisted generation can only revoke authority. Admission always requires
// the live login supplied by Electron, even when recovering an existing Run.
export function bindScheduleSession(db: Database.Database, live: LocalSession, onRun?: RunEvent) {
  const login = JSON.stringify([live.owner, live.profileId, live.expiresAt]);
  const id = db
    .prepare(
      `UPDATE schedule_installation SET
    login_id=CASE WHEN login_key=? THEN login_id ELSE ? END, login_key=?
    WHERE singleton=1 RETURNING login_id`,
    )
    .pluck()
    .get(login, randomUUID(), login) as string;
  const entry = { live, id, onRun };
  sessions.set(db, entry);
  return () => {
    if (sessions.get(db) === entry) sessions.delete(db);
  };
}

export function currentScheduleSession(db: Database.Database, owner: number, reader?: LocalSession) {
  const entry = sessions.get(db);
  if (
    !entry ||
    entry.live.owner !== owner ||
    (reader &&
      (reader.owner !== owner ||
        reader.profileId !== entry.live.profileId ||
        reader.expiresAt !== entry.live.expiresAt)) ||
    !entry.live.isCurrent() ||
    !db
      .prepare(
        `SELECT 1 FROM browser_profile_identities b
      JOIN users u ON u.id=b.user_id JOIN schedule_installation i ON i.singleton=1
      WHERE b.user_id=? AND b.profile_id=? AND u.is_active=1 AND i.login_id=?`,
      )
      .get(owner, entry.live.profileId, entry.id)
  )
    throw forbidden("定时任务的本机登录已变更，请重新确认任务。");
  return entry.id;
}
