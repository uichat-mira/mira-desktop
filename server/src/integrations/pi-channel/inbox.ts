import { createHash } from "node:crypto";
import type { AttachmentFailure, ChannelScope } from "@ui-chat-mira/pi-channel";
import { getSqlite } from "@/db";
import type { Binding } from "./bindings.js";

export type Outcome = AttachmentFailure | "submitted" | "interrupted" | "busy" | "progress" | "desktop_approval" | "idle"
  | "approval" | "deciding" | "approved" | "rejected" | "menu" | "configured" | "listed" | "selected" | "current" | "history" | "created" | "renamed" | "archived"
  | "compacting" | "compacted" | "steering" | "steered" | "stale" | "empty"
  | "stopping" | "settled" | "recovering" | "recovered" | "conflict" | "unavailable" | "unsupported" | "ignored";

interface Receipt {
  bindingId: string | null;
  threadId: string | null;
  runId: string | null;
  outcome: Outcome;
}

export function submittedBy(userId: number, binding: Binding, runId: string) {
  return !!getSqlite().prepare(`SELECT 1 FROM pi_channel_inbox
    WHERE outcome='submitted' AND run_id=? AND binding_id=? AND thread_id=? AND user_id=? LIMIT 1`)
    .get(runId, binding.id, binding.threadId, userId);
}

// The platform message a run was admitted from. Only the originating binding
// may use it as a passive reply anchor; a cross-target send gets no target.
export function replyTargetForRun(userId: number, bindingId: string, threadId: string, runId: string) {
  const row = getSqlite().prepare(`SELECT reply_to FROM pi_channel_inbox
    WHERE user_id=? AND binding_id=? AND thread_id=? AND run_id=? AND outcome='submitted'
      AND reply_to IS NOT NULL AND reply_to != '' LIMIT 1`)
    .get(userId, bindingId, threadId, runId) as { reply_to: string } | undefined;
  return row?.reply_to;
}

// The thread is reserved to one audience. A desktop turn added later has no
// channel receipt and must not enter that audience's next model request.
export function onlyChannelHistory(userId: number, threadId: string, messages: readonly { id: string }[]) {
  if (!messages.length) return true;
  const rows = getSqlite().prepare(`SELECT r.assistant_parent_id AS parent, r.assistant_message_id AS answer
    FROM agent_runs r JOIN pi_channel_inbox i ON i.run_id=r.id AND i.outcome='submitted'
    WHERE r.user_id=? AND r.thread_id=? AND i.user_id=r.user_id AND i.thread_id=r.thread_id`)
    .all(userId, threadId) as { parent: string; answer: string }[];
  const ids = new Set(rows.flatMap(row => [row.parent, row.answer]));
  return messages.every(m => ids.has(m.id));
}

// The platform event is scoped to an account and bot, not the current thread.
// Rebinding must never turn a redelivery into a fresh turn in another thread.
export function inboundEvent(userId: number, scope: ChannelScope, eventId: string) {
  const key = createHash("sha256").update(JSON.stringify([
    userId, scope.channel, scope.instanceId, eventId,
  ])).digest("hex");
  const db = getSqlite();
  return {
    key,
    read() {
      return db.prepare(`SELECT binding_id AS bindingId, thread_id AS threadId, run_id AS runId, outcome
        FROM pi_channel_inbox WHERE event_key=? AND user_id=?`).get(key, userId) as Receipt | undefined;
    },
    record(binding: Binding | undefined, outcome: Outcome, runId?: string) {
      return db.prepare(`INSERT INTO pi_channel_inbox(event_key,user_id,binding_id,thread_id,run_id,outcome,reply_to)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(event_key) DO NOTHING`)
        .run(key, userId, binding?.id ?? null, binding?.threadId ?? null, runId ?? null, outcome,
          outcome === "submitted" && runId ? eventId : null).changes === 1;
    },
    finish(outcome: Outcome) {
      db.prepare("UPDATE pi_channel_inbox SET outcome=? WHERE event_key=? AND user_id=?")
        .run(outcome, key, userId);
    },
  };
}
