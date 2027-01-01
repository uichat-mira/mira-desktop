import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { MAX_SYNC_DOCUMENT_BYTES, parseMemoryDocument } from "./file-memory.repository.js";
import {
  readLegacyMemorySnapshot,
  type LegacyMemorySnapshot,
} from "./legacy-memory-snapshot.js";
import { isVersionedMemory, memoryPaths } from "./memory-layout.js";
import { appendRevision, consumeSource, withMemoryDatabase } from "./memory-versions.js";

type Db = Database.Database;

function storagePaths(root: string, userId: number) {
  const paths = memoryPaths(root, userId);
  for (const item of [
    path.dirname(paths.legacy),
    path.join(root, "v2"),
    path.dirname(paths.database),
  ]) {
    const stat = lstatSync(item, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error("Invalid memory migration directory");
  }
  const database = lstatSync(paths.database, { throwIfNoEntry: false });
  if (database && !database.isFile()) throw new Error("Invalid memory database");
  return paths;
}

function fingerprint(db: Db) {
  return db.prepare<[], { fingerprint: string }>("SELECT fingerprint FROM legacy_import").get()
    ?.fingerprint;
}

function verify(db: Db) {
  if (db.pragma("integrity_check", { simple: true }) !== "ok") {
    throw new Error("Memory database integrity check failed");
  }
}

function checkImport(db: Db, snapshot: LegacyMemorySnapshot) {
  verify(db);
  const stored = db
    .prepare<
      [],
      { id: string; version: number; record: string | null; current: number }
    >("SELECT * FROM revisions ORDER BY rowid")
    .all();
  const versions = new Map<string, number>();
  for (const { id } of snapshot.history) versions.set(id, (versions.get(id) ?? 0) + 1);
  const findSource = db.prepare("SELECT 1 FROM processed WHERE threadId=? AND userMessageId=?");
  const missing = snapshot.processed.some(
    (source) => !findSource.get(source.threadId, source.userMessageId),
  );
  if (
    missing ||
    stored.length !== snapshot.history.length ||
    !db
      .prepare("SELECT 1 FROM settings WHERE enabled=? AND autoRemember=0")
      .get(Number(snapshot.enabled)) ||
    fingerprint(db) !== snapshot.fingerprint
  ) {
    throw new Error("Incomplete memory import");
  }
  const seen = new Map<string, number>();
  for (const [index, { id, record }] of snapshot.history.entries()) {
    const version = (seen.get(id) ?? 0) + 1;
    seen.set(id, version);
    const row = stored[index];
    if (
      row.id !== id ||
      row.version !== version ||
      row.current !== Number(versions.get(id) === version) ||
      row.record !== (record && JSON.stringify({ ...record, id, version }))
    ) {
      throw new Error("Memory version verification failed");
    }
  }
  return {
    versions: stored.length,
    active: stored.filter((r) => r.current && r.record).length,
    forgotten: stored.filter((r) => r.current && !r.record).length,
    processed: snapshot.processed.length,
    enabled: snapshot.enabled,
  };
}

// Maintenance only, with the account's writers stopped. Until the directory
// rename, an interrupted import is a disposable draft and V1 still owns reads.
export function prepareMemoryMigration(root: string, userId: number) {
  const { legacy } = storagePaths(root, userId);
  if (isVersionedMemory(root, userId)) throw new Error("Memory already migrated");
  const snapshot = readLegacyMemorySnapshot(legacy);
  return withMemoryDatabase(root, userId, (db) =>
    db
      .transaction(() => {
        db.exec("CREATE TABLE IF NOT EXISTS legacy_import(fingerprint TEXT NOT NULL)");
        if (
          db.prepare("SELECT 1 FROM operations").get() ||
          (!fingerprint(db) && db.prepare("SELECT 1 FROM revisions").get()) ||
          isVersionedMemory(root, userId)
        ) {
          throw new Error("Refusing to replace a live memory store");
        }
        db.exec("DELETE FROM revisions; DELETE FROM processed; DELETE FROM legacy_import");
        db.prepare("INSERT INTO legacy_import VALUES (?)").run(snapshot.fingerprint);
        db.prepare("UPDATE settings SET enabled=?, autoRemember=0, access=?, barrier=?, consolidation=NULL").run(
          Number(snapshot.enabled),
          randomUUID(),
          randomUUID(),
        );
        const versions = new Map<string, number>();
        for (const { id, record, at } of snapshot.history) {
          const version = (versions.get(id) ?? 0) + 1;
          appendRevision(db, id, version, record, at);
          versions.set(id, version);
        }
        for (const source of snapshot.processed) consumeSource(db, source);
        return checkImport(db, snapshot);
      })
      .immediate(),
  );
}

export function migrateMemoryUser(root: string, userId: number) {
  const { legacy, archive } = storagePaths(root, userId);
  if (isVersionedMemory(root, userId)) {
    return withMemoryDatabase(
      root,
      userId,
      (db) => {
        verify(db);
        if (!fingerprint(db)) throw new Error("Missing memory migration record");
        return { status: "active" } as const;
      },
      false,
    );
  }
  const report = prepareMemoryMigration(root, userId);
  mkdirSync(legacy, { recursive: true, mode: 0o700 });
  // Re-open the committed database and re-read all source bytes before switching.
  withMemoryDatabase(
    root,
    userId,
    (db) =>
      db
        .transaction(() => {
          checkImport(db, readLegacyMemorySnapshot(legacy));
          db.exec("UPDATE settings SET published=1");
          renameSync(legacy, archive);
        })
        .immediate(),
    false,
  );
  return { status: "migrated", ...report } as const;
}

export function rollbackMemoryUser(root: string, userId: number) {
  const { legacy, archive } = storagePaths(root, userId);
  if (!isVersionedMemory(root, userId)) throw new Error("No active memory migration");
  withMemoryDatabase(
    root,
    userId,
    (db) =>
      db
        .transaction(() => {
          if (
            db.prepare("SELECT 1 FROM operations").get() ||
            lstatSync(legacy, { throwIfNoEntry: false })
          ) {
            throw new Error("Unsafe memory downgrade: account has changed");
          }
          const snapshot = readLegacyMemorySnapshot(archive);
          const report = checkImport(db, snapshot);
          // V1 ignores tombstones when reading Markdown, and silently skips malformed
          // blocks. Never return to V1 if it would expose deleted or omit live facts.
          const live = parseMemoryDocument(snapshot.document);
          const liveIds = new Set(live.map((block) => block.record.id));
          const active = db
            .prepare<[], { id: string }>(
              "SELECT id FROM revisions WHERE current=1 AND record IS NOT NULL",
            )
            .all();
          if (
            (report.active > 0 &&
              Buffer.byteLength(snapshot.document) > MAX_SYNC_DOCUMENT_BYTES) ||
            report.active !== live.length ||
            liveIds.size !== live.length ||
            active.length !== live.length ||
            active.some(({ id }) => !liveIds.delete(id))
          ) {
            throw new Error("Unsafe memory downgrade: legacy projection differs");
          }
          db.exec("UPDATE settings SET published=0");
          renameSync(archive, legacy);
        })
        .immediate(),
    false,
  );
}
