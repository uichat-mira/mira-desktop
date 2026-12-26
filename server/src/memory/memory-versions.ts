import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { ConversationMemorySource, MemoryRecord } from "./types.js";

type Db = Database.Database;

export function memoryDatabasePath(root: string, userId: number) {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Invalid memory owner");
  return path.join(root, "v2", String(userId), "memory.sqlite");
}

const schema = `
  CREATE TABLE settings (
    owner INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1,
    autoRemember INTEGER NOT NULL DEFAULT 0,
    access TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    barrier TEXT NOT NULL DEFAULT (lower(hex(randomblob(16))))
  );
  CREATE TABLE revisions (
    id TEXT NOT NULL, version INTEGER NOT NULL, current INTEGER NOT NULL,
    record TEXT, normalized TEXT, changedAt TEXT NOT NULL,
    PRIMARY KEY (id, version)
  );
  CREATE UNIQUE INDEX current_revision ON revisions(id) WHERE current=1;
  CREATE INDEX active_content ON revisions(normalized) WHERE current=1;
  CREATE TABLE operations (
    operationId TEXT PRIMARY KEY, digest TEXT NOT NULL,
    receiptId TEXT UNIQUE NOT NULL, receipt TEXT NOT NULL
  );
  CREATE TABLE processed (
    threadId TEXT NOT NULL, userMessageId TEXT NOT NULL,
    PRIMARY KEY(threadId, userMessageId)
  ) WITHOUT ROWID;
  PRAGMA user_version = 2;
`;

export function withMemoryDatabase<T>(
  root: string,
  userId: number,
  run: (db: Db) => T,
  create = true,
): T {
  const file = memoryDatabasePath(root, userId);
  if (create) mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new Database(file, { fileMustExist: !create });
  try {
    if (db.pragma("user_version", { simple: true }) === 0 && create) {
      db.transaction(() => {
        if (db.pragma("user_version", { simple: true }) !== 0) return;
        db.exec(schema);
        db.prepare("INSERT INTO settings(owner) VALUES (?)").run(userId);
      }).immediate();
    }
    if (
      db.pragma("user_version", { simple: true }) !== 2 ||
      !db.prepare("SELECT 1 FROM settings WHERE owner=?").get(userId)
    ) {
      throw new Error("Memory store version or owner mismatch");
    }
    return run(db);
  } finally {
    db.close();
  }
}

export interface Revision {
  id: string;
  version: number;
  record: string | null;
  changedAt: string;
}

export const normalizeMemory = (value: string) =>
  value.trim().toLowerCase().replaceAll(/\s+/g, " ");

export const currentRevision = (db: Db, id: string) =>
  db.prepare<[string], Revision>("SELECT * FROM revisions WHERE current=1 AND id=?").get(id);

// A retry can have a different assistant message or edited wording. Consume the
// user's turn once, after writing all its independent facts in the same transaction.
export function consumeSource(db: Db, source: ConversationMemorySource) {
  return (
    db
      .prepare("INSERT OR IGNORE INTO processed VALUES (?,?)")
      .run(source.threadId, source.userMessageId).changes === 1
  );
}

export function appendRevision(
  db: Db,
  id: string,
  version: number,
  record: MemoryRecord | null,
  at: string,
) {
  db.prepare("UPDATE revisions SET current=0 WHERE id=? AND current=1").run(id);
  db.prepare("INSERT INTO revisions VALUES (?,?,1,?,?,?)").run(
    id,
    version,
    record && JSON.stringify({ ...record, id, version }),
    record && normalizeMemory(record.content),
    at,
  );
}
