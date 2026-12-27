import { randomUUID } from "node:crypto";
import { getSqlite } from "@/db";
import { hasSqliteColumn, hasSqliteTable } from "./sqlite-utils";
import { initializeRoleDefaults, initializeThreadSelections, clearRoleDefault } from "./role-selection";
import { initializeRolePreferenceReceipts } from "./repositories/role-chat-preferences";
import { roleConflict } from "./repositories/role.repository";

export function initializeRoleLifecycle() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS role_activation (
      role_id TEXT PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
      grant_id TEXT NOT NULL,
      enabled INTEGER NOT NULL CHECK (enabled IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS retained_role_preferences (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      saved_at TEXT NOT NULL,
      preferences TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS retained_role_owner ON retained_role_preferences(user_id);
  `);
  initializeRoleDefaults();
  initializeThreadRoleBindings();
}

// Both initializers are used independently in existing installations and tests.
// An old thread acquires its first pin only once. Publishing a revision never
// changes a pin. Clearing or replacing a role ends that binding atomically.
export function initializeThreadRoleBindings() {
  const db = getSqlite();
  if (!hasSqliteTable(db, "role_activation") || !hasSqliteColumn(db, "threads", "role_id")) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS thread_role_bindings (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES role_revisions(revision_id) ON DELETE CASCADE
    );
    INSERT INTO thread_role_bindings (thread_id, revision_id)
      SELECT t.id, r.revision_id FROM threads t JOIN roles r
        ON r.id = t.role_id AND r.user_id = t.user_id
      WHERE t.role_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM thread_role_bindings b WHERE b.thread_id=t.id);
    CREATE TRIGGER IF NOT EXISTS pin_thread_role AFTER INSERT ON threads
      WHEN NEW.role_id IS NOT NULL BEGIN
        INSERT INTO thread_role_bindings
          SELECT NEW.id, revision_id FROM roles WHERE id=NEW.role_id AND user_id=NEW.user_id;
      END;
    CREATE TRIGGER IF NOT EXISTS rebind_thread_role AFTER UPDATE OF role_id ON threads
      WHEN OLD.role_id IS NOT NEW.role_id BEGIN
        DELETE FROM thread_role_bindings WHERE thread_id=NEW.id;
        INSERT INTO thread_role_bindings
          SELECT NEW.id, revision_id FROM roles WHERE id=NEW.role_id AND user_id=NEW.user_id;
      END;
  `);
  initializeThreadSelections();
  initializeRolePreferenceReceipts();
}

// Local instance IDs are unique and never recycled. The first toggle replaces
// this initial grant permanently, including when the role is later re-enabled.
export function readRoleGrant(userId: number, roleId: string): string | null {
  const row = getSqlite().prepare<[number, string], { grantId: string }>(`
    SELECT COALESCE(a.grant_id, r.id) AS grantId FROM roles r
    LEFT JOIN role_activation a ON a.role_id = r.id
    WHERE r.user_id = ? AND r.id = ? AND COALESCE(a.enabled, 1) = 1
  `).get(userId, roleId);
  return row?.grantId ?? null;
}

export function getBoundRole(userId: number, threadId: string, roleId: string) {
  const row = getSqlite().prepare<[number, string, string], {
    revisionId: string; name: string; avatarId: string | null; promptJson: string;
  }>(`
    SELECT v.revision_id AS revisionId, v.content_json->>'$.name' AS name,
      v.content_json->>'$.avatarId' AS avatarId, v.content_json->>'$.promptJson' AS promptJson
    FROM threads t JOIN thread_role_bindings b ON b.thread_id=t.id
    JOIN role_revisions v ON v.revision_id=b.revision_id AND v.role_id=t.role_id
    JOIN roles r ON r.id=v.role_id AND r.user_id=t.user_id
    LEFT JOIN role_activation a ON a.role_id=r.id
    WHERE t.user_id=? AND t.id=? AND t.role_id=? AND COALESCE(a.enabled,1)=1
  `).get(userId, threadId, roleId);
  return row ?? null;
}

export function disabledRoles(userId: number) {
  const rows = getSqlite().prepare<[number], { id: string }>(`
    SELECT r.id FROM roles r JOIN role_activation a ON a.role_id=r.id
    WHERE r.user_id=? AND a.enabled=0
  `).all(userId);
  return new Set(rows.map(row => row.id));
}

export function assertCanBindRole(userId: number, roleId: string) {
  const selectable = getSqlite().prepare(`
    SELECT 1 FROM roles r LEFT JOIN role_activation a ON a.role_id=r.id
    WHERE r.user_id=? AND r.id=? AND r.status='active' AND COALESCE(a.enabled,1)=1
  `).get(userId, roleId);
  if (!selectable) throw roleConflict("Role is unavailable. Select an active role.");
}

export function setRoleEnabled(userId: number, roleId: string, expectedGeneration: number, enabled: boolean) {
  const db = getSqlite();
  return db.transaction(() => {
    const row = db.prepare<[string, number], { generation: number; status: string }>(
      "SELECT generation, status FROM roles WHERE id=? AND user_id=?",
    ).get(roleId, userId);
    if (!row) return false;
    if (row.generation !== expectedGeneration) throw roleConflict("Role changed. Reload before saving.");
    if (enabled && row.status !== "active") throw roleConflict("Publish the draft first.");
    if (Boolean(readRoleGrant(userId, roleId)) === enabled) return true;
    db.prepare(`
      INSERT INTO role_activation (role_id, grant_id, enabled) VALUES (?,?,?)
      ON CONFLICT(role_id) DO UPDATE SET grant_id=excluded.grant_id, enabled=excluded.enabled
    `).run(roleId, randomUUID(), Number(enabled));
    db.prepare("UPDATE roles SET generation=generation+1 WHERE id=?").run(roleId);
    if (!enabled) {
      clearRoleDefault(userId, roleId);
      db.prepare("UPDATE threads SET role_id=NULL WHERE role_id=? AND user_id=?").run(roleId, userId);
    }
    return true;
  }).immediate();
}
