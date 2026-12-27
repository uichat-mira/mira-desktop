import { getSqlite } from "@/db";
import { hasSqliteColumn } from "../sqlite-utils";

export function initializeRolePreferences() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS role_preferences (
      role_id TEXT PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK (revision > 0),
      revoked_revision INTEGER NOT NULL DEFAULT 0,
      address_mode TEXT CHECK (address_mode IN ('custom','none')),
      address_text TEXT,
      self_name TEXT,
      tone TEXT,
      feedback_style TEXT,
      CHECK ((address_mode IS 'custom') = (address_text IS NOT NULL))
    )
  `);
  if (!hasSqliteColumn(getSqlite(), "role_preferences", "revoked_revision")) {
    getSqlite().exec("ALTER TABLE role_preferences ADD COLUMN revoked_revision INTEGER NOT NULL DEFAULT 0");
  }
}

// Ordinary edits affect the next task. A cleared value must stay revoked even
// if the exact same text is later saved again or the process is restarted.
export function readPreferenceGrant(roleId: string, userId: number): string | null {
  return getSqlite().prepare<[string, number], { grant: string }>(`
    SELECT CAST(p.revoked_revision AS TEXT) AS grant FROM role_preferences p
    JOIN roles r ON r.id=p.role_id WHERE r.id=? AND r.user_id=?
  `).get(roleId, userId)?.grant ?? null;
}

type PreferenceRow = {
  roleId: string;
  revision: number;
  addressMode: "custom" | "none" | null;
  addressText: string | null;
  selfName: string | null;
  tone: string | null;
  feedbackStyle: string | null;
};

export function readRolePreferences(id: string, userId: number) {
  return getSqlite().prepare<[string, number], PreferenceRow>(`
    SELECT r.id AS roleId, coalesce(p.revision, 0) AS revision,
      p.address_mode AS addressMode, p.address_text AS addressText,
      p.self_name AS selfName, p.tone, p.feedback_style AS feedbackStyle
      FROM roles r LEFT JOIN role_preferences p ON p.role_id = r.id
      WHERE r.id = ? AND r.user_id = ?
  `).get(id, userId);
}

export function writeRolePreferences(row: PreferenceRow) {
  getSqlite().prepare(`
    INSERT INTO role_preferences
      (role_id, revision, address_mode, address_text, self_name, tone, feedback_style)
    VALUES
      (@roleId, @revision, @addressMode, @addressText, @selfName, @tone, @feedbackStyle)
    ON CONFLICT(role_id) DO UPDATE SET
      revoked_revision = CASE WHEN
        (address_mode IS NOT NULL AND address_mode IS NOT excluded.address_mode)
        OR (self_name IS NOT NULL AND excluded.self_name IS NULL)
        OR (tone IS NOT NULL AND excluded.tone IS NULL)
        OR (feedback_style IS NOT NULL AND excluded.feedback_style IS NULL)
        THEN excluded.revision ELSE revoked_revision END,
      revision = excluded.revision,
      address_mode = excluded.address_mode,
      address_text = excluded.address_text,
      self_name = excluded.self_name,
      tone = excluded.tone,
      feedback_style = excluded.feedback_style
  `).run(row);
}
