import { getSqlite } from "@/db";

export function initializeRolePreferences() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS role_preferences (
      role_id TEXT PRIMARY KEY REFERENCES roles(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK (revision > 0),
      address_mode TEXT CHECK (address_mode IN ('custom','none')),
      address_text TEXT,
      self_name TEXT,
      tone TEXT,
      feedback_style TEXT,
      CHECK ((address_mode IS 'custom') = (address_text IS NOT NULL))
    )
  `);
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
      revision = excluded.revision,
      address_mode = excluded.address_mode,
      address_text = excluded.address_text,
      self_name = excluded.self_name,
      tone = excluded.tone,
      feedback_style = excluded.feedback_style
  `).run(row);
}
