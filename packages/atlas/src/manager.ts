import { createHash } from 'node:crypto';
import { CHUNK_STRATEGY, DOCUMENT_PAGE_LIMITS } from './config.ts';
import { AtlasError } from './errors.ts';
import type { EmbeddingDescriptor, EmbeddingProvider, EmbeddingProviderStats } from './embeddings.ts';
import type {
  CollectionRecord,
  CollectionStatus,
  DocumentMutationResult,
  DocumentRecord,
  DocumentVersionRecord,
  DocumentIndexStatus,
  DocumentOrigin,
  IndexGeneration,
  IndexJob,
  EmbeddingReceipt,
} from './store.ts';
import type { AtlasStore } from './store.ts';

export interface DocumentImportInput {
  id?: string;
  collectionId: string;
  title: string;
  sourcePath?: string;
  origin?: DocumentOrigin;
  mediaType: string;
  content: string;
}

export interface DocumentMutationOutcome {
  document: DocumentRecord;
  created: boolean;
  contentChanged: boolean;
  job: IndexJob | null;
}

/** Management list shape. Deliberately excludes content and normalizedText. */
export interface DocumentSummary {
  id: string;
  collectionId: string;
  title: string;
  sourcePath: string;
  origin: DocumentOrigin;
  mediaType: DocumentRecord['mediaType'];
  contentVersion: number;
  status: DocumentRecord['status'];
  createdAt: string;
  updatedAt: string;
  indexStatus: DocumentIndexStatus;
}

export interface DocumentVersionSummary {
  version: number;
  contentHash: string;
  sourcePath: string;
  origin: DocumentOrigin;
  mediaType: DocumentRecord['mediaType'];
  createdAt: string;
  chars: number;
}

export interface DocumentDetail {
  document: DocumentRecord;
  indexStatus: DocumentIndexStatus;
  versions: DocumentVersionSummary[];
}

export interface DocumentListQuery {
  collectionId?: string;
  includeDeleted?: boolean;
  q?: string;
  indexStatus?: DocumentIndexStatus;
  limit?: number;
  cursor?: string;
}

export interface DocumentPage {
  items: DocumentSummary[];
  nextCursor: string | null;
}

interface DocumentCursorPayload {
  v: 1;
  s: 'updated_desc';
  u: string;
  i: string;
  f: string;
}

const DOCUMENT_CURSOR_MAX_CHARS = 1024;
const DOCUMENT_INDEX_STATUSES: readonly DocumentIndexStatus[] = ['indexed', 'pending', 'excluded'];

function documentListFilterDigest(query: {
  collectionId?: string;
  includeDeleted: boolean;
  q?: string;
  indexStatus?: DocumentIndexStatus;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        collectionId: query.collectionId ?? null,
        includeDeleted: query.includeDeleted,
        q: query.q ?? null,
        indexStatus: query.indexStatus ?? null,
        sort: 'updated_at_desc',
      }),
    )
    .digest('base64url');
}

