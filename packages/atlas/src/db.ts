import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as sqliteVec from 'sqlite-vec';
import { ftsTableName } from './tables.ts';
import { AtlasError } from './errors.ts';

/** 'ATLS' identifies an Atlas database independently of its file name. */
export const ATLAS_APPLICATION_ID = 0x41544c53;
export const ATLAS_SCHEMA_VERSION = 5;

const MIGRATIONS: Array<{ version: number; apply: (db: DatabaseSync) => void }> = [
  {
    version: 1,
    apply: (db) => {
      db.exec(`
        CREATE TABLE meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE schema_migrations (
          version INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
        CREATE TABLE collections (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE documents (
          id TEXT PRIMARY KEY,
          collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE RESTRICT,
          title TEXT NOT NULL,
          source_path TEXT NOT NULL DEFAULT '',
          media_type TEXT NOT NULL CHECK (media_type IN ('text/markdown', 'text/plain')),
          content TEXT NOT NULL,
          normalized_text TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          content_version INTEGER NOT NULL CHECK (content_version >= 1),
          status TEXT NOT NULL CHECK (status IN ('active', 'disabled', 'deleted')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX documents_collection_idx ON documents(collection_id);
        CREATE INDEX documents_status_idx ON documents(status);
        CREATE TABLE document_versions (
          document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          version INTEGER NOT NULL,
          content TEXT NOT NULL,
          normalized_text TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          source_path TEXT NOT NULL,
          media_type TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (document_id, version)
        );
        CREATE TABLE index_generations (
          id TEXT PRIMARY KEY,
          provider_id TEXT NOT NULL,
          model TEXT NOT NULL,
          dimensions INTEGER NOT NULL,
          fingerprint TEXT NOT NULL,
          chunk_strategy TEXT NOT NULL,
          document_versions TEXT NOT NULL,
          corpus_version INTEGER NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('ready', 'failed')),
          created_at TEXT NOT NULL,
          activated_at TEXT NOT NULL,
          failure_code TEXT,
          failure_reason TEXT
        );
        CREATE INDEX index_generations_fingerprint_idx ON index_generations(fingerprint);
        CREATE TABLE chunks (
          generation_id TEXT NOT NULL REFERENCES index_generations(id) ON DELETE CASCADE,
          id TEXT NOT NULL,
          document_id TEXT NOT NULL,
          collection_id TEXT NOT NULL,
          document_version INTEGER NOT NULL,
          ordinal INTEGER NOT NULL,
          start_offset INTEGER NOT NULL CHECK (start_offset >= 0),
          end_offset INTEGER NOT NULL CHECK (end_offset >= start_offset),
          text TEXT NOT NULL,
          token_text TEXT NOT NULL,
          PRIMARY KEY (generation_id, id)
        );
        CREATE INDEX chunks_document_idx ON chunks(generation_id, document_id);
        CREATE INDEX chunks_collection_idx ON chunks(generation_id, collection_id);
        CREATE TABLE embedding_cache (
          fingerprint TEXT NOT NULL,
          text_hash TEXT NOT NULL,
          dimensions INTEGER NOT NULL,
          vector BLOB NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (fingerprint, text_hash)
        );
        CREATE TABLE index_jobs (
          id TEXT PRIMARY KEY,
          fingerprint TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          model TEXT NOT NULL,
          dimensions INTEGER NOT NULL,
          chunk_strategy TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
          attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
          generation_id TEXT REFERENCES index_generations(id) ON DELETE SET NULL,
          claimed_by TEXT,
          claim_expires_at TEXT,
          created_at TEXT NOT NULL,
          started_at TEXT,
          finished_at TEXT,
          failure_code TEXT,
          failure_reason TEXT
        );
        CREATE UNIQUE INDEX index_jobs_queued_fingerprint_idx
          ON index_jobs(fingerprint) WHERE status = 'queued';
        CREATE INDEX index_jobs_status_idx ON index_jobs(status, created_at);
      `);
    },
  },
  {
    version: 2,
    apply: (db) => {
      // Retire the candidate lease scheduler. Preserve source assets, the
      // active generation and historical receipts; a legacy in-flight claim
      // cannot be recovered by a different runtime and must be retried.
      db.exec(`
        CREATE TABLE index_requests (
          id TEXT PRIMARY KEY,
          fingerprint TEXT NOT NULL,
          provider_id TEXT NOT NULL,
          model TEXT NOT NULL,
          dimensions INTEGER NOT NULL,
          chunk_strategy TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued','dispatched','succeeded','failed')),
          attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
          generation_id TEXT REFERENCES index_generations(id) ON DELETE SET NULL,
          native_task_id INTEGER,
          created_at TEXT NOT NULL,
          dispatched_at TEXT,
          finished_at TEXT,
          failure_code TEXT,
          failure_reason TEXT,
          embedding_receipt TEXT
        );
        INSERT INTO index_requests(id,fingerprint,provider_id,model,dimensions,chunk_strategy,status,attempt,
          generation_id,created_at,finished_at,failure_code,failure_reason)
        SELECT id,fingerprint,provider_id,model,dimensions,chunk_strategy,
          CASE WHEN status='running' THEN 'failed'
               WHEN status='queued' AND fingerprint IS NOT json_extract((SELECT value FROM meta WHERE key='index_target'),'$.descriptor.fingerprint') THEN 'failed'
               ELSE status END,
          attempt,generation_id,created_at,
          CASE WHEN status='running' OR (status='queued' AND fingerprint IS NOT json_extract((SELECT value FROM meta WHERE key='index_target'),'$.descriptor.fingerprint'))
               THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE finished_at END,
          CASE WHEN status='running' THEN 'INTERRUPTED'
               WHEN status='queued' AND fingerprint IS NOT json_extract((SELECT value FROM meta WHERE key='index_target'),'$.descriptor.fingerprint') THEN 'INDEX_TARGET_SUPERSEDED'
               ELSE failure_code END,
          CASE WHEN status='running' THEN 'legacy execution retired; explicit retry required'
               WHEN status='queued' AND fingerprint IS NOT json_extract((SELECT value FROM meta WHERE key='index_target'),'$.descriptor.fingerprint') THEN 'request has no current index target; request explicit rebuild'
               ELSE failure_reason END
        FROM index_jobs;
        DROP TABLE index_jobs;
        CREATE UNIQUE INDEX index_requests_queued_idx ON index_requests(fingerprint) WHERE status='queued';
        CREATE UNIQUE INDEX index_requests_dispatched_idx ON index_requests(status) WHERE status='dispatched';
        CREATE INDEX index_requests_status_idx ON index_requests(status,created_at);
      `);
    },
  },
  {
    version: 3,
    apply: (db) => {
      // Legacy assets have no trustworthy upload/paste/create attribution.
      // Preserve them without guessing, and keep provenance with the source.
      db.exec("ALTER TABLE documents ADD COLUMN origin TEXT NOT NULL DEFAULT 'unknown' CHECK (origin IN ('unknown','upload','paste','create'))");
      db.exec("ALTER TABLE document_versions ADD COLUMN origin TEXT NOT NULL DEFAULT 'unknown' CHECK (origin IN ('unknown','upload','paste','create'))");
    },
  },
  {
    version: 4,
    apply: (db) => {
      // Management lists use keyset pagination ordered by (updated_at, id).
      // Partial live indexes keep the default non-deleted listing index-only
      // for the keyset predicate; the all-document indexes cover tombstones.
      db.exec(`
        CREATE INDEX documents_page_live_idx ON documents(updated_at DESC, id DESC)
          WHERE status != 'deleted';
        CREATE INDEX documents_page_all_idx ON documents(updated_at DESC, id DESC);
        CREATE INDEX documents_collection_page_all_idx
          ON documents(collection_id, updated_at DESC, id DESC);
      `);
    },
  },
  {
    version: 5,
    apply: (db) => {
      // A v4 publication already has exactly one live FTS/vec pair. Adopt it
      // in place, including the old collection of a subsequently moved source.
      db.exec(`
        ALTER TABLE index_requests ADD COLUMN rebuild INTEGER NOT NULL DEFAULT 0;
        CREATE UNIQUE INDEX chunks_live_id ON chunks(id);
        CREATE INDEX chunks_live_collection ON chunks(collection_id);
        CREATE INDEX documents_index_scan ON documents(collection_id, id, content_version) WHERE status='active';
        CREATE VIEW index_sources AS
          SELECT d.id, d.collection_id, d.content_version
          FROM documents d INDEXED BY documents_index_scan JOIN collections c ON c.id=d.collection_id
          WHERE d.status='active' AND c.status='active';
        CREATE TABLE indexed_sources (
          id TEXT PRIMARY KEY, collection_id TEXT NOT NULL, content_version INTEGER NOT NULL,
          generation_id TEXT NOT NULL REFERENCES index_generations(id)
        );
        CREATE INDEX indexed_sources_collection ON indexed_sources(collection_id);
        CREATE INDEX indexed_sources_generation ON indexed_sources(generation_id);
        INSERT INTO meta SELECT 'index_storage',value FROM meta WHERE key='active_generation';
        INSERT INTO indexed_sources
          SELECT v.key, coalesce(ch.collection_id,d.collection_id,''), v.value, g.id
          FROM index_generations g, json_each(g.document_versions) v
          LEFT JOIN documents d ON d.id=v.key
          LEFT JOIN chunks ch ON ch.id=v.key || '#v' || v.value || '#c0'
          WHERE g.id=(SELECT value FROM meta WHERE key='active_generation');
        CREATE TABLE index_fts_rows (id INTEGER PRIMARY KEY, collection_id TEXT NOT NULL);
        CREATE INDEX index_fts_collection ON index_fts_rows(collection_id);
        CREATE TABLE index_builds (
          request_id TEXT PRIMARY KEY REFERENCES index_requests(id) ON DELETE CASCADE,
          progress TEXT NOT NULL
        );
        CREATE TABLE index_stage (
          request_id TEXT NOT NULL REFERENCES index_builds(request_id) ON DELETE CASCADE,
          id TEXT NOT NULL, document_id TEXT NOT NULL, collection_id TEXT NOT NULL,
          document_version INTEGER NOT NULL, ordinal INTEGER NOT NULL, start_offset INTEGER NOT NULL,
          end_offset INTEGER NOT NULL, text TEXT NOT NULL, token_text TEXT NOT NULL, text_hash TEXT NOT NULL,
          PRIMARY KEY(request_id,id)
        );
        CREATE TRIGGER index_build_cleanup AFTER UPDATE OF status ON index_requests
          WHEN NEW.status IN ('failed','succeeded')
          BEGIN DELETE FROM index_builds WHERE request_id=NEW.id; END;
      `);
      const storage = db.prepare("SELECT value FROM meta WHERE key='index_storage'").get();
      if (storage) {
        db.exec(`INSERT INTO index_fts_rows SELECT rowid,collection_id FROM ${ftsTableName(String(storage.value))}`);
      }
    },
  },
];

