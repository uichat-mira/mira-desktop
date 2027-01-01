import { getSqlite } from "@/db";

export type GeneralInstructions = { text: string; revision: number };

export function initializeGeneralInstructions() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS general_instructions (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision > 0),
      cleared_at_revision INTEGER NOT NULL DEFAULT 0
    )
  `);
}

export function readGeneralInstructions(userId: number): GeneralInstructions {
  return getSqlite().prepare<[number], GeneralInstructions>(
    "SELECT text, revision FROM general_instructions WHERE user_id = ?",
  ).get(userId) ?? { text: "", revision: 0 };
}

// Edits apply on the next turn. Clearing revokes prior snapshots even if
// the owner later types the same instructions again.
export function instructionsStillAllowed(userId: number, revision: number) {
  return !!getSqlite().prepare(`
    SELECT 1 FROM general_instructions
    WHERE user_id = ? AND cleared_at_revision < ? AND revision >= ? AND text <> ''
  `).get(userId, revision, revision);
}

export function saveGeneralInstructions(userId: number, expectedRevision: number, text: string) {
  const db = getSqlite();
  return db.transaction(() => {
    const current = readGeneralInstructions(userId);
    if (expectedRevision !== current.revision) return null;
    if (text === current.text) return current;
    const revision = current.revision + 1;
    db.prepare(`
      INSERT INTO general_instructions (user_id, text, revision) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        text = excluded.text, revision = excluded.revision,
        cleared_at_revision = CASE WHEN excluded.text = '' THEN excluded.revision ELSE cleared_at_revision END
    `).run(userId, text, revision);
    return { text, revision };
  }).immediate();
}
