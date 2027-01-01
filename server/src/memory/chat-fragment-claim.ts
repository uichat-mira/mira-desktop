import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { consumeSource } from "./memory-versions.js";
import type { ConversationMemorySource } from "./types.js";

// One proposal per user turn, even when Pi repeats the tool call or the
// answer is regenerated. Reserving the interaction does not publish a fact
// or consume the source. Only the first approved shared fragment does that.
export function fragmentClaim(db: Database.Database, source: ConversationMemorySource, key: string) {
  const slot = "fragments:" + createHash("sha256")
    .update(JSON.stringify([source.threadId, source.userMessageId])).digest("hex");
  const reservation = JSON.stringify({ key });
  const published = JSON.stringify({ key, published: true });
  return {
    reserve(canReplace: (prior: string) => boolean) {
      if (db.prepare("SELECT 1 FROM processed WHERE threadId=? AND userMessageId=?")
          .get(source.threadId, source.userMessageId)) return false;
      // A regenerated reply can replace an unacted-on proposal after an edit
      // or an interruption before the original activity reached the UI.
      const prior = db.prepare<[string], { state: string }>(
        "SELECT action.state FROM chat_actions slot JOIN chat_actions action " +
        "ON action.key=slot.state->>'$.key' WHERE slot.key=?",
      ).get(slot);
      if (prior && !canReplace(prior.state)) return false;
      db.prepare("INSERT INTO chat_actions VALUES (?,?) ON CONFLICT(key) DO UPDATE SET state=excluded.state")
        .run(slot, reservation);
      return true;
    },
    consume() {
      const claim = db.prepare<[string], { state: string }>(
        "SELECT state FROM chat_actions WHERE key=?",
      ).get(slot)?.state;
      if (claim === published) return true;
      if (claim !== reservation || !consumeSource(db, source)) return false;
      db.prepare("UPDATE chat_actions SET state=? WHERE key=?").run(published, slot);
      return true;
    },
  };
}