function encodeDocumentCursor(
  row: { updatedAt: string; id: string },
  filterDigest: string,
): string {
  const payload: DocumentCursorPayload = {
    v: 1,
    s: 'updated_desc',
    u: row.updatedAt,
    i: row.id,
    f: filterDigest,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeDocumentCursor(raw: string, expectedDigest: string): { updatedAt: string; id: string } {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > DOCUMENT_CURSOR_MAX_CHARS ||
    !/^[A-Za-z0-9_-]+$/.test(raw)
  ) {
    throw new AtlasError('INVALID_ARGUMENT', 'invalid document list cursor');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new AtlasError('INVALID_ARGUMENT', 'invalid document list cursor');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AtlasError('INVALID_ARGUMENT', 'invalid document list cursor');
  }
  const payload = parsed as Record<string, unknown>;
  if (
    Object.keys(payload).length !== 5 ||
    payload.v !== 1 ||
    payload.s !== 'updated_desc' ||
    typeof payload.u !== 'string' ||
    payload.u.length === 0 ||
    typeof payload.i !== 'string' ||
    payload.i.length === 0 ||
    typeof payload.f !== 'string' ||
    payload.f !== expectedDigest
  ) {
    throw new AtlasError('INVALID_ARGUMENT', 'invalid document list cursor');
  }
  return { updatedAt: payload.u, id: payload.i };
}

export interface PublicationResult {
  job: IndexJob;
  generation: IndexGeneration;
  embedding: EmbeddingReceipt;
}

export interface JobRunResult extends PublicationResult {
  nativeTask: NativeTaskView;
}

export interface NativeTaskView {
  id: number;
  status: string;
  outcome: string | null;
  abortRequested: boolean;
  restarts: number;
}

/**
 * Management write API. Every source mutation and its queued index job share
 * one SQLite write transaction; embedding happens later, outside any write
 * transaction, inside a native Durable task.
 */
export class AtlasManager {
  private readonly store: AtlasStore;
  private readonly provider: EmbeddingProvider | null;

  constructor(store: AtlasStore, provider: EmbeddingProvider | null) {
    this.store = store;
    this.provider = provider;
  }

  get providerDescriptor(): EmbeddingDescriptor | null {
    return this.provider?.descriptor ?? null;
  }

  get providerStats(): EmbeddingProviderStats | null {
    return this.provider?.stats ?? null;
  }

  private requireProvider(): EmbeddingProvider {
    if (!this.provider) {
      throw new AtlasError(
        'EMBEDDING_NOT_CONFIGURED',
        'indexing requires an explicitly configured embedding provider',
      );
    }
    return this.provider;
  }

  private enqueueInCurrentTransaction(): IndexJob | null {
    const target = this.store.getIndexTarget();
    if (target) return this.store.enqueueJob(target.descriptor, target.chunkStrategy).job;
    if (!this.provider) return null;
    return this.store.enqueueJob(this.provider.descriptor, CHUNK_STRATEGY.id).job;
  }

  // Collections -----------------------------------------------------------

  /** Idempotent management bootstrap; safe to call on every startup. */
  ensureUncategorizedCollection(): CollectionRecord {
    return this.store.write(() => this.store.ensureUncategorizedCollection());
  }

  createCollection(input: {
    id?: string;
    name: string;
    description?: string;
    tags?: string[];
    status?: CollectionStatus;
  }): CollectionRecord {
    return this.store.write(() => this.store.createCollection(input));
  }

  updateCollection(
    id: string,
    patch: { name?: string; description?: string; tags?: string[]; status?: CollectionStatus },
  ): CollectionRecord {
    return this.store.write(() => {
      const before = this.store.requireCollection(id).status;
      const result = this.store.updateCollection(id, patch);
      if (before !== result.status) this.enqueueInCurrentTransaction();
      return result;
    });
  }

  setCollectionStatus(id: string, status: CollectionStatus): CollectionRecord {
    return this.store.write(() => {
      const before = this.store.requireCollection(id).status;
      const result = this.store.setCollectionStatus(id, status);
      if (before !== result.status) this.enqueueInCurrentTransaction();
      return result;
    });
  }

  disableCollection(id: string): CollectionRecord {
    return this.setCollectionStatus(id, 'disabled');
  }

  enableCollection(id: string): CollectionRecord {
    return this.setCollectionStatus(id, 'active');
  }

  deleteCollection(id: string): void {
    this.store.write(() => {
      this.store.deleteCollection(id);
      this.enqueueInCurrentTransaction();
    });
  }

  // Documents -------------------------------------------------------------

  importDocument(input: DocumentImportInput): DocumentMutationOutcome {
    return this.store.write(() => {
      const previous = input.id ? this.store.getDocument(input.id) : null;
      const result: DocumentMutationResult = this.store.upsertDocument(input);
      // Reactivation also changes the set of indexable documents.
      const changed = result.contentChanged || previous?.status === 'disabled';
      const job = changed ? this.enqueueInCurrentTransaction() : null;
      return { ...result, job };
    });
  }

  editDocument(
    id: string,
    patch: { title?: string; sourcePath?: string; mediaType?: string; content?: string },
    options: { expectedVersion?: number } = {},
  ): DocumentMutationOutcome {
    return this.store.write(() => {
      if (options.expectedVersion !== undefined) {
        // The read and the write share this transaction: a concurrent source
        // version cannot slip between the optimistic check and the update.
        const current = this.store.getDocument(id);
        if (!current || current.status === 'deleted') {
          throw new AtlasError('NOT_FOUND', 'document not found', { documentId: id });
        }
        if (current.contentVersion !== options.expectedVersion) {
          throw new AtlasError('SOURCE_CHANGED', 'document version changed; reload before editing', {
            documentId: id,
            expectedVersion: options.expectedVersion,
            currentVersion: current.contentVersion,
          });
        }
      }
      const result = this.store.updateDocument(id, patch);
      const job = result.contentChanged ? this.enqueueInCurrentTransaction() : null;
      return { ...result, job };
    });
  }

  disableDocument(id: string): DocumentMutationOutcome {
    return this.store.write(() => {
      const document = this.store.setDocumentStatus(id, 'disabled');
      return { document, created: false, contentChanged: false, job: this.enqueueInCurrentTransaction() };
    });
  }

  enableDocument(id: string): DocumentMutationOutcome {
    return this.store.write(() => {
      const document = this.store.setDocumentStatus(id, 'active');
      return { document, created: false, contentChanged: false, job: this.enqueueInCurrentTransaction() };
    });
  }

  deleteDocument(id: string): DocumentMutationOutcome {
    return this.store.write(() => {
      const document = this.store.deleteDocument(id);
      return { document, created: false, contentChanged: true, job: this.enqueueInCurrentTransaction() };
    });
  }

  /**
   * Cursor-paginated lightweight management list.
   *
   * Results are ordered by (updatedAt DESC, id DESC) with an opaque cursor
   * bound to the active filters. Lists never select source content, never use
   * OFFSET, and compute index status from one active-generation map rather
   * than querying each document. `nextCursor: null` is the explicit end.
   */
  listDocumentSummaries(options: DocumentListQuery = {}): DocumentPage {
    return this.store.read(() => {
      const collectionId = options.collectionId;
      if (collectionId !== undefined && (typeof collectionId !== 'string' || !collectionId || collectionId.length > 200)) {
        throw new AtlasError('INVALID_ARGUMENT', 'collectionId must be a non-empty string');
      }
      const includeDeleted = options.includeDeleted ?? false;
      if (typeof includeDeleted !== 'boolean') {
        throw new AtlasError('INVALID_ARGUMENT', 'includeDeleted must be a boolean');
      }
      let q = options.q;
      if (q !== undefined) {
        if (typeof q !== 'string') throw new AtlasError('INVALID_ARGUMENT', 'q must be a string');
        q = q.trim();
        if (q.length > DOCUMENT_PAGE_LIMITS.maxQueryChars) {
          throw new AtlasError('INVALID_ARGUMENT', 'q is too long');
        }
        if (!q) q = undefined;
      }
      const indexStatus = options.indexStatus;
      if (indexStatus !== undefined && !DOCUMENT_INDEX_STATUSES.includes(indexStatus)) {
        throw new AtlasError('INVALID_ARGUMENT', 'indexStatus must be indexed, pending or excluded');
      }
      const limit = options.limit ?? DOCUMENT_PAGE_LIMITS.defaultLimit;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > DOCUMENT_PAGE_LIMITS.maxLimit) {
        throw new AtlasError('INVALID_ARGUMENT', 'limit is out of range');
      }
      const filterDigest = documentListFilterDigest({ collectionId, includeDeleted, q, indexStatus });
      let after = options.cursor === undefined
        ? undefined
        : decodeDocumentCursor(options.cursor, filterDigest);
      const generation = this.store.activeGenerationVersions();
      const statusScope = indexStatus === 'excluded' ? 'excluded' : indexStatus ? 'active' : undefined;
      const items: DocumentSummary[] = [];
      let hasMore = false;
      while (items.length < limit + 1) {
        const remaining = limit + 1 - items.length;
        const fetchLimit = indexStatus ? Math.max(remaining, 500) : remaining;
        const rows = this.store.listDocumentSummaryRows({
          collectionId,
          includeDeleted,
          q,
          after,
          limit: fetchLimit,
          statusScope,
        });
        if (rows.length === 0) break;
        for (const row of rows) {
          let rowStatus: DocumentIndexStatus;
          if (row.status !== 'active' || row.collectionStatus !== 'active') rowStatus = 'excluded';
          else if (!generation) rowStatus = 'pending';
          else rowStatus = generation.versions[row.id] === row.contentVersion ? 'indexed' : 'pending';
          if (indexStatus && rowStatus !== indexStatus) continue;
          items.push({
            id: row.id,
            collectionId: row.collectionId,
            title: row.title,
            sourcePath: row.sourcePath,
            origin: row.origin,
            mediaType: row.mediaType,
            contentVersion: row.contentVersion,
            status: row.status,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            indexStatus: rowStatus,
          });
          if (items.length > limit) {
            hasMore = true;
            break;
          }
        }
        if (hasMore) break;
        if (rows.length < fetchLimit) break;
        const lastRow = rows[rows.length - 1];
        after = { updatedAt: lastRow.updatedAt, id: lastRow.id };
      }
      if (items.length > limit) items.length = limit;
      const last = items[items.length - 1];
      return {
        items,
        nextCursor: hasMore && last ? encodeDocumentCursor(last, filterDigest) : null,
      };
    });
  }

  /**
   * On-demand management detail. Disabled sources remain readable here, but
   * tombstones are rejected: deletion is not a recoverable archive.
   */
  documentDetail(id: string): DocumentDetail {
    return this.store.read(() => {
      const document = this.store.getDocument(id);
      if (!document || document.status === 'deleted') {
        throw new AtlasError('NOT_FOUND', 'document not found', { documentId: id });
      }
      return {
        document,
        indexStatus: this.store.documentIndexStatus(document),
        versions: this.store.documentVersions(id).map((version) => ({
          version: version.version,
          contentHash: version.contentHash,
          sourcePath: version.sourcePath,
          origin: version.origin,
          mediaType: version.mediaType,
          createdAt: version.createdAt,
          chars: version.content.length,
        })),
      };
    });
  }

  documentVersion(id: string, version: number): DocumentVersionRecord {
    return this.store.read(() => {
      const document = this.store.getDocument(id);
      if (!document || document.status === 'deleted') {
        throw new AtlasError('NOT_FOUND', 'document not found', { documentId: id });
      }
      const record = this.store.getDocumentVersion(id, version);
      if (!record) {
        throw new AtlasError('NOT_FOUND', 'document version not found', { documentId: id, version });
      }
      return record;
    });
  }

  documentVersions(id: string): DocumentVersionRecord[] {
    return this.store.documentVersions(id);
  }

  // Index jobs ------------------------------------------------------------

  /** Explicitly enqueue a rebuild for the configured provider. */
  requestIndex(): { job: IndexJob; created: boolean } {
    const provider = this.requireProvider();
    return this.store.write(() => {
      this.store.setIndexTarget(provider.descriptor, CHUNK_STRATEGY.id);
      return this.store.enqueueJob(provider.descriptor, CHUNK_STRATEGY.id);
    });
  }

  /** Drive one native durable index task, or resume an interrupted one. */
  async runNextJob(options:{signal?:AbortSignal}={}):Promise<JobRunResult|null> {
    const provider=this.requireProvider();
    const {runNativeIndex}=await import('./native-index.ts');
    return runNativeIndex(this.store,provider,options);
  }

  retryJob(jobId: string): IndexJob {
    const job = this.store.getJob(jobId);
    if (!job) throw new AtlasError('NOT_FOUND', 'index job not found', { jobId });
    const provider = this.requireProvider();
    if (job.fingerprint !== provider.descriptor.fingerprint) {
      throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'cannot retry a job for a different provider', {
        jobFingerprint: job.fingerprint,
        providerFingerprint: provider.descriptor.fingerprint,
      });
    }
    return this.store.retryJob(jobId);
  }

  listJobs(status?: IndexJob['status']): IndexJob[] {
    return this.store.listJobs({ status });
  }

  async inspectJobs(status?:IndexJob['status']):Promise<Array<IndexJob & {nativeTask:NativeTaskView|null}>> {
    const jobs=this.listJobs(status);
    if(!jobs.some(job=>job.nativeTaskId!==null))return jobs.map(job=>({...job,nativeTask:null}));
    const {inspectNativeTasks}=await import('./native-index.ts');
    return inspectNativeTasks(this.store,jobs);
  }

  /** Status for UI polling. Integrity checks are opt-in, not a heartbeat. */
  indexStatus(includeIntegrity = true): ReturnType<AtlasStore['stats']> & { recentJobs: IndexJob[] } {
    const stats = includeIntegrity ? this.store.stats() : this.store.statusSnapshot();
    return { ...stats, recentJobs: this.store.listJobs({ limit: 20 }) };
  }
}
