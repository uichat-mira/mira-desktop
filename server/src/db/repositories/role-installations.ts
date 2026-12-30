import { getSqlite } from "@/db";

export function initializeRoleInstallations() {
  // Only confirmed versions retain public package data. The temporary table
  // holds no archive or bearer and disappears when this database closes.
  getSqlite().exec(`
    CREATE TEMP TABLE IF NOT EXISTS role_install_previews (
      user_id INTEGER NOT NULL, session TEXT NOT NULL, id TEXT NOT NULL,
      binding TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(user_id, session)
    );
    CREATE TABLE IF NOT EXISTS role_install_assets (
      revision_id TEXT PRIMARY KEY REFERENCES role_revisions(revision_id) ON DELETE CASCADE,
      details TEXT NOT NULL, avatar BLOB
    );
    CREATE TRIGGER IF NOT EXISTS role_install_assets_immutable BEFORE UPDATE ON role_install_assets
      BEGIN SELECT RAISE(ABORT, 'Role assets are immutable'); END;
  `);
}

type Actor = { userId: number; session: string };

export function issueRolePreview(actor: Actor, id: string, binding: string, expiresAt: number) {
  const db = getSqlite();
  db.prepare("DELETE FROM role_install_previews WHERE expires_at <= ?").run(Date.now());
  db.prepare(
    "INSERT OR REPLACE INTO role_install_previews (user_id,session,id,binding,expires_at) VALUES (?,?,?,?,?)",
  ).run(actor.userId, actor.session, id, binding, expiresAt);
}

export function consumeRolePreview(actor: Actor, id: string, binding: string) {
  return getSqlite().prepare(
    "DELETE FROM role_install_previews WHERE user_id=? AND session=? AND id=? AND binding=? AND expires_at>?",
  ).run(actor.userId, actor.session, id, binding, Date.now()).changes > 0;
}

export function recordRoleAssets(revisionId: string, details: string, avatar?: Buffer) {
  getSqlite().prepare("INSERT INTO role_install_assets (revision_id,details,avatar) VALUES (?,?,?)")
    .run(revisionId, details, avatar ?? null);
}

// Only current, owned revisions can represent a bundled edition in the library.
export function currentRolePackages(userId: number) {
  return getSqlite().prepare<[number], { personaId: string; revisionId: string; entries: string }>(`
    SELECT r.id AS personaId, r.revision_id AS revisionId, a.details->'$.entries' AS entries
    FROM roles r JOIN role_install_assets a ON a.revision_id = r.revision_id
    WHERE r.user_id = ? AND r.status = 'active'
    ORDER BY r.created_at, r.id
  `).all(userId);
}

// Resolve the owner and revision together. Avatar identifiers alone cannot grant access.
export function readRoleAssets(userId: number, personaId: string, revisionId: string) {
  return getSqlite().prepare<[number, string, string], { details: string; avatar: Buffer | null }>(`
    SELECT a.details, a.avatar FROM role_install_assets a
    JOIN role_revisions v ON v.revision_id = a.revision_id JOIN roles r ON r.id = v.role_id
    WHERE r.user_id = ? AND r.id = ? AND a.revision_id = ?
  `).get(userId, personaId, revisionId);
}

// Local edits can keep the same avatar across revisions. Only search the
// target's own immutable versions, even if another role has the same digest.
export function readRoleAvatar(userId: number, personaId: string, revisionId: string) {
  return getSqlite().prepare<[number, string, string], { avatar: Buffer }>(`
    SELECT a.avatar FROM roles r
    JOIN role_revisions target ON target.role_id = r.id
    JOIN role_revisions origin ON origin.role_id = r.id
    JOIN role_install_assets a ON a.revision_id = origin.revision_id
    WHERE r.user_id = ? AND r.id = ? AND target.revision_id = ?
      AND origin.content_json->>'$.avatarId' = target.content_json->>'$.avatarId'
      AND a.avatar IS NOT NULL
    LIMIT 1
  `).get(userId, personaId, revisionId)?.avatar;
}
