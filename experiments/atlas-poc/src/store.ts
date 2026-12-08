import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as sqliteVec from 'sqlite-vec';

export type CollectionStatus = 'active' | 'disabled';
export type DocumentStatus = 'active' | 'disabled' | 'deleted';
export type IndexStatus = 'ready' | 'failed';

export interface CollectionRow {
  id: string;
  name: string;
  description: string;
  tags: string[];
  status: CollectionStatus;
  created_at: string;
  updated_at: string;
}

export interface DocumentRow {
  id: string;
  collection_id: string;
  title: string;
  source_path: string;
  content: string;
  content_hash: string;
  content_version: number;
  status: DocumentStatus;
  created_at: string;
  updated_at: string;
}

export interface ChunkRow {
  id: string;
  document_id: string;
  collection_id: string;
  ordinal: number;
  start_offset: number;
  end_offset: number;
  text: string;
  token_text: string;
}

export interface IndexStateRow {
  fingerprint: string;
  provider_id: string;
  model: string;
  dimensions: number;
  chunk_strategy: string;
  status: IndexStatus;
  corpus_version: number;
  built_at: string;
  failure_reason: string | null;
}

interface CollectionDbRow {
  id: string;
  name: string;
  description: string;
  tags: string;
  status: CollectionStatus;
  created_at: string;
  updated_at: string;
}

function now(): string {
  return new Date().toISOString();
}

function toCollection(row: CollectionDbRow): CollectionRow {
  return { ...row, tags: JSON.parse(row.tags) as string[] };
}

/**
 * Single SQLite database owns collections, documents, chunks, the embedding
 * cache, FTS5, and the sqlite-vec virtual tables. WAL mode allows multiple
 * MCP reader processes plus one serialized writer.
 */