// Concurrent cold opens may race on SQLite's lock upgrade for journal_mode.
// SQLite can return SQLITE_BUSY immediately there despite busy_timeout.
// Wait on the ordinary writer lock, then retry only the WAL transition.
function enableWal(db: DatabaseSync) {
  try {
    db.exec('PRAGMA journal_mode = WAL');
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    db.exec('BEGIN IMMEDIATE; COMMIT');
    db.exec('PRAGMA journal_mode = WAL');
  }
}

function readPragmaNumber(db: DatabaseSync, name: 'user_version' | 'application_id'): number {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
  return Number(row?.[name] ?? 0);
}

function countUserTables(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'")
    .get() as { count: number };
  return Number(row.count);
}

export interface AtlasDatabaseOptions {
  dbPath: string;
}

/**
 * A single SQLite database owns source assets, tasks and derived index data.
 *
 * WAL mode supports multiple read-mostly processes plus serialized management
 * writers. Schema migrations and database identity are enforced before any
 * business operation; an unknown or newer schema is rejected rather than
 * mutated.
 */
export class AtlasDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(options: AtlasDatabaseOptions) {
    this.dbPath = path.resolve(options.dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath, { allowExtension: true });
    try {
      this.db.enableLoadExtension(true);
      sqliteVec.load(this.db);
      this.db.enableLoadExtension(false);
      this.db.exec('PRAGMA busy_timeout = 5000');
      enableWal(this.db);
      this.db.exec('PRAGMA foreign_keys = ON');
      this.db.exec('PRAGMA synchronous = NORMAL');
      this.transaction(() => {
        this.migrate();
        this.ensureIdentity();
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private migrate(): void {
    const userVersion = readPragmaNumber(this.db, 'user_version');
    const applicationId = readPragmaNumber(this.db, 'application_id');

    if (userVersion > ATLAS_SCHEMA_VERSION) {
      throw new AtlasError('UNSUPPORTED_SCHEMA_VERSION', 'database schema is newer than this Atlas build', {
        databaseVersion: userVersion,
        supportedVersion: ATLAS_SCHEMA_VERSION,
      });
    }
    if (userVersion === 0 && countUserTables(this.db) > 0) {
      throw new AtlasError(
        'UNSUPPORTED_SCHEMA_VERSION',
        'database has tables but no Atlas schema version; refusing to adopt an unknown database',
      );
    }
    if (applicationId !== 0 && applicationId !== ATLAS_APPLICATION_ID) {
      throw new AtlasError('DATABASE_IDENTITY_MISMATCH', 'database application id is not Atlas', {
        applicationId,
        expectedApplicationId: ATLAS_APPLICATION_ID,
      });
    }
    if (userVersion >= 1 && applicationId === 0) {
      throw new AtlasError('DATABASE_IDENTITY_MISMATCH', 'versioned database is missing the Atlas application id');
    }

    for (const migration of MIGRATIONS) {
      if (migration.version <= userVersion) continue;
      migration.apply(this.db);
      this.db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        migration.version,
        new Date().toISOString(),
      );
      this.db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(
        'schema_applied_at',
        new Date().toISOString(),
      );
      this.db.exec(`PRAGMA user_version = ${migration.version}`);
      this.db.exec(`PRAGMA application_id = ${ATLAS_APPLICATION_ID}`);
    }

    if (readPragmaNumber(this.db, 'user_version') !== ATLAS_SCHEMA_VERSION) {
      throw new AtlasError('UNSUPPORTED_SCHEMA_VERSION', 'database did not reach the required schema version', {
        databaseVersion: readPragmaNumber(this.db, 'user_version'),
        supportedVersion: ATLAS_SCHEMA_VERSION,
      });
    }
  }

  private ensureIdentity(): void {
    const insert = this.db.prepare('INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)');
    insert.run('database_id', randomUUID());
    insert.run('corpus_version', '0');
    insert.run('created_at', new Date().toISOString());
    if (!this.getMeta('database_id')) {
      throw new AtlasError('DATABASE_IDENTITY_MISMATCH', 'database identity is missing');
    }
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }

  databaseId(): string {
    const value = this.getMeta('database_id');
    if (!value) throw new AtlasError('DATABASE_IDENTITY_MISMATCH', 'database identity is missing');
    return value;
  }

  schemaVersion(): number {
    return readPragmaNumber(this.db, 'user_version');
  }

  sqliteVersion(): string {
    const row = this.db.prepare('SELECT sqlite_version() AS version').get() as { version: string };
    return row.version;
  }

  integrityCheck(): string {
    const row = this.db.prepare('PRAGMA integrity_check').get() as Record<string, unknown>;
    return String(Object.values(row)[0] ?? 'unknown');
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  readTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
