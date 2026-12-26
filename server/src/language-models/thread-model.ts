import { getSqlite } from "@/db";
import type { AgentLanguageModelBinding } from "@ui-chat-mira/core/language-models";

// The display name alone cannot distinguish providers offering the same model.
export function threadModel(threadId: string) {
  return getSqlite().prepare("SELECT provider_id AS providerId, model_id AS modelId FROM thread_model_bindings WHERE thread_id=?")
    .get(threadId) as AgentLanguageModelBinding | undefined;
}

export function setThreadModel(threadId: string, model: AgentLanguageModelBinding | null) {
  if (!model) {
    getSqlite().prepare("DELETE FROM thread_model_bindings WHERE thread_id=?").run(threadId);
    return;
  }
  getSqlite().prepare(`INSERT INTO thread_model_bindings VALUES (?, ?, ?)
    ON CONFLICT(thread_id) DO UPDATE SET provider_id=excluded.provider_id, model_id=excluded.model_id`)
    .run(threadId, model.providerId, model.modelId);
}
