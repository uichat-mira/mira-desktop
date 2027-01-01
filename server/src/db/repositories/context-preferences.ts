import { z } from "zod";
import type { ContextPreferenceLayers, ContextPreferences, ContextSectionPreference } from "@ui-chat-mira/core/context-preferences";
import { getSqlite } from "@/db";
import { hasSqliteTable } from "@/db/sqlite-utils";

const tokenLimit = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const limits = {
  maxTokens: tokenLimit.optional(),
  percent: z.number().int().min(1).max(100).optional(),
};
const validRule = (rule: ContextSectionPreference) =>
  Object.keys(rule).length > 0 && !(rule.percent !== undefined && rule.maxTokens !== undefined);
const section = z.object({
  priority: z.enum(["low", "normal", "high"]).optional(),
  ...limits,
}).strict().refine(validRule).optional();

export const contextPreferencesSchema = z.object({
  history: section,
  persona: section,
  memory: section,
  background: section,
  tools: z.object(limits).strict().refine(validRule).optional(),
  replyMaxTokens: tokenLimit.optional(),
  preferAnswer: z.boolean().optional(),
}).strict();

export function readContextPreferences(userId: number, threadId?: string | null): ContextPreferenceLayers {
  const db = getSqlite();
  const layers: ContextPreferenceLayers = { account: {}, thread: {} };
  // An untouched account, including an isolated preview, needs no setup writes.
  if (!hasSqliteTable(db, "context_preferences")) return layers;
  const rows = db.prepare<[number, string | null], { thread_id: string | null; preferences: string }>(
    "SELECT thread_id, preferences FROM context_preferences WHERE user_id = ? AND (thread_id IS NULL OR thread_id = ?)",
  ).all(userId, threadId ?? null);
  for (const row of rows) {
    layers[row.thread_id === null ? "account" : "thread"] = contextPreferencesSchema.parse(JSON.parse(row.preferences));
  }
  return layers;
}

// Called inside the route's ownership and compare-and-set transaction.
export function replaceContextPreferences(userId: number, threadId: string | undefined, settings: ContextPreferences) {
  const db = getSqlite();
  db.exec(`
    CREATE TABLE IF NOT EXISTS context_preferences (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
      preferences TEXT NOT NULL,
      UNIQUE(user_id, thread_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS context_preferences_account ON context_preferences(user_id) WHERE thread_id IS NULL;
  `);
  db.prepare("DELETE FROM context_preferences WHERE user_id = ? AND thread_id IS ?").run(userId, threadId ?? null);
  if (Object.keys(settings).length) {
    db.prepare("INSERT INTO context_preferences(user_id, thread_id, preferences) VALUES (?, ?, ?)")
      .run(userId, threadId ?? null, JSON.stringify(settings));
  }
}
