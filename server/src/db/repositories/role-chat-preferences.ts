import { getSqlite } from "@/db";

// Keep replay metadata separate from the undo value. A later edit, a role
// change or a thread switch must retire the old private value immediately.
export function initializeRolePreferenceReceipts() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS role_preference_receipts (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      request_digest TEXT NOT NULL,
      revision INTEGER NOT NULL,
      previous TEXT,
      undone INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, operation_id)
    );
    CREATE TABLE IF NOT EXISTS role_preference_sources (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      operation_id TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS expire_preference_source
      AFTER UPDATE OF content, parts_json, thread_id, role, id, created_at ON messages
      WHEN OLD.role='user' AND (NEW.content IS NOT OLD.content OR NEW.parts_json IS NOT OLD.parts_json
        OR NEW.thread_id<>OLD.thread_id OR NEW.role<>OLD.role OR NEW.id<>OLD.id OR NEW.created_at<>OLD.created_at)
      BEGIN
        DELETE FROM role_preference_sources WHERE message_id=OLD.id;
      END;
    CREATE TRIGGER IF NOT EXISTS retire_preference_source AFTER DELETE ON role_preference_sources BEGIN
      UPDATE role_preference_receipts SET previous=NULL WHERE operation_id=OLD.operation_id;
    END;
    CREATE INDEX IF NOT EXISTS preference_receipt_operation ON role_preference_receipts(operation_id);
    CREATE INDEX IF NOT EXISTS preference_receipt_role ON role_preference_receipts(role_id);
    CREATE INDEX IF NOT EXISTS preference_receipt_thread ON role_preference_receipts(thread_id);
    CREATE TRIGGER IF NOT EXISTS expire_preference_edit AFTER UPDATE OF revision ON role_preferences BEGIN
      UPDATE role_preference_receipts SET previous=NULL WHERE role_id=NEW.role_id AND previous IS NOT NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS expire_preference_role AFTER UPDATE OF generation ON roles BEGIN
      UPDATE role_preference_receipts SET previous=NULL WHERE role_id=NEW.id AND previous IS NOT NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS expire_preference_first_pin AFTER INSERT ON thread_role_generations BEGIN
      UPDATE role_preference_receipts SET previous=NULL WHERE thread_id=NEW.thread_id AND previous IS NOT NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS expire_preference_pin AFTER UPDATE ON thread_role_generations BEGIN
      UPDATE role_preference_receipts SET previous=NULL WHERE thread_id=NEW.thread_id AND previous IS NOT NULL;
    END;
  `);
}

// Equality of the current text cannot prove that a message was never edited.
export function bindPreferenceMessage(messageId: string, operationId: string) {
  getSqlite().prepare(
    "INSERT INTO role_preference_sources VALUES (?,?) " +
    "ON CONFLICT(message_id) DO UPDATE SET operation_id=excluded.operation_id",
  ).run(messageId, operationId);
}

export function preferenceMessageCurrent(messageId: string, operationId: string) {
  return !!getSqlite().prepare(
    "SELECT 1 FROM role_preference_sources WHERE message_id=? AND operation_id=?",
  ).get(messageId, operationId);
}

type Receipt = {
  threadId: string;
  roleId: string;
  requestDigest: string;
  revision: number;
  previous: string | null;
  undone: number;
};

export function preferenceReceipt(userId: number, operationId: string) {
  return getSqlite().prepare<[number, string], Receipt>(`
    SELECT thread_id AS threadId, role_id AS roleId, request_digest AS requestDigest,
      revision, previous, undone
    FROM role_preference_receipts WHERE user_id=? AND operation_id=?
  `).get(userId, operationId);
}

export function recordPreferenceReceipt(userId: number, operationId: string, row: Omit<Receipt, "undone">) {
  getSqlite().prepare(`
    INSERT INTO role_preference_receipts
      (user_id, operation_id, thread_id, role_id, request_digest, revision, previous)
    VALUES (@userId, @operationId, @threadId, @roleId, @requestDigest, @revision, @previous)
  `).run({ userId, operationId, ...row });
}

export function markPreferenceUndone(userId: number, operationId: string, roleId: string, revision: number) {
  const db = getSqlite();
  // Explicit undo revokes in-flight snapshots, even for custom → custom edits.
  db.prepare("UPDATE role_preferences SET revoked_revision=revision WHERE role_id=?").run(roleId);
  db.prepare(`
    UPDATE role_preference_receipts SET undone=1, revision=?
    WHERE user_id=? AND operation_id=?
  `).run(revision, userId, operationId);
}
