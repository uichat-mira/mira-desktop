import { initializeRoleAvatars } from "./role-avatars";
import { getSqlite } from "@/db";
import { roleConflict } from "./repositories/role.repository";

export function initializeRoleDefaults() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS role_defaults (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      revision_id TEXT REFERENCES role_revisions(revision_id) ON DELETE SET NULL,
      generation INTEGER NOT NULL DEFAULT 0
    );
    CREATE TRIGGER IF NOT EXISTS advance_role_default AFTER UPDATE OF revision_id ON role_defaults
      WHEN OLD.revision_id IS NOT NEW.revision_id BEGIN
        UPDATE role_defaults SET generation=generation+1 WHERE user_id=NEW.user_id;
      END;
    CREATE TRIGGER IF NOT EXISTS clear_unpublished_role AFTER UPDATE OF status ON roles
      WHEN NEW.status <> 'active' BEGIN
        UPDATE role_defaults SET revision_id=NULL WHERE user_id=NEW.user_id
          AND revision_id IN (SELECT revision_id FROM role_revisions WHERE role_id=NEW.id);
      END;
  `);
}

export function initializeThreadSelections() {
  initializeRoleAvatars();
  // The revision pin can disappear on disable or uninstall. Keep the generation
  // with the thread so a stale editor cannot restore an earlier selection.
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS thread_role_generations (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS advance_thread_role AFTER UPDATE OF role_id ON threads
      WHEN OLD.role_id IS NOT NEW.role_id BEGIN
        INSERT INTO thread_role_generations VALUES (NEW.id, 1)
          ON CONFLICT(thread_id) DO UPDATE SET generation=generation+1;
      END;
  `);
}

export function clearRoleDefault(userId: number, roleId: string) {
  getSqlite().prepare(`
    UPDATE role_defaults SET revision_id=NULL WHERE user_id=? AND revision_id IN
      (SELECT revision_id FROM role_revisions WHERE role_id=?)
  `).run(userId, roleId);
}

type Pin = { generation: number; roleId: string | null; revisionId: string | null };
type Label = { name: string; avatarId: string | null };

export function readSelection(userId: number, threadId?: string) {
  const db = getSqlite();
  const pin = threadId === undefined
    ? db.prepare<[number], Pin>(`
        SELECT d.generation, v.role_id AS roleId, d.revision_id AS revisionId
        FROM role_defaults d LEFT JOIN role_revisions v ON v.revision_id=d.revision_id WHERE d.user_id=?
      `).get(userId)
    : db.prepare<[string, number], Pin>(`
        SELECT COALESCE(g.generation,0) AS generation, t.role_id AS roleId, b.revision_id AS revisionId
        FROM threads t LEFT JOIN thread_role_bindings b ON b.thread_id=t.id
        LEFT JOIN thread_role_generations g ON g.thread_id=t.id WHERE t.id=? AND t.user_id=?
      `).get(threadId, userId);
  if (!pin?.roleId) return {
    generation: pin?.generation ?? 0, roleId: null, revisionId: null, name: null, avatarId: null,
  };
  const label = db.prepare<[string, string | null, number], Label>(`
    SELECT v.content_json->>'$.name' AS name, v.content_json->>'$.avatarId' AS avatarId
    FROM role_revisions v JOIN roles r ON r.id=v.role_id
    WHERE v.role_id=? AND v.revision_id=? AND r.user_id=?
  `).get(pin.roleId, pin.revisionId, userId);
  if (!label) throw roleConflict("Selected role revision is unavailable.");
  return { ...pin, ...label };
}

export function selectRevision(userId: number, roleId: string, revisionId?: string | null) {
  const row = getSqlite().prepare<[string | null, string, number], { revisionId: string }>(`
    SELECT v.revision_id AS revisionId FROM roles r
    JOIN role_revisions v ON v.role_id=r.id AND v.revision_id=COALESCE(?,r.revision_id)
    LEFT JOIN role_activation a ON a.role_id=r.id
    WHERE r.id=? AND r.user_id=? AND r.status='active' AND v.status='active' AND COALESCE(a.enabled,1)=1
  `).get(revisionId ?? null, roleId, userId);
  if (!row) throw roleConflict("Select an enabled persona and a published revision.");
  return row.revisionId;
}

export function saveDefault(userId: number, revisionId: string | null) {
  getSqlite().prepare(`
    INSERT INTO role_defaults (user_id,revision_id,generation) VALUES (?,?,1)
    ON CONFLICT(user_id) DO UPDATE SET revision_id=excluded.revision_id
  `).run(userId, revisionId);
}

export function pinRevision(threadId: string, revisionId: string) {
  const result = getSqlite().prepare(
    "UPDATE thread_role_bindings SET revision_id=? WHERE thread_id=?",
  ).run(revisionId, threadId);
  if (!result.changes) throw roleConflict("Missing role binding.");
}

export function saveThreadSelection(threadId: string, previous: Pin, next: Omit<Pin, "generation">) {
  const db = getSqlite();
  if (previous.roleId !== next.roleId) {
    // The original trigger selects the current revision and advances generation.
    db.prepare("UPDATE threads SET role_id=? WHERE id=?").run(next.roleId, threadId);
  } else {
    db.prepare(`
      INSERT INTO thread_role_generations VALUES (?, 1)
      ON CONFLICT(thread_id) DO UPDATE SET generation=generation+1
    `).run(threadId);
  }
  if (next.revisionId) pinRevision(threadId, next.revisionId);
}
