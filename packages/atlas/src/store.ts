import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { AtlasError } from './errors.ts';
import {
  SUPPORTED_MEDIA_TYPES,
  UNCATEGORIZED_COLLECTION,
  isUncategorizedCollectionId,
  type SupportedMediaType,
} from './config.ts';
import type { AtlasDatabase } from './db.ts';
import { sha256Hex, embeddingDescriptorSchema, type EmbeddingDescriptor } from './embeddings.ts';
import { compile, obj, str } from '@earendil-works/pi-schema';
import { normalizeText } from './chunker.ts';
import { tokenizeForStorage } from './tokenizer.ts';
import { ftsTableName, vectorTableName } from './tables.ts';

const indexTargetSchema = compile(obj({descriptor:embeddingDescriptorSchema,chunkStrategy:str({minLength:1})}));

export type CollectionStatus = 'active' | 'disabled';
export type DocumentOrigin = 'unknown' | 'upload' | 'paste' | 'create';
export type DocumentStatus = 'active' | 'disabled' | 'deleted';
/** Business outbox / publication receipt, not the native Task lifecycle.
 * dispatched means reserved for native admission, not necessarily running. */
export type JobStatus = 'queued' | 'dispatched' | 'succeeded' | 'failed';

export interface EmbeddingReceipt {
  texts: number;
  chunks: number;
  providerRequests: number;
  textsSent: number;
  cacheHits: number;
  embeddingMs: number;
}
export type DocumentIndexStatus = 'indexed' | 'pending' | 'excluded';

export interface CollectionRecord {
  id: string;
  name: string;
  description: string;
  tags: string[];
  status: CollectionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRecord {
  id: string;
  collectionId: string;
  title: string;
  sourcePath: string;
  origin: DocumentOrigin;
  mediaType: SupportedMediaType;
  content: string;
  normalizedText: string;
  contentHash: string;
  contentVersion: number;
  status: DocumentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersionRecord {
  documentId: string;
  version: number;
  content: string;
  normalizedText: string;
  contentHash: string;
  sourcePath: string;
  origin: DocumentOrigin;
  mediaType: SupportedMediaType;
  createdAt: string;
}

export interface IndexGeneration {
  id: string;
  providerId: string;
  model: string;
  dimensions: number;
  fingerprint: string;
  chunkStrategy: string;
  documentVersions: Record<string, number>;
  corpusVersion: number;
  status: 'ready' | 'failed';
  createdAt: string;
  activatedAt: string;
  failureCode: string | null;
  failureReason: string | null;
}

export interface IndexJob {
  id: string;
  fingerprint: string;
  providerId: string;
  model: string;
  dimensions: number;
  chunkStrategy: string;
  status: JobStatus;
  attempt: number;
  generationId: string | null;
  nativeTaskId: number | null;
  embeddingReceipt: EmbeddingReceipt | null;
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
  failureCode: string | null;
  failureReason: string | null;
}

export interface ChunkRecord {
  generationId: string;
  id: string;
  documentId: string;
  collectionId: string;
  documentVersion: number;
  ordinal: number;
  startOffset: number;
  endOffset: number;
  text: string;
}

export interface IndexableDocument {
  id: string;
  collectionId: string;
  version: number;
  content: string;
}

export interface IndexSnapshot {
  corpusVersion: number;
  documents: IndexableDocument[];
}

export interface PreparedChunk {
  documentId: string;
  collectionId: string;
  documentVersion: number;
  ordinal: number;
  startOffset: number;
  endOffset: number;
  text: string;
  vector: Float32Array;
}

interface CollectionRow {
  id: string;
  name: string;
  description: string;
  tags: string;
  status: CollectionStatus;
  created_at: string;
  updated_at: string;
}

interface DocumentRow {
  id: string;
  collection_id: string;
  title: string;
  source_path: string;
  origin: DocumentOrigin;
  media_type: SupportedMediaType;
  content: string;
  normalized_text: string;
  content_hash: string;
  content_version: number;
  status: DocumentStatus;
  created_at: string;
  updated_at: string;
}

interface DocumentVersionRow {
  document_id: string;
  version: number;
  content: string;
  normalized_text: string;
  content_hash: string;
  source_path: string;
  origin: DocumentOrigin;
  media_type: SupportedMediaType;
  created_at: string;
}

interface GenerationRow {
  id: string;
  provider_id: string;
  model: string;
  dimensions: number;
  fingerprint: string;
  chunk_strategy: string;
  document_versions: string;
  corpus_version: number;
  status: 'ready' | 'failed';
  created_at: string;
  activated_at: string;
  failure_code: string | null;
  failure_reason: string | null;
}

interface JobRow {
  id: string;
  fingerprint: string;
  provider_id: string;
  model: string;
  dimensions: number;
  chunk_strategy: string;
  status: JobStatus;
  attempt: number;
  generation_id: string | null;
  native_task_id: number | null;
  embedding_receipt: string | null;
  created_at: string;
  dispatched_at: string | null;
  finished_at: string | null;
  failure_code: string | null;
  failure_reason: string | null;
}

interface ChunkRow {
  generation_id: string;
  id: string;
  document_id: string;
  collection_id: string;
  document_version: number;
  ordinal: number;
  start_offset: number;
  end_offset: number;
  text: string;
}

function now(): string {
  return new Date().toISOString();
}

function requireText(value: unknown, label: string, maxLength = 200): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AtlasError('INVALID_ARGUMENT', `${label} must be a non-empty string`);
  }
  if (value !== value.trim()) {
    throw new AtlasError('INVALID_ARGUMENT', `${label} must not have leading or trailing whitespace`);
  }
  if (value.length > maxLength) {
    throw new AtlasError('INVALID_ARGUMENT', `${label} is too long`, { maxLength });
  }
  return value;
}

function requireDocumentId(value: string): string {
  return requireText(value, 'document id');
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.some((tag) => typeof tag !== 'string')) throw new Error('invalid tags');
    return parsed;
  } catch {
    throw new AtlasError('DATA_INTEGRITY', 'collection tags are not a string array');
  }
}

function parseDocumentVersions(raw: string): Record<string, number> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('invalid map');
    const result: Record<string, number> = Object.create(null);
    for (const [id, version] of Object.entries(parsed)) {
      if (!Number.isInteger(version) || version < 1) throw new Error('invalid version');
      result[id] = version;
    }
    return result;
  } catch {
    throw new AtlasError('DATA_INTEGRITY', 'index generation document versions are invalid');
  }
}

