import { getSqlite } from "@/db";
import type { Role } from "@/db/schema";
import { hasSqliteColumn } from "@/db/sqlite-utils";

// This allowlist is deliberately narrower than Role. Model selection stays local.
export type StoredRoleContent = Pick<Role,
  "name" | "summary" | "avatarId" | "tagsJson" | "promptJson"
>;

export type RolePackageSource = {
  packageId: string;
  version: string;
  sha256: string;
};

export type RoleRevisionInfo = {
  revisionId: string;
  createdAt: string;
  status: Role["status"];
  source: RolePackageSource | null;
};

export function initializeRoleVersions() {
  const db = getSqlite();
  if (!hasSqliteColumn(db, "roles", "generation")) {
    db.exec("ALTER TABLE roles ADD COLUMN generation INTEGER NOT NULL DEFAULT 1");
  }
  if (!hasSqliteColumn(db, "roles", "revision_id")) {
    db.exec("ALTER TABLE roles ADD COLUMN revision_id TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS role_revisions (
      revision_id TEXT PRIMARY KEY,
      role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'draft')),
      content_json TEXT NOT NULL,
      source_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_role_revisions_role ON role_revisions(role_id);
    CREATE TRIGGER IF NOT EXISTS role_revisions_immutable
      BEFORE UPDATE ON role_revisions BEGIN
        SELECT RAISE(ABORT, 'Role revisions are immutable');
      END;
    CREATE TABLE IF NOT EXISTS role_drafts (
      role_id TEXT PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
      content_json TEXT NOT NULL
    );
  `);
  // Only legacy and seeded rows lack a pointer. An invalid existing pointer
  // must never be silently replaced by a snapshot of the latest content.
  const missing = db.prepare<[], { id: string }>(`
    UPDATE roles SET revision_id = lower(hex(randomblob(16)))
      WHERE revision_id = '' RETURNING id
  `).all();
  for (const { id } of missing) recordRoleRevision(id);
}

export function recordRoleRevision(id: string, source?: RolePackageSource) {
  getSqlite().prepare(`
    INSERT INTO role_revisions (revision_id, role_id, created_at, status, content_json, source_json)
      SELECT revision_id, id, updated_at, status, json_object(
        'name', name, 'summary', summary, 'avatarId', avatar_id,
        'tagsJson', tags_json, 'promptJson', prompt_json
      ), ? FROM roles WHERE id = ?
  `).run(source ? JSON.stringify({
    packageId: source.packageId,
    version: source.version,
    sha256: source.sha256,
  }) : null, id);
}

type RevisionRow = Omit<RoleRevisionInfo, "source"> & { source: string | null };
const revisionColumns = "revision_id AS revisionId, created_at AS createdAt, status, source_json AS source";

function decodeInfo(row: RevisionRow): RoleRevisionInfo {
  const { revisionId, createdAt, status, source } = row;
  return { revisionId, createdAt, status, source: source ? JSON.parse(source) : null };
}

// The caller must resolve the owned Role before selecting a row. The revision
// ID never grants access by itself.
export function listRoleRevisions(role: Role) {
  return getSqlite().prepare<[string], RevisionRow>(`
    SELECT ${revisionColumns} FROM role_revisions WHERE role_id = ? ORDER BY rowid DESC
  `).all(role.id).map(decodeInfo);
}

export function readRoleRevision(role: Role, revisionId: string) {
  const row = getSqlite().prepare<[string, string], RevisionRow & { content: string }>(`
    SELECT ${revisionColumns}, content_json AS content
      FROM role_revisions WHERE role_id = ? AND revision_id = ?
  `).get(role.id, revisionId);
  return row ? { ...decodeInfo(row), content: JSON.parse(row.content) as StoredRoleContent } : null;
}

export function readRoleDraft(role: Role): StoredRoleContent | null {
  const row = getSqlite().prepare<[string], { content: string }>(
    "SELECT content_json AS content FROM role_drafts WHERE role_id = ?",
  ).get(role.id);
  return row ? JSON.parse(row.content) : null;
}

export function writeRoleDraft(role: Role, draft: StoredRoleContent | null) {
  const db = getSqlite();
  if (!draft) {
    db.prepare("DELETE FROM role_drafts WHERE role_id = ?").run(role.id);
    return;
  }
  db.prepare(`
    INSERT INTO role_drafts (role_id,content_json) VALUES (?,?)
      ON CONFLICT(role_id) DO UPDATE SET content_json = excluded.content_json
  `).run(role.id, JSON.stringify(draft));
}