export class AtlasStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath, { allowExtension: true });
    this.db.enableLoadExtension(true);
    sqliteVec.load(this.db);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        collection_id TEXT NOT NULL REFERENCES collections(id),
        title TEXT NOT NULL,
        source_path TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        content_version INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        collection_id TEXT NOT NULL REFERENCES collections(id),
        ordinal INTEGER NOT NULL,
        start_offset INTEGER NOT NULL,
        end_offset INTEGER NOT NULL,
        text TEXT NOT NULL,
        token_text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS chunks_collection_idx ON chunks(collection_id);
      CREATE INDEX IF NOT EXISTS chunks_document_idx ON chunks(document_id);
      CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks USING fts5(
        chunk_id UNINDEXED,
        collection_id UNINDEXED,
        tokens,
        tokenize = 'unicode61'
      );
      CREATE TABLE IF NOT EXISTS embedding_cache (
        fingerprint TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        vector BLOB NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (fingerprint, text_hash)
      );
      CREATE TABLE IF NOT EXISTS index_state (
        fingerprint TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        chunk_strategy TEXT NOT NULL,
        status TEXT NOT NULL,
        corpus_version INTEGER NOT NULL,
        built_at TEXT NOT NULL,
        failure_reason TEXT
      );
    `);
    const ensureMeta = this.db.prepare('INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)');
    ensureMeta.run('corpus_version', '0');
    ensureMeta.run('database_id', randomUUID());
  }

  close(): void {
    this.db.close();
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  corpusVersion(): number {
    return Number(this.getMeta('corpus_version') ?? '0');
  }

  bumpCorpusVersion(): number {
    const next = this.corpusVersion() + 1;
    this.setMeta('corpus_version', String(next));
    return next;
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

  upsertCollection(input: {
    id: string;
    name: string;
    description?: string;
    tags?: string[];
    status?: CollectionStatus;
  }): void {
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO collections(id, name, description, tags, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           tags = excluded.tags,
           status = excluded.status,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.id,
        input.name,
        input.description ?? '',
        JSON.stringify(input.tags ?? []),
        input.status ?? 'active',
        timestamp,
        timestamp,
      );
  }

  setCollectionStatus(id: string, status: CollectionStatus): void {
    const result = this.db
      .prepare('UPDATE collections SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now(), id);
    if (Number(result.changes) === 0) throw new Error(`collection not found: ${id}`);
  }

  getCollection(id: string): CollectionRow | null {
    const row = this.db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as
      | CollectionDbRow
      | undefined;
    return row ? toCollection(row) : null;
  }

  listCollections(includeDisabled = false): CollectionRow[] {
    const sql = includeDisabled
      ? 'SELECT * FROM collections ORDER BY name'
      : "SELECT * FROM collections WHERE status = 'active' ORDER BY name";
    return (this.db.prepare(sql).all() as unknown as CollectionDbRow[]).map(toCollection);
  }

  activeCollectionIds(): string[] {
    return (
      this.db
        .prepare("SELECT id FROM collections WHERE status = 'active' ORDER BY id")
        .all() as Array<{ id: string }>
    ).map((row) => row.id);
  }

  upsertDocument(input: {
    id: string;
    collectionId: string;
    title: string;
    sourcePath?: string;
    content: string;
    contentHash: string;
  }): void {
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO documents(id, collection_id, title, source_path, content, content_hash, content_version, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           collection_id = excluded.collection_id,
           title = excluded.title,
           source_path = excluded.source_path,
           content = excluded.content,
           content_hash = excluded.content_hash,
           content_version = documents.content_version + 1,
           status = 'active',
           updated_at = excluded.updated_at`,
      )
      .run(
        input.id,
        input.collectionId,
        input.title,
        input.sourcePath ?? '',
        input.content,
        input.contentHash,
        timestamp,
        timestamp,
      );
  }

  setDocumentStatus(id: string, status: DocumentStatus): void {
    const result = this.db
      .prepare('UPDATE documents SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now(), id);
    if (Number(result.changes) === 0) throw new Error(`document not found: ${id}`);
  }

  getDocument(id: string): DocumentRow | null {
    return (this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as
      | DocumentRow
      | undefined) ?? null;
  }

  getChunk(id: string): ChunkRow | null {
    return (this.db.prepare('SELECT * FROM chunks WHERE id = ?').get(id) as
      | ChunkRow
      | undefined) ?? null;
  }

  chunkIdsForDocument(documentId: string): Array<{ id: string; collection_id: string }> {
    return this.db
      .prepare('SELECT id, collection_id FROM chunks WHERE document_id = ?')
      .all(documentId) as Array<{ id: string; collection_id: string }>;
  }

  insertChunk(chunk: ChunkRow): void {
    this.db
      .prepare(
        `INSERT INTO chunks(id, document_id, collection_id, ordinal, start_offset, end_offset, text, token_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        chunk.id,
        chunk.document_id,
        chunk.collection_id,
        chunk.ordinal,
        chunk.start_offset,
        chunk.end_offset,
        chunk.text,
        chunk.token_text,
      );
    this.db
      .prepare('INSERT INTO fts_chunks(chunk_id, collection_id, tokens) VALUES (?, ?, ?)')
      .run(chunk.id, chunk.collection_id, chunk.token_text);
  }

  removeChunksForDocument(documentId: string): void {
    const rows = this.db
      .prepare('SELECT id FROM chunks WHERE document_id = ?')
      .all(documentId) as Array<{ id: string }>;
    for (const row of rows) {
      this.db.prepare('DELETE FROM fts_chunks WHERE chunk_id = ?').run(row.id);
    }
    this.db.prepare('DELETE FROM chunks WHERE document_id = ?').run(documentId);
  }

  allChunks(): ChunkRow[] {
    return this.db
      .prepare('SELECT * FROM chunks ORDER BY collection_id, document_id, ordinal')
      .all() as unknown as ChunkRow[];
  }

  activeChunks(collectionIds: string[]): ChunkRow[] {
    if (collectionIds.length === 0) return [];
    const placeholders = collectionIds.map(() => '?').join(',');
    return this.db
      .prepare(
        `SELECT c.* FROM chunks c
         JOIN documents d ON d.id = c.document_id
         JOIN collections col ON col.id = c.collection_id
         WHERE col.status = 'active' AND d.status = 'active'
           AND c.collection_id IN (${placeholders})
         ORDER BY c.collection_id, c.document_id, c.ordinal`,
      )
      .all(...collectionIds) as unknown as ChunkRow[];
  }

  countDocuments(collectionId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM documents WHERE collection_id = ? AND status = 'active'",
      )
      .get(collectionId) as { count: number };
    return Number(row.count);
  }

  getIndexState(fingerprint: string): IndexStateRow | null {
    return (this.db.prepare('SELECT * FROM index_state WHERE fingerprint = ?').get(fingerprint) as
      | IndexStateRow
      | undefined) ?? null;
  }

  listIndexStates(): IndexStateRow[] {
    return this.db.prepare('SELECT * FROM index_state ORDER BY fingerprint').all() as unknown as IndexStateRow[];
  }

  setIndexState(state: Omit<IndexStateRow, 'built_at'> & { built_at?: string }): void {
    this.db
      .prepare(
        `INSERT INTO index_state(fingerprint, provider_id, model, dimensions, chunk_strategy, status, corpus_version, built_at, failure_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(fingerprint) DO UPDATE SET
           provider_id = excluded.provider_id,
           model = excluded.model,
           dimensions = excluded.dimensions,
           chunk_strategy = excluded.chunk_strategy,
           status = excluded.status,
           corpus_version = excluded.corpus_version,
           built_at = excluded.built_at,
           failure_reason = excluded.failure_reason`,
      )
      .run(
        state.fingerprint,
        state.provider_id,
        state.model,
        state.dimensions,
        state.chunk_strategy,
        state.status,
        state.corpus_version,
        state.built_at ?? now(),
        state.failure_reason,
      );
  }

  getCachedVector(fingerprint: string, textHash: string): Float32Array | null {
    const row = this.db
      .prepare('SELECT dimensions, vector FROM embedding_cache WHERE fingerprint = ? AND text_hash = ?')
      .get(fingerprint, textHash) as { dimensions: number; vector: Uint8Array } | undefined;
    if (!row) return null;
    return new Float32Array(row.vector.buffer, row.vector.byteOffset, row.dimensions);
  }

  putCachedVector(fingerprint: string, textHash: string, vector: Float32Array): void {
    this.db
      .prepare(
        `INSERT INTO embedding_cache(fingerprint, text_hash, dimensions, vector, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(fingerprint, text_hash) DO UPDATE SET vector = excluded.vector`,
      )
      .run(
        fingerprint,
        textHash,
        vector.length,
        new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength),
        now(),
      );
  }

  integrityCheck(): string {
    const row = this.db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    return row.integrity_check;
  }

  tableExists(name: string): boolean {
    const row = this.db
      .prepare("SELECT name FROM sqlite_master WHERE name = ? AND type IN ('table','view')")
      .get(name) as { name: string } | undefined;
    return Boolean(row);
  }

  dropTable(name: string): void {
    this.db.exec(`DROP TABLE IF EXISTS ${name}`);
  }
}