function toCollection(row: CollectionRow): CollectionRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    tags: parseTags(row.tags),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toDocument(row: DocumentRow): DocumentRecord {
  return {
    id: row.id,
    collectionId: row.collection_id,
    title: row.title,
    sourcePath: row.source_path,
    origin: row.origin,
    mediaType: row.media_type,
    content: row.content,
    normalizedText: row.normalized_text,
    contentHash: row.content_hash,
    contentVersion: Number(row.content_version),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toVersion(row: DocumentVersionRow): DocumentVersionRecord {
  return {
    documentId: row.document_id,
    version: Number(row.version),
    content: row.content,
    normalizedText: row.normalized_text,
    contentHash: row.content_hash,
    sourcePath: row.source_path,
    origin: row.origin,
    mediaType: row.media_type,
    createdAt: row.created_at,
  };
}

function toGeneration(row: GenerationRow): IndexGeneration {
  return {
    id: row.id,
    providerId: row.provider_id,
    model: row.model,
    dimensions: Number(row.dimensions),
    fingerprint: row.fingerprint,
    chunkStrategy: row.chunk_strategy,
    documentVersions: parseDocumentVersions(row.document_versions),
    corpusVersion: Number(row.corpus_version),
    status: row.status,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    failureCode: row.failure_code,
    failureReason: row.failure_reason,
  };
}

function toJob(row: JobRow): IndexJob {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    providerId: row.provider_id,
    model: row.model,
    dimensions: Number(row.dimensions),
    chunkStrategy: row.chunk_strategy,
    status: row.status,
    attempt: Number(row.attempt),
    generationId: row.generation_id,
    nativeTaskId: row.native_task_id,
    embeddingReceipt: row.embedding_receipt ? JSON.parse(row.embedding_receipt) as EmbeddingReceipt : null,
    createdAt: row.created_at,
    dispatchedAt: row.dispatched_at,
    finishedAt: row.finished_at,
    failureCode: row.failure_code,
    failureReason: row.failure_reason,
  };
}

function toChunk(row: ChunkRow): ChunkRecord {
  return {
    generationId: row.generation_id,
    id: row.id,
    documentId: row.document_id,
    collectionId: row.collection_id,
    documentVersion: Number(row.document_version),
    ordinal: Number(row.ordinal),
    startOffset: Number(row.start_offset),
    endOffset: Number(row.end_offset),
    text: row.text,
  };
}

function validateMediaType(value: unknown): SupportedMediaType {
  if (typeof value === 'string' && (SUPPORTED_MEDIA_TYPES as readonly string[]).includes(value)) {
    return value as SupportedMediaType;
  }
  throw new AtlasError('INVALID_ARGUMENT', 'unsupported media type', { allowed: SUPPORTED_MEDIA_TYPES });
}

const DOCUMENT_SELECT = `
  SELECT id, collection_id, title, source_path, origin, media_type, content, normalized_text,
         content_hash, content_version, status, created_at, updated_at
  FROM documents`;

const GENERATION_SELECT = `
  SELECT id, provider_id, model, dimensions, fingerprint, chunk_strategy, document_versions,
         corpus_version, status, created_at, activated_at, failure_code, failure_reason
  FROM index_generations`;

const JOB_SELECT = `
  SELECT id, fingerprint, provider_id, model, dimensions, chunk_strategy, status, attempt,
         generation_id, native_task_id, embedding_receipt, created_at, dispatched_at, finished_at,
         failure_code, failure_reason
  FROM index_requests`;

export interface UpsertDocumentInput {
  id?: string;
  collectionId: string;
  title: string;
  sourcePath?: string;
  origin?: DocumentOrigin;
  mediaType: string;
  content: string;
}

export interface DocumentMutationResult {
  document: DocumentRecord;
  created: boolean;
  contentChanged: boolean;
}

/** Lightweight management list row; never contains source text. */
export interface DocumentSummaryRow {
  id: string;
  collectionId: string;
  title: string;
  sourcePath: string;
  origin: DocumentOrigin;
  mediaType: SupportedMediaType;
  contentVersion: number;
  status: DocumentStatus;
  createdAt: string;
  updatedAt: string;
  collectionStatus: CollectionStatus | null;
}

export interface DocumentPageQuery {
  collectionId?: string;
  includeDeleted: boolean;
  q?: string;
  indexStatus?: DocumentIndexStatus;
  after?: { updatedAt: string; id: string };
  limit: number;
}

/**
 * Persistence for source assets, jobs and derived index generations.
 *
 * All mutation entry points assume the caller owns one `transaction()` scope
 * when several writes must be atomic (for example a document write plus its
 * queued index job). Read methods never mutate accessibility state.
 */
export class AtlasStore {
  readonly database: AtlasDatabase;
  private activeGenerationVersionsCache: { id: string; versions: Record<string, number> } | null = null;

  constructor(database: AtlasDatabase) {
    this.database = database;
    // Filtered pages pin the generation in the same read transaction. No SQL
    // or JSON decoding inside the function and no second copy of the map.
    database.db.function('atlas_indexed_version', { directOnly: true }, (id) => {
      const version = this.activeGenerationVersionsCache?.versions[String(id)];
      return typeof version === 'number' ? version : null;
    });
  }

  get dbPath(): string {
    return this.database.dbPath;
  }

  get dbVersion(): { databaseId: string; schemaVersion: number; sqliteVersion: string } {
    return {
      databaseId: this.database.databaseId(),
      schemaVersion: this.database.schemaVersion(),
      sqliteVersion: this.database.sqliteVersion(),
    };
  }

  integrityCheck(): string {
    return this.database.integrityCheck();
  }

  write<T>(fn: () => T): T {
    return this.database.transaction(fn);
  }

  read<T>(fn: () => T): T {
    return this.database.readTransaction(fn);
  }

  corpusVersion(): number {
    return Number(this.database.getMeta('corpus_version') ?? '0');
  }

  bumpCorpusVersion(): number {
    const next = this.corpusVersion() + 1;
    this.database.setMeta('corpus_version', String(next));
    return next;
  }

  // Collections -----------------------------------------------------------

  createCollection(input: {
    id?: string;
    name: string;
    description?: string;
    tags?: string[];
    status?: CollectionStatus;
  }): CollectionRecord {
    const id = input.id ? requireText(input.id, 'collection id') : randomUUID();
    const name = requireText(input.name, 'collection name');
    if (isUncategorizedCollectionId(id) && (name !== UNCATEGORIZED_COLLECTION.name || input.status === "disabled")) {
      throw new AtlasError('CONFLICT', 'the uncategorized collection name is fixed', { collectionId: id });
    }
    if (!isUncategorizedCollectionId(id) && name === UNCATEGORIZED_COLLECTION.name) {
      throw new AtlasError('CONFLICT', 'the uncategorized collection name is reserved', { name });
    }
    const tags = input.tags ?? [];
    if (tags.some((tag) => typeof tag !== 'string')) {
      throw new AtlasError('INVALID_ARGUMENT', 'collection tags must be strings');
    }
    const timestamp = now();
    try {
      this.database.db
        .prepare(
          `INSERT INTO collections(id, name, description, tags, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, name, input.description ?? '', JSON.stringify(tags), input.status ?? 'active', timestamp, timestamp);
    } catch (error) {
      if (String(error).includes('UNIQUE')) {
        throw new AtlasError('CONFLICT', `collection name already exists: ${name}`, { name });
      }
      throw error;
    }
    return this.requireCollection(id);
  }

  updateCollection(
    id: string,
    patch: { name?: string; description?: string; tags?: string[]; status?: CollectionStatus },
  ): CollectionRecord {
    const existing = this.requireCollection(id);
    const name = patch.name === undefined ? existing.name : requireText(patch.name, 'collection name');
    if (isUncategorizedCollectionId(id)) {
      if (name !== UNCATEGORIZED_COLLECTION.name) {
        throw new AtlasError('CONFLICT', 'the uncategorized collection cannot be renamed', { collectionId: id });
      }
      if (patch.status !== undefined && patch.status !== 'active') {
        throw new AtlasError('CONFLICT', 'the uncategorized collection cannot be disabled', { collectionId: id });
      }
    }
    if (!isUncategorizedCollectionId(id) && name === UNCATEGORIZED_COLLECTION.name) {
      throw new AtlasError('CONFLICT', 'the uncategorized collection name is reserved', { name });
    }
    const description = patch.description ?? existing.description;
    const tags = patch.tags ?? existing.tags;
    if (tags.some((tag) => typeof tag !== 'string')) {
      throw new AtlasError('INVALID_ARGUMENT', 'collection tags must be strings');
    }
    const status = patch.status ?? existing.status;
    if (status !== 'active' && status !== 'disabled') {
      throw new AtlasError('INVALID_ARGUMENT', 'invalid collection status');
    }
    try {
      this.database.db
        .prepare(
          `UPDATE collections SET name = ?, description = ?, tags = ?, status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(name, description, JSON.stringify(tags), status, now(), id);
    } catch (error) {
      if (String(error).includes('UNIQUE')) {
        throw new AtlasError('CONFLICT', `collection name already exists: ${name}`, { name });
      }
      throw error;
    }
    if (status !== existing.status) this.bumpCorpusVersion();
    return this.requireCollection(id);
  }

  setCollectionStatus(id: string, status: CollectionStatus): CollectionRecord {
    if (status !== 'active' && status !== 'disabled') {
      throw new AtlasError('INVALID_ARGUMENT', 'invalid collection status');
    }
    const existing = this.requireCollection(id);
    if (isUncategorizedCollectionId(id) && status !== 'active') {
      throw new AtlasError('CONFLICT', 'the uncategorized collection cannot be disabled', { collectionId: id });
    }
    if (existing.status === status) return existing;
    this.database.db
      .prepare('UPDATE collections SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, now(), id);
    this.bumpCorpusVersion();
    return this.requireCollection(id);
  }

  deleteCollection(id: string): void {
    this.requireCollection(id);
    if (isUncategorizedCollectionId(id)) {
      throw new AtlasError('CONFLICT', 'the uncategorized collection cannot be deleted', { collectionId: id });
    }
    const count = this.countDocuments(id);
    const live = this.database.db
      .prepare("SELECT COUNT(*) AS count FROM documents WHERE collection_id = ? AND status != 'deleted'")
      .get(id) as { count: number };
    if (Number(live.count) > 0) {
      throw new AtlasError('CONFLICT', 'collection still contains documents; delete or move them first', {
        collectionId: id,
        documentCount: count,
      });
    }
    // Tombstones carry no source content; remove them with the collection.
    this.database.db.prepare("DELETE FROM documents WHERE collection_id = ? AND status = 'deleted'").run(id);
    this.database.db.prepare('DELETE FROM collections WHERE id = ?').run(id);
    this.bumpCorpusVersion();
  }

  getCollection(id: string): CollectionRecord | null {
    const row = this.database.db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as
      | CollectionRow
      | undefined;
    return row ? toCollection(row) : null;
  }

  requireCollection(id: string): CollectionRecord {
    const collection = this.getCollection(requireText(id, 'collection id'));
    if (!collection) throw new AtlasError('NOT_FOUND', 'collection not found', { collectionId: id });
    return collection;
  }

  /**
   * Idempotently create the management-only uncategorized collection.
   *
   * The stable id makes concurrent imports land in one collection without a
   * second lookup key. A user collection that already owns the reserved name
   * is not adopted or renamed; the conflict is surfaced instead.
   */
  ensureUncategorizedCollection(): CollectionRecord {
    const timestamp = now();
    const existing = this.getCollection(UNCATEGORIZED_COLLECTION.id);
    if (!existing) {
      try {
        this.database.db
          .prepare(
            `INSERT INTO collections(id, name, description, tags, status, created_at, updated_at)
             VALUES (?, ?, '', '[]', 'active', ?, ?)`,
          )
          .run(UNCATEGORIZED_COLLECTION.id, UNCATEGORIZED_COLLECTION.name, timestamp, timestamp);
      } catch (error) {
        if (String(error).includes('UNIQUE')) {
          throw new AtlasError('CONFLICT', 'the uncategorized collection name is already in use', {
            collectionId: UNCATEGORIZED_COLLECTION.id,
          });
        }
        throw error;
      }
    }
    const collection = this.requireCollection(UNCATEGORIZED_COLLECTION.id);
    if (collection.name !== UNCATEGORIZED_COLLECTION.name) {
      throw new AtlasError('DATA_INTEGRITY', 'the uncategorized collection has an unexpected name', {
        collectionId: collection.id,
      });
    }
    if (collection.status !== 'active') {
      throw new AtlasError('DATA_INTEGRITY', 'the uncategorized collection is unexpectedly disabled');
    }
    return collection;
  }

  listCollections(includeDisabled = false): CollectionRecord[] {
    const sql = includeDisabled
      ? 'SELECT * FROM collections ORDER BY name, id'
      : "SELECT * FROM collections WHERE status = 'active' ORDER BY name, id";
    return (this.database.db.prepare(sql).all() as unknown as CollectionRow[]).map(toCollection);
  }

  activeCollectionIds(): string[] {
    return (
      this.database.db
        .prepare("SELECT id FROM collections WHERE status = 'active' ORDER BY id")
        .all() as Array<{ id: string }>
    ).map((row) => row.id);
  }

  countDocuments(collectionId: string, status?: DocumentStatus): number {
    const sql = status
      ? 'SELECT COUNT(*) AS count FROM documents WHERE collection_id = ? AND status = ?'
      : 'SELECT COUNT(*) AS count FROM documents WHERE collection_id = ?';
    const args = status ? [collectionId, status] : [collectionId];
    const row = this.database.db.prepare(sql).get(...args) as { count: number };
    return Number(row.count);
  }

  // Documents -------------------------------------------------------------

  upsertDocument(input: UpsertDocumentInput): DocumentMutationResult {
    const collection = this.requireCollection(input.collectionId);
    if (collection.status !== 'active') {
      throw new AtlasError('CONFLICT', 'cannot import into a disabled collection', {
        collectionId: collection.id,
      });
    }
    const mediaType = validateMediaType(input.mediaType);
    const title = requireText(input.title, 'document title');
    const sourcePath = input.sourcePath ?? '';
    const content = typeof input.content === 'string' ? input.content : '';
    if (typeof input.content !== 'string') {
      throw new AtlasError('INVALID_ARGUMENT', 'document content must be a string');
    }
    const contentHash = sha256Hex(content);
    const id = input.id !== undefined ? requireDocumentId(input.id) : randomUUID();
    const existing = input.id !== undefined ? this.getDocument(id) : null;
    const timestamp = now();
    const origin = input.origin ?? existing?.origin ?? "unknown";
    if (!["unknown", "upload", "paste", "create"].includes(origin)) throw new AtlasError("INVALID_ARGUMENT", "invalid document origin");

    if (!existing) {
      this.database.db
        .prepare(
          `INSERT INTO documents(id, collection_id, title, source_path, origin, media_type, content, normalized_text,
             content_hash, content_version, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)`,
        )
        .run(id, collection.id, title, sourcePath, origin, mediaType, content, normalizeText(content), contentHash, timestamp, timestamp);
      this.insertVersion(id, 1, content, sourcePath, mediaType, timestamp, origin);
      this.bumpCorpusVersion();
      return { document: this.getDocument(id)!, created: true, contentChanged: true };
    }

    if (existing.status === 'deleted') {
      const version = existing.contentVersion + 1;
      this.database.db
        .prepare(
          `UPDATE documents SET collection_id = ?, title = ?, source_path = ?, origin = ?, media_type = ?, content = ?,
             normalized_text = ?, content_hash = ?, content_version = ?, status = 'active', updated_at = ?
           WHERE id = ?`,
        )
        .run(collection.id, title, sourcePath, origin, mediaType, content, normalizeText(content), contentHash, version, timestamp, id);
      this.insertVersion(id, version, content, sourcePath, mediaType, timestamp, origin);
      this.bumpCorpusVersion();
      return { document: this.getDocument(id)!, created: false, contentChanged: true };
    }

    if (origin !== existing.origin) throw new AtlasError("CONFLICT", "document origin cannot change; create a new document id");
    const contentChanged = existing.contentHash !== contentHash;
    const version = contentChanged ? existing.contentVersion + 1 : existing.contentVersion;
    if (existing.collectionId !== collection.id) {
      throw new AtlasError('CONFLICT', 'document already belongs to another collection; create a new document id', {
        documentId: id,
        currentCollectionId: existing.collectionId,
      });
    }
    this.database.db
      .prepare(
        `UPDATE documents SET title = ?, source_path = ?, media_type = ?, content = ?, normalized_text = ?,
           content_hash = ?, content_version = ?, status = 'active', updated_at = ?
         WHERE id = ?`,
      )
      .run(title, sourcePath, mediaType, content, normalizeText(content), contentHash, version, timestamp, id);
    if (contentChanged) this.insertVersion(id, version, content, sourcePath, mediaType, timestamp, origin);
    this.bumpCorpusVersion();
    return { document: this.getDocument(id)!, created: false, contentChanged };
  }

  updateDocument(
    id: string,
    patch: { title?: string; sourcePath?: string; mediaType?: string; content?: string },
  ): DocumentMutationResult {
    const existing = this.getDocument(requireDocumentId(id));
    if (!existing || existing.status === 'deleted') {
      throw new AtlasError('NOT_FOUND', 'document not found', { documentId: id });
    }
    if (patch.content !== undefined && typeof patch.content !== 'string') {
      throw new AtlasError('INVALID_ARGUMENT', 'document content must be a string');
    }
    const title = patch.title === undefined ? existing.title : requireText(patch.title, 'document title');
    const sourcePath = patch.sourcePath ?? existing.sourcePath;
    const mediaType = patch.mediaType === undefined ? existing.mediaType : validateMediaType(patch.mediaType);
    const content = patch.content ?? existing.content;
    const contentHash = sha256Hex(content);
    const contentChanged = contentHash !== existing.contentHash;
    const version = contentChanged ? existing.contentVersion + 1 : existing.contentVersion;
    const timestamp = now();
    this.database.db
      .prepare(
        `UPDATE documents SET title = ?, source_path = ?, media_type = ?, content = ?, normalized_text = ?,
           content_hash = ?, content_version = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(title, sourcePath, mediaType, content, normalizeText(content), contentHash, version, timestamp, existing.id);
    if (contentChanged) this.insertVersion(existing.id, version, content, sourcePath, mediaType, timestamp, existing.origin);
    this.bumpCorpusVersion();
    return { document: this.getDocument(existing.id)!, created: false, contentChanged };
  }

  private insertVersion(
    documentId: string,
    version: number,
    content: string,
    sourcePath: string,
    mediaType: SupportedMediaType,
    createdAt: string,
    origin: DocumentOrigin,
  ): void {
    this.database.db
      .prepare(
        `INSERT INTO document_versions(document_id, version, content, normalized_text, content_hash,
           source_path, media_type, created_at, origin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(documentId, version, content, normalizeText(content), sha256Hex(content), sourcePath, mediaType, createdAt, origin);
  }

  setDocumentStatus(id: string, status: 'active' | 'disabled'): DocumentRecord {
    if (status !== 'active' && status !== 'disabled') {
      throw new AtlasError('INVALID_ARGUMENT', 'invalid document status');
    }
    const existing = this.getDocument(requireDocumentId(id));
    if (!existing || existing.status === 'deleted') {
      throw new AtlasError('NOT_FOUND', 'document not found', { documentId: id });
    }
    if (existing.status !== status) {
      this.database.db.prepare('UPDATE documents SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
      this.bumpCorpusVersion();
    }
    return this.getDocument(id)!;
  }

  /** Soft-delete and purge source content; derived rows are filtered by status and replaced by the next generation. */
  deleteDocument(id: string): DocumentRecord {
    const existing = this.getDocument(requireDocumentId(id));
    if (!existing || existing.status === 'deleted') {
      throw new AtlasError('NOT_FOUND', 'document not found', { documentId: id });
    }
    const timestamp = now();
    this.database.db
      .prepare(
        `UPDATE documents SET status = 'deleted', content = '', normalized_text = '', content_hash = '',
           updated_at = ? WHERE id = ?`,
      )
      .run(timestamp, id);
    this.database.db.prepare('DELETE FROM document_versions WHERE document_id = ?').run(id);
    this.bumpCorpusVersion();
    return this.getDocument(id)!;
  }

  getDocument(id: string): DocumentRecord | null {
    const row = this.database.db.prepare(`${DOCUMENT_SELECT} WHERE id = ?`).get(id) as
      | DocumentRow
      | undefined;
    return row ? toDocument(row) : null;
  }

  getActiveDocument(id: string): DocumentRecord | null {
    const document = this.getDocument(id);
    if (!document || document.status !== 'active') return null;
    const collection = this.getCollection(document.collectionId);
    if (!collection || collection.status !== 'active') return null;
    return document;
  }

  listDocuments(options: { collectionId?: string; includeDeleted?: boolean } = {}): DocumentRecord[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (options.collectionId) {
      clauses.push('collection_id = ?');
      args.push(options.collectionId);
    }
    if (!options.includeDeleted) clauses.push("status != 'deleted'");
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
    return (
      this.database.db.prepare(`${DOCUMENT_SELECT}${where} ORDER BY collection_id, id`).all(...args) as unknown as DocumentRow[]
    ).map(toDocument);
  }

  /**
   * One keyset page of lightweight document summaries ordered by
   * (updated_at DESC, id DESC). Never selects content or normalized_text and
   * never uses OFFSET. Only status filters need to resolve membership before LIMIT.
   */
  listDocumentSummaryRows(query: DocumentPageQuery): DocumentSummaryRow[] {
    const clauses: string[] = [];
    const args: Array<string | number> = [];
    if (query.collectionId) {
      clauses.push('d.collection_id = ?');
      args.push(query.collectionId);
    }
    if (query.after) {
      clauses.push('(d.updated_at, d.id) < (?, ?)');
      args.push(query.after.updatedAt, query.after.id);
    }
    if (query.indexStatus === 'indexed' || query.indexStatus === 'pending') {
      const generation = this.activeGenerationVersions();
      if (!generation && query.indexStatus === 'indexed') return [];
      if (generation) {
        // Probe IDs from the page index. Only later revisions can supersede
        // a published version. The history primary key covers this set.
        const indexed = `(atlas_indexed_version(d.id) IS NOT NULL AND d.id NOT IN (
          SELECT document_id FROM document_versions
          WHERE version > 1 AND version > atlas_indexed_version(document_id)
        ))`;
        clauses.push(query.indexStatus === 'indexed' ? indexed : `NOT ${indexed}`);
      }
      clauses.push("d.status = 'active' AND c.status = 'active'");
    } else if (query.indexStatus === 'excluded') {
      clauses.push("(d.status != 'active' OR c.status IS NULL OR c.status != 'active')");
    }
    if (!query.includeDeleted) clauses.push("d.status != 'deleted'");
    if (query.q) {
      clauses.push('instr(lower(d.title), lower(?)) > 0');
      args.push(query.q);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
    args.push(query.limit);
    // A status-only index would sort every active row before applying LIMIT.
    const pageIndex = query.collectionId ? 'documents_collection_page_all_idx'
      : query.includeDeleted ? 'documents_page_all_idx' : 'documents_page_live_idx';
    const rows = this.database.db
      .prepare(
        `SELECT d.id, d.collection_id, d.title, d.source_path, d.origin, d.media_type,
                d.content_version, d.status, d.created_at, d.updated_at,
                c.status AS collection_status
         FROM documents d INDEXED BY ${pageIndex}
         LEFT JOIN collections c ON c.id = d.collection_id
         ${where}
         ORDER BY d.updated_at DESC, d.id DESC
         LIMIT ?`,
      )
      .all(...args) as Array<{
        id: string;
        collection_id: string;
        title: string;
        source_path: string;
        origin: DocumentOrigin;
        media_type: SupportedMediaType;
        content_version: number;
        status: DocumentStatus;
        created_at: string;
        updated_at: string;
        collection_status: CollectionStatus | null;
      }>;
    return rows.map((row) => ({
      id: row.id,
      collectionId: row.collection_id,
      title: row.title,
      sourcePath: row.source_path,
      origin: row.origin,
      mediaType: row.media_type,
      contentVersion: Number(row.content_version),
      status: row.status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      collectionStatus: row.collection_status,
    }));
  }

  /** Active generation id plus its parsed version map, parsed once per process generation. */
  activeGenerationVersions(): { id: string; versions: Record<string, number> } | null {
    const id = this.database.getMeta('active_generation');
    if (!id) return null;
    if (this.activeGenerationVersionsCache?.id === id) return this.activeGenerationVersionsCache;
    const row = this.database.db
      .prepare('SELECT document_versions FROM index_generations WHERE id = ?')
      .get(id) as { document_versions: string } | undefined;
    if (!row) return null;
    const versions = parseDocumentVersions(row.document_versions);
    this.activeGenerationVersionsCache = { id, versions };
    return this.activeGenerationVersionsCache;
  }

  documentVersions(documentId: string): DocumentVersionRecord[] {
    return (
      this.database.db
        .prepare('SELECT * FROM document_versions WHERE document_id = ? ORDER BY version')
        .all(documentId) as unknown as DocumentVersionRow[]
    ).map(toVersion);
  }

  getDocumentVersion(documentId: string, version: number): DocumentVersionRecord | null {
    const row = this.database.db
      .prepare('SELECT * FROM document_versions WHERE document_id = ? AND version = ?')
      .get(documentId, version) as DocumentVersionRow | undefined;
    return row ? toVersion(row) : null;
  }

  // Index generations -----------------------------------------------------

  getActiveGeneration(): IndexGeneration | null {
    const id = this.database.getMeta('active_generation');
    if (!id) return null;
    return this.getGeneration(id);
  }

  getGeneration(id: string): IndexGeneration | null {
    const row = this.database.db.prepare(`${GENERATION_SELECT} WHERE id = ?`).get(id) as
      | GenerationRow
      | undefined;
    return row ? toGeneration(row) : null;
  }

  listGenerations(): IndexGeneration[] {
    return (this.database.db.prepare(`${GENERATION_SELECT} ORDER BY created_at, id`).all() as unknown as GenerationRow[]).map(
      toGeneration,
    );
  }

  indexableDocuments(): IndexableDocument[] {
    return (
      this.database.db
        .prepare(
          `SELECT d.id, d.collection_id, d.content_version, d.content
           FROM documents d
           JOIN collections c ON c.id = d.collection_id
           WHERE d.status = 'active' AND c.status = 'active'
           ORDER BY d.id`,
        )
        .all() as Array<{ id: string; collection_id: string; content_version: number; content: string }>
    ).map((row) => ({
      id: row.id,
      collectionId: row.collection_id,
      version: Number(row.content_version),
      content: row.content,
    }));
  }

  snapshotForIndex(): IndexSnapshot {
    return { corpusVersion: this.corpusVersion(), documents: this.indexableDocuments() };
  }

  /**
   * Atomically publish a complete generation.
   *
   * The previous ready generation remains active until every chunk, FTS row
   * and vector is written. Commit re-checks the native task linkage, provider identity
   * and source document versions, so a stale or concurrently edited snapshot
   * is rejected instead of overwriting newer data.
   */
  commitGeneration(input: {
    jobId: string;
    attempt: number;
    nativeTaskId: number;
    embedding: EmbeddingReceipt;
    descriptor: EmbeddingDescriptor;
    chunkStrategy: string;
    snapshot: IndexSnapshot;
    chunks: PreparedChunk[];
    now?: string;
  }): IndexGeneration {
    const committedAt = input.now ?? now();
    return this.write(() => {
      const job = this.getJob(input.jobId);
      if (!job || job.attempt !== input.attempt || job.status !== 'dispatched' ||
          job.nativeTaskId !== input.nativeTaskId) {
        throw new AtlasError('INDEX_REQUEST_SUPERSEDED', 'index publication intent no longer belongs to this native task', {
          jobId: input.jobId,
        });
      }
      const descriptor = input.descriptor;
      const target = this.getIndexTarget();
      if (!target || target.descriptor.fingerprint !== descriptor.fingerprint || target.chunkStrategy !== input.chunkStrategy) {
        throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'index target changed before publication');
      }
      if (
        job.fingerprint !== descriptor.fingerprint ||
        job.providerId !== descriptor.id ||
        job.model !== descriptor.model ||
        job.dimensions !== descriptor.dimensions ||
        job.chunkStrategy !== input.chunkStrategy
      ) {
        throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'job identity does not match the active provider', {
          jobFingerprint: job.fingerprint,
          providerFingerprint: descriptor.fingerprint,
        });
      }

      const snapshotVersions = new Map(input.snapshot.documents.map((document) => [document.id, document.version]));
      const snapshotMeta = new Map(input.snapshot.documents.map((document) => [document.id, document]));
      const currentDocuments = this.indexableDocuments();
      const currentVersions = new Map(currentDocuments.map((document) => [document.id, document.version]));
      const snapshotContents = new Map(input.snapshot.documents.map((document) => [document.id, document.content]));
      if (snapshotVersions.size !== currentVersions.size) {
        throw new AtlasError('SOURCE_CHANGED', 'document set changed while indexing', {
          snapshotDocuments: snapshotVersions.size,
          currentDocuments: currentVersions.size,
        });
      }
      for (const [id, version] of snapshotVersions) {
        if (currentVersions.get(id) !== version) {
          throw new AtlasError('SOURCE_CHANGED', 'document version changed while indexing', {
            documentId: id,
            indexedVersion: version,
            currentVersion: currentVersions.get(id) ?? null,
          });
        }
      }

      for (const chunk of input.chunks) {
        const content = snapshotContents.get(chunk.documentId);
        const sourceMeta = snapshotMeta.get(chunk.documentId);
        if (content === undefined || !sourceMeta || sourceMeta.collectionId !== chunk.collectionId) {
          throw new AtlasError('DATA_INTEGRITY', 'chunk refers to a document outside the index snapshot', {
            documentId: chunk.documentId,
          });
        }
        if (
          chunk.startOffset < 0 ||
          chunk.endOffset < chunk.startOffset ||
          chunk.endOffset > content.length ||
          content.slice(chunk.startOffset, chunk.endOffset) !== chunk.text
        ) {
          throw new AtlasError('DATA_INTEGRITY', 'chunk offsets do not address the original document content', {
            documentId: chunk.documentId,
            ordinal: chunk.ordinal,
          });
        }
        if (chunk.vector.length !== descriptor.dimensions) {
          throw new AtlasError('EMBEDDING_FAILED', 'chunk vector dimensions do not match the provider', {
            expected: descriptor.dimensions,
            received: chunk.vector.length,
          });
        }
      }

      const generationId = randomUUID();
      this.database.db
        .prepare(
          `INSERT INTO index_generations(id, provider_id, model, dimensions, fingerprint, chunk_strategy,
             document_versions, corpus_version, status, created_at, activated_at, failure_code, failure_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, NULL, NULL)`,
        )
        .run(
          generationId,
          descriptor.id,
          descriptor.model,
          descriptor.dimensions,
          descriptor.fingerprint,
          input.chunkStrategy,
          JSON.stringify(Object.fromEntries(snapshotVersions)),
          input.snapshot.corpusVersion,
          committedAt,
          committedAt,
        );

      const ftsTable = ftsTableName(generationId);
      const vectorTable = vectorTableName(generationId);
      this.database.db.exec(
        `CREATE VIRTUAL TABLE ${ftsTable} USING fts5(
           chunk_id UNINDEXED, collection_id UNINDEXED, tokens, tokenize = 'unicode61'
         )`,
      );
      this.database.db.exec(
        `CREATE VIRTUAL TABLE ${vectorTable} USING vec0(
           chunk_id TEXT PRIMARY KEY,
           collection_id TEXT partition key,
           embedding FLOAT[${descriptor.dimensions}]
         )`,
      );

      const insertChunk = this.database.db.prepare(
        `INSERT INTO chunks(generation_id, id, document_id, collection_id, document_version, ordinal,
           start_offset, end_offset, text, token_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertFts = this.database.db.prepare(
        `INSERT INTO ${ftsTable}(chunk_id, collection_id, tokens) VALUES (?, ?, ?)`,
      );
      const insertVector = this.database.db.prepare(
        `INSERT INTO ${vectorTable}(chunk_id, collection_id, embedding) VALUES (?, ?, ?)`,
      );
      for (const chunk of input.chunks) {
        const chunkId = `${chunk.documentId}#v${chunk.documentVersion}#c${chunk.ordinal}`;
        const tokenText = tokenizeForStorage(chunk.text);
        insertChunk.run(
          generationId,
          chunkId,
          chunk.documentId,
          chunk.collectionId,
          chunk.documentVersion,
          chunk.ordinal,
          chunk.startOffset,
          chunk.endOffset,
          chunk.text,
          tokenText,
        );
        insertFts.run(chunkId, chunk.collectionId, tokenText);
        insertVector.run(
          chunkId,
          chunk.collectionId,
          new Uint8Array(chunk.vector.buffer, chunk.vector.byteOffset, chunk.vector.byteLength),
        );
      }

      const previousId = this.database.getMeta('active_generation');
      this.database.setMeta('active_generation', generationId);
      const stale = this.database.db
        .prepare('SELECT id FROM index_generations WHERE id != ?')
        .all(generationId) as Array<{ id: string }>;
      for (const generation of stale) {
        this.database.db.exec(`DROP TABLE IF EXISTS ${ftsTableName(generation.id)}`);
        this.database.db.exec(`DROP TABLE IF EXISTS ${vectorTableName(generation.id)}`);
      }
      this.database.db.prepare('DELETE FROM index_generations WHERE id != ?').run(generationId);
      this.database.db
        .prepare(
          `UPDATE index_requests SET status = 'succeeded', generation_id = ?, finished_at = ?,
             failure_code = NULL, failure_reason = NULL, embedding_receipt = ?
           WHERE id = ? AND status = 'dispatched' AND attempt = ? AND native_task_id = ?`,
        )
        .run(generationId, committedAt, JSON.stringify(input.embedding), input.jobId, input.attempt, input.nativeTaskId);
      // Record which generation replaced which, without retaining derived rows.
      if (previousId && previousId !== generationId) {
        this.database.setMeta('last_replaced_generation', previousId);
      }
      return this.getGeneration(generationId)!;
    });
  }

  getChunk(generationId: string, chunkId: string): ChunkRecord | null {
    const row = this.database.db
      .prepare('SELECT * FROM chunks WHERE generation_id = ? AND id = ?')
      .get(generationId, chunkId) as ChunkRow | undefined;
    return row ? toChunk(row) : null;
  }

  countChunks(generationId: string): number {
    const row = this.database.db
      .prepare('SELECT COUNT(*) AS count FROM chunks WHERE generation_id = ?')
      .get(generationId) as { count: number };
    return Number(row.count);
  }

  ftsQuery(
    generationId: string,
    expression: string,
    collectionIds: string[],
    limit: number,
  ): Array<{ chunkId: string; score: number }> {
    if (collectionIds.length === 0 || limit <= 0) return [];
    const table = ftsTableName(generationId);
    const placeholders = collectionIds.map(() => '?').join(',');
    const rows = this.database.db
      .prepare(
        `SELECT ${table}.chunk_id, bm25(${table}) AS rank
         FROM ${table}
         JOIN chunks ch ON ch.generation_id = ? AND ch.id = ${table}.chunk_id
         JOIN documents d ON d.id = ch.document_id AND d.collection_id = ch.collection_id
         JOIN collections c ON c.id = d.collection_id
         WHERE tokens MATCH ? AND ch.collection_id IN (${placeholders})
           AND d.status = 'active' AND c.status = 'active' AND d.content_version = ch.document_version
         ORDER BY rank LIMIT ?`,
      )
      .all(generationId, expression, ...collectionIds, limit) as Array<{ chunk_id: string; rank: number }>;
    return rows.map((row) => ({ chunkId: row.chunk_id, score: Number(row.rank) }));
  }

  vectorQuery(
    generation: IndexGeneration,
    queryVector: Float32Array,
    collectionIds: string[],
    limit: number,
  ): Array<{ chunkId: string; distance: number }> {
    if (collectionIds.length === 0 || limit <= 0) return [];
    if (queryVector.length !== generation.dimensions) {
      throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'query vector dimensions do not match the index generation', {
        expected: generation.dimensions,
        received: queryVector.length,
      });
    }
    const table = vectorTableName(generation.id);
    const statement = this.database.db.prepare(
      `SELECT chunk_id, distance FROM ${table}
       WHERE embedding MATCH ? AND k = ? AND collection_id = ?
         AND chunk_id IN (
           SELECT ch.id FROM chunks ch
           JOIN documents d ON d.id = ch.document_id AND d.collection_id = ch.collection_id
           JOIN collections c ON c.id = d.collection_id
           WHERE ch.generation_id = ? AND ch.collection_id = ?
             AND d.status = 'active' AND c.status = 'active' AND d.content_version = ch.document_version
         )`,
    );
    const hits: Array<{ chunkId: string; distance: number }> = [];
    for (const collectionId of collectionIds) {
      const rows = statement.all(
        new Uint8Array(queryVector.buffer, queryVector.byteOffset, queryVector.byteLength),
        limit,
        collectionId,
        generation.id,
        collectionId,
      ) as Array<{ chunk_id: string; distance: number }>;
      for (const row of rows) hits.push({ chunkId: row.chunk_id, distance: Number(row.distance) });
    }
    const best = new Map<string, { chunkId: string; distance: number }>();
    for (const hit of hits) {
      const existing = best.get(hit.chunkId);
      if (!existing || hit.distance < existing.distance) best.set(hit.chunkId, hit);
    }
    return [...best.values()]
      .sort((left, right) => left.distance - right.distance || left.chunkId.localeCompare(right.chunkId))
      .slice(0, limit);
  }

  hasStaleDocuments(generation: IndexGeneration): boolean {
    const current = this.indexableDocuments();
    if (current.length !== Object.keys(generation.documentVersions).length) return true;
    return current.some((document) => generation.documentVersions[document.id] !== document.version);
  }

  // Index target is business intent, not execution state. Only explicit rebuild
  // can change an established target; other writers enqueue for that target.
  getIndexTarget(): { descriptor: EmbeddingDescriptor; chunkStrategy: string } | null {
    const raw = this.database.getMeta('index_target');
    if (!raw) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch {
      throw new AtlasError('DATA_INTEGRITY', 'invalid persisted index target');
    }
    if (!indexTargetSchema.check(parsed)) throw new AtlasError('DATA_INTEGRITY', 'invalid persisted index target');
    return parsed;
  }

  setIndexTarget(descriptor: EmbeddingDescriptor, chunkStrategy: string): void {
    if (!indexTargetSchema.check({descriptor,chunkStrategy})) {
      throw new AtlasError('INVALID_ARGUMENT', 'invalid index target');
    }
    const previous = this.getIndexTarget();
    if (previous?.descriptor.fingerprint === descriptor.fingerprint && previous.chunkStrategy === chunkStrategy) return;
    this.database.setMeta('index_target', JSON.stringify({ descriptor, chunkStrategy }));
    // Fencing uses job identity and terminal state, including A -> B -> A.
    // An obsolete invocation must never revive a superseded job.
    this.database.db.prepare(
      `UPDATE index_requests SET status='failed', failure_code='INDEX_TARGET_SUPERSEDED',
        failure_reason='index target changed', finished_at=?
        WHERE status IN ('queued','dispatched')`
    ).run(now());
  }

  // Index jobs ------------------------------------------------------------

  /**
   * Insert a queued job for this provider. The partial unique index keeps at
   * most one queued job per fingerprint. No transaction is opened here so a
   * caller can atomically pair a document mutation with its job.
   */
  enqueueJob(descriptor: EmbeddingDescriptor, chunkStrategy: string): { job: IndexJob; created: boolean } {
    const target = this.getIndexTarget();
    if (!target) this.setIndexTarget(descriptor, chunkStrategy);
    else if (target.descriptor.fingerprint !== descriptor.fingerprint || target.chunkStrategy !== chunkStrategy) {
      throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'index job does not match the requested target');
    }
    const timestamp = now();
    const result = this.database.db
      .prepare(
        `INSERT OR IGNORE INTO index_requests(id, fingerprint, provider_id, model, dimensions, chunk_strategy,
           status, attempt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', 1, ?)`,
      )
      .run(
        randomUUID(),
        descriptor.fingerprint,
        descriptor.id,
        descriptor.model,
        descriptor.dimensions,
        chunkStrategy,
        timestamp,
      );
    const created = Number(result.changes) > 0;
    const job = this.database.db
      .prepare(`${JOB_SELECT} WHERE fingerprint = ? AND status = 'queued'`)
      .get(descriptor.fingerprint) as JobRow | undefined;
    if (!job) throw new AtlasError('DATA_INTEGRITY', 'queued index job could not be read back');
    return { job: toJob(job), created };
  }

  /** Freeze the outbox entry while the OS-owned driver mutex is held.
   * This is business delivery state, never a runnable task or a lease. */
  nextDispatch(fingerprint: string): IndexJob | null {
    return this.write(() => {
      if (this.getIndexTarget()?.descriptor.fingerprint !== fingerprint) return null;
      const frozen = this.database.db.prepare(`${JOB_SELECT} WHERE status='dispatched'`).get() as JobRow | undefined;
      if (frozen) {
        if (frozen.fingerprint !== fingerprint) throw new AtlasError('DATA_INTEGRITY', 'dispatched request has wrong target');
        return toJob(frozen);
      }
      const row = this.database.db.prepare(`${JOB_SELECT} WHERE status='queued' AND fingerprint=? ORDER BY created_at,id LIMIT 1`).get(fingerprint) as JobRow | undefined;
      if (!row) return null;
      this.database.db.prepare("UPDATE index_requests SET status='dispatched', dispatched_at=? WHERE id=?").run(now(),row.id);
      return this.getJob(row.id)!;
    });
  }

  /** Idempotent linkage from the native task to its business request. */
  bindNativeTask(jobId: string, attempt: number, nativeTaskId: number): IndexJob {
    return this.write(() => {
      const job = this.getJob(jobId);
      if (!job || job.attempt !== attempt || job.status === 'queued' ||
          (job.nativeTaskId !== null && job.nativeTaskId !== nativeTaskId)) {
        throw new AtlasError('INDEX_REQUEST_SUPERSEDED', 'native task no longer owns this request', {jobId});
      }
      if (job.nativeTaskId === null) {
        this.database.db.prepare('UPDATE index_requests SET native_task_id=? WHERE id=?').run(nativeTaskId,jobId);
      }
      return this.getJob(jobId)!;
    });
  }

  getJob(id: string): IndexJob | null {
    const row = this.database.db.prepare(`${JOB_SELECT} WHERE id = ?`).get(id) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  listJobs(options: { status?: JobStatus; limit?: number } = {}): IndexJob[] {
    const args: Array<string | number> = [];
    let where = '';
    if (options.status) {
      where = ' WHERE status = ?';
      args.push(options.status);
    }
    args.push(options.limit ?? 50);
    return (
      this.database.db
        .prepare(`${JOB_SELECT}${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(...args) as unknown as JobRow[]
    ).map(toJob);
  }

  /** A business rejection receipt. Stale attempts cannot reject successors. */
  rejectRequest(jobId: string, attempt: number, nativeTaskId: number, code: string, reason: string): IndexJob | null {
    const result = this.database.db.prepare(
      `UPDATE index_requests SET status='failed', native_task_id=?, failure_code=?, failure_reason=?, finished_at=?
       WHERE id=? AND attempt=? AND status='dispatched' AND (native_task_id IS NULL OR native_task_id=?)`
    ).run(nativeTaskId,code,reason,now(),jobId,attempt,nativeTaskId);
    return Number(result.changes) ? this.getJob(jobId) : null;
  }

  retryJob(jobId: string): IndexJob {
    return this.write(() => {
      const job = this.getJob(jobId);
      if (!job) throw new AtlasError('NOT_FOUND', 'index job not found', { jobId });
      if (job.failureCode === 'INDEX_TARGET_SUPERSEDED' ||
          this.getIndexTarget()?.descriptor.fingerprint !== job.fingerprint) {
        throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'superseded job cannot be retried; request an explicit rebuild');
      }
      if (job.status === 'queued' || job.status === 'dispatched') return job;
      if (job.status === 'succeeded') {
        throw new AtlasError('CONFLICT', 'a succeeded index job cannot be retried', { jobId });
      }
      const queued = this.database.db
        .prepare(`${JOB_SELECT} WHERE fingerprint = ? AND status = 'queued'`)
        .get(job.fingerprint) as JobRow | undefined;
      if (queued) return toJob(queued);
      this.database.db
        .prepare(
          `UPDATE index_requests SET status = 'queued', attempt = attempt + 1, native_task_id = NULL,
             dispatched_at = NULL, finished_at = NULL, embedding_receipt = NULL,
             failure_code = NULL, failure_reason = NULL, generation_id = NULL
           WHERE id = ? AND status = 'failed'`,
        )
        .run(jobId);
      return this.getJob(jobId)!;
    });
  }

  // Reporting -------------------------------------------------------------

  databaseSizeBytes(): number {
    try {
      return fs.statSync(this.dbPath).size;
    } catch {
      return 0;
    }
  }

  /** Full diagnostic snapshot. `integrityCheck` is expensive; callers should
   * use `statusSnapshot()` for frequent status reads. */
  stats() {
    return this.statsPayload(this.integrityCheck());
  }

  /** Lightweight status snapshot without a synchronous integrity check. */
  statusSnapshot() {
    return this.statsPayload(null);
  }

  private statsPayload(integrity: string | null) {
    const count = (sql: string, ...args: string[]): number =>
      Number((this.database.db.prepare(sql).get(...args) as { count: number }).count);
    const generation = this.getActiveGeneration();
    // Polling must not read all original document bodies or reload the generation
    // JSON for every document. Count only active source/version metadata.
    const active = this.database.db.prepare(
      "SELECT d.id, d.content_version FROM documents d JOIN collections c ON c.id=d.collection_id WHERE d.status='active' AND c.status='active'",
    ).all() as unknown as Array<{ id: string; content_version: number }>;
    const indexed = generation ? active.filter(document => generation.documentVersions[document.id] === document.content_version).length : 0;
    const pending = active.length - indexed;
    return {
      database: {
        ...this.dbVersion,
        sizeBytes: this.databaseSizeBytes(),
        integrity,
      },
      corpusVersion: this.corpusVersion(),
      indexTarget: this.getIndexTarget(),
      collections: {
        total: count('SELECT COUNT(*) AS count FROM collections'),
        active: count("SELECT COUNT(*) AS count FROM collections WHERE status = 'active'"),
        disabled: count("SELECT COUNT(*) AS count FROM collections WHERE status = 'disabled'"),
      },
      documents: {
        active: count("SELECT COUNT(*) AS count FROM documents WHERE status = 'active'"),
        disabled: count("SELECT COUNT(*) AS count FROM documents WHERE status = 'disabled'"),
        deleted: count("SELECT COUNT(*) AS count FROM documents WHERE status = 'deleted'"),
        pending,
        indexed,
      },
      activeGeneration: generation
        ? {
            id: generation.id,
            fingerprint: generation.fingerprint,
            model: generation.model,
            dimensions: generation.dimensions,
            chunkStrategy: generation.chunkStrategy,
            corpusVersion: generation.corpusVersion,
            createdAt: generation.activatedAt,
            chunks: this.countChunks(generation.id),
            stale: this.hasStaleDocuments(generation),
          }
        : null,
      jobs: {
        queued: count("SELECT COUNT(*) AS count FROM index_requests WHERE status = 'queued'"),
        dispatched: count("SELECT COUNT(*) AS count FROM index_requests WHERE status = 'dispatched'"),
        succeeded: count("SELECT COUNT(*) AS count FROM index_requests WHERE status = 'succeeded'"),
        failed: count("SELECT COUNT(*) AS count FROM index_requests WHERE status = 'failed'"),
      },
    };
  }

  documentIndexStatus(document: DocumentRecord): DocumentIndexStatus {
    if (document.status !== 'active') return 'excluded';
    const collection = this.getCollection(document.collectionId);
    if (!collection || collection.status !== 'active') return 'excluded';
    const generation = this.getActiveGeneration();
    if (!generation) return 'pending';
    return generation.documentVersions[document.id] === document.contentVersion ? 'indexed' : 'pending';
  }

  collectionStats(collectionId: string): {
    collection: CollectionRecord;
    documents: { active: number; disabled: number; deleted: number };
    index: { indexed: number; pending: number; chunks: number };
  } {
    const collection = this.requireCollection(collectionId);
    const generation = this.getActiveGeneration();
    let chunks = 0;
    if (generation) {
      const row = this.database.db
        .prepare('SELECT COUNT(*) AS count FROM chunks WHERE generation_id = ? AND collection_id = ?')
        .get(generation.id, collectionId) as { count: number };
      chunks = Number(row.count);
    }
    const documents = this.listDocuments({ collectionId, includeDeleted: true });
    return {
      collection,
      documents: {
        active: documents.filter((document) => document.status === 'active').length,
        disabled: documents.filter((document) => document.status === 'disabled').length,
        deleted: documents.filter((document) => document.status === 'deleted').length,
      },
      index: {
        indexed: documents.filter((document) => this.documentIndexStatus(document) === 'indexed').length,
        pending: documents.filter((document) => this.documentIndexStatus(document) === 'pending').length,
        chunks,
      },
    };
  }
}
