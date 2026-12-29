import { getSqlite } from "@/db";

export function initializePersonaBudget() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS persona_budget_limits (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      max_tokens INTEGER NOT NULL CHECK (
        typeof(max_tokens) = 'integer' AND max_tokens BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
      )
    )
  `);
}

export function readPersonaBudgetLimit(userId: number): number | null {
  return getSqlite().prepare<[number], { maxTokens: number }>(
    "SELECT max_tokens AS maxTokens FROM persona_budget_limits WHERE user_id = ?",
  ).get(userId)?.maxTokens ?? null;
}

export function savePersonaBudgetLimit(userId: number, maxTokens: number | null) {
  const db = getSqlite();
  if (maxTokens === null) {
    db.prepare("DELETE FROM persona_budget_limits WHERE user_id = ?").run(userId);
    return;
  }
  db.prepare(`
    INSERT INTO persona_budget_limits (user_id, max_tokens) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET max_tokens = excluded.max_tokens
  `).run(userId, maxTokens);
}
