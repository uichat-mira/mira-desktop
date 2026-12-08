import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as sqliteVec from 'sqlite-vec';
import { AtlasError } from './errors.ts';

export interface RuntimeSmokeReport {
  ok: boolean;
  node: string;
  sqliteVersion: string;
  databasePath: string;
  fts5: { loaded: boolean; matchedChunkId: string | null };
  sqliteVec: { loaded: boolean; nearestChunkId: string | null; distance: number | null };
  reopen: { fts5Matched: boolean; vectorMatched: boolean; integrity: string };
}

function removeDatabaseFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
}

/** Refuse to erase a database that is not a previous smoke target. */
function assertResettableSmokePath(dbPath: string): void {
  if (!fs.existsSync(dbPath)) return;
  let tables: string[];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath);
    tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
  } catch {
    throw new AtlasError('CONFLICT', 'smoke database path is not a readable SQLite database and will not be erased');
  } finally {
    db?.close();
  }
  const foreign = tables.filter((name) => !name.startsWith('smoke_fts') && !name.startsWith('smoke_vec'));
  if (foreign.length > 0) {
    throw new AtlasError('CONFLICT', 'smoke requires an empty or previous smoke database; refusing to erase another database', {
      tables: foreign.slice(0, 10),
    });
  }
}

function toBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

/**
 * Real runtime smoke: load SQLite, FTS5 and sqlite-vec, write and re-open the
 * same database, and verify the data is still queryable. This does not call an
 * embedding model and does not touch any business data.
 */
export function runRuntimeSmoke(input: { dbPath: string }): RuntimeSmokeReport {
  const dbPath = path.resolve(input.dbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  assertResettableSmokePath(dbPath);
  removeDatabaseFiles(dbPath);

  let ftsMatchedChunkId: string | null = null;
  let sqliteVersion = '';
  let sqliteVecLoaded = false;
  let fts5Loaded = false;

  {
    const db = new DatabaseSync(dbPath, { allowExtension: true });
    try {
      db.enableLoadExtension(true);
      sqliteVec.load(db);
      sqliteVecLoaded = true;
      sqliteVersion = (db.prepare('SELECT sqlite_version() AS version').get() as { version: string }).version;
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec("CREATE VIRTUAL TABLE smoke_fts USING fts5(chunk_id UNINDEXED, tokens, tokenize = 'unicode61')");
        db.exec('CREATE VIRTUAL TABLE smoke_vec USING vec0(chunk_id TEXT PRIMARY KEY, embedding FLOAT[4])');
        db.prepare('INSERT INTO smoke_fts(chunk_id, tokens) VALUES (?, ?)').run(
          'smoke-chunk',
          '备份 份保 保留 保留 留天',
        );
        db.prepare('INSERT INTO smoke_vec(chunk_id, embedding) VALUES (?, ?)').run(
          'smoke-chunk',
          toBlob(Float32Array.from([1, 0, 0, 0])),
        );
        db.exec('COMMIT');
        fts5Loaded = true;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      const match = db
        .prepare('SELECT chunk_id FROM smoke_fts WHERE tokens MATCH ? LIMIT 1')
        .get('"备份"') as { chunk_id: string } | undefined;
      ftsMatchedChunkId = match?.chunk_id ?? null;
    } finally {
      db.close();
    }
  }

  let reopenFtsMatched = false;
  let reopenVectorMatched = false;
  let integrity = 'unknown';
  let nearestChunkId: string | null = null;
  let distance: number | null = null;

  {
    const db = new DatabaseSync(dbPath, { allowExtension: true });
    try {
      db.enableLoadExtension(true);
      sqliteVec.load(db);
      sqliteVersion = (db.prepare('SELECT sqlite_version() AS version').get() as { version: string }).version;
      const match = db
        .prepare('SELECT chunk_id FROM smoke_fts WHERE tokens MATCH ? LIMIT 1')
        .get('"备份"') as { chunk_id: string } | undefined;
      reopenFtsMatched = match?.chunk_id === 'smoke-chunk';
      const nearest = db
        .prepare('SELECT chunk_id, distance FROM smoke_vec WHERE embedding MATCH ? AND k = 1')
        .get(toBlob(Float32Array.from([1, 0, 0, 0]))) as
        | { chunk_id: string; distance: number }
        | undefined;
      nearestChunkId = nearest?.chunk_id ?? null;
      distance = nearest ? Number(nearest.distance) : null;
      reopenVectorMatched = nearest?.chunk_id === 'smoke-chunk';
      const row = db.prepare('PRAGMA integrity_check').get() as Record<string, unknown>;
      integrity = String(Object.values(row)[0] ?? 'unknown');
    } finally {
      db.close();
    }
  }

  return {
    ok:
      sqliteVecLoaded &&
      fts5Loaded &&
      ftsMatchedChunkId === 'smoke-chunk' &&
      reopenFtsMatched &&
      reopenVectorMatched &&
      integrity === 'ok',
    node: process.version,
    sqliteVersion,
    databasePath: dbPath,
    fts5: { loaded: fts5Loaded, matchedChunkId: ftsMatchedChunkId },
    sqliteVec: { loaded: sqliteVecLoaded, nearestChunkId, distance },
    reopen: { fts5Matched: reopenFtsMatched, vectorMatched: reopenVectorMatched, integrity },
  };
}
