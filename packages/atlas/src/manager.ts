import { randomUUID } from 'node:crypto';
import { CHUNK_STRATEGY, DEFAULT_JOB_LEASE_MS } from './config.ts';
import { chunkText } from './chunker.ts';
import { AtlasError, failureDetail } from './errors.ts';
import type { EmbeddingDescriptor, EmbeddingProvider, EmbeddingProviderStats } from './embeddings.ts';
import type {
  CollectionRecord,
  CollectionStatus,
  DocumentMutationResult,
  DocumentRecord,
  DocumentVersionRecord,
  IndexGeneration,
  IndexJob,
  IndexSnapshot,
  PreparedChunk,
} from './store.ts';
import type { AtlasStore } from './store.ts';

export interface DocumentImportInput {
  id?: string;
  collectionId: string;
  title: string;
  sourcePath?: string;
  mediaType: string;
  content: string;
}

export interface DocumentMutationOutcome {
  document: DocumentRecord;
  created: boolean;
  contentChanged: boolean;
  job: IndexJob | null;
}

export interface JobRunResult {
  job: IndexJob;
  generation: IndexGeneration;
  embedding: {
    texts: number;
    chunks: number;
    providerRequests: number;
    textsSent: number;
    cacheHits: number;
    embeddingMs: number;
  };
}

/**
 * Management write API. Every source mutation and its queued index job share
 * one SQLite write transaction; embedding happens later, outside any write
 * transaction, in a claimed persistent job.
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
  ): DocumentMutationOutcome {
    return this.store.write(() => {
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

  listDocuments(options: { collectionId?: string; includeDeleted?: boolean } = {}): Array<
    DocumentRecord & { indexStatus: ReturnType<AtlasStore['documentIndexStatus']> }
  > {
    return this.store.read(() =>
      this.store.listDocuments(options).map((document) => ({
        ...document,
        indexStatus: this.store.documentIndexStatus(document),
      })),
    );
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

  /**
   * Claim and execute at most one queued job.
   *
   * The write claim is a separate short transaction. Document chunking and
   * embedding run without holding a write transaction; the final commit
   * re-validates the claim, provider identity and every source version.
   */
  async runNextJob(options: { owner?: string; leaseMs?: number } = {}): Promise<JobRunResult | null> {
    const provider = this.requireProvider();
    const descriptor = provider.descriptor;
    const owner = options.owner ?? `${process.pid}:${randomUUID()}`;
    const leaseMs = options.leaseMs ?? DEFAULT_JOB_LEASE_MS;
    const job = this.store.claimNextJob({ owner, fingerprint: descriptor.fingerprint, leaseMs });
    if (!job) return null;

    let snapshot: IndexSnapshot;
    try {
      snapshot = this.store.read(() => this.store.snapshotForIndex());
    } catch (error) {
      this.failClaimedJob(job, owner, error, false);
      throw error;
    }

    const prepared = snapshot.documents.map((document) => ({
      document,
      spans: chunkText(document.content),
    }));
    const texts = prepared.flatMap((entry) => entry.spans.map((span) => span.text));
    const statsBefore = provider.stats;
    const embeddingStarted = performance.now();
    let vectors: Float32Array[];
    try {
      vectors = await provider.embed(texts);
    } catch (error) {
      this.failClaimedJob(job, owner, error, false);
      throw error instanceof AtlasError
        ? error
        : new AtlasError('EMBEDDING_FAILED', failureDetail(error).message);
    }
    const embeddingMs = performance.now() - embeddingStarted;
    const statsAfter = provider.stats;
    if (vectors.length !== texts.length) {
      const error = new AtlasError('EMBEDDING_FAILED', 'embedding provider returned the wrong number of vectors', {
        expected: texts.length,
        received: vectors.length,
      });
      this.failClaimedJob(job, owner, error, false);
      throw error;
    }

    const chunks: PreparedChunk[] = [];
    let vectorOffset = 0;
    for (const { document, spans } of prepared) {
      for (const span of spans) {
        const vector = vectors[vectorOffset];
        vectorOffset += 1;
        if (vector.length !== descriptor.dimensions) {
          const error = new AtlasError('EMBEDDING_FAILED', 'embedding vector dimensions do not match the provider', {
            expected: descriptor.dimensions,
            received: vector.length,
          });
          this.failClaimedJob(job, owner, error, false);
          throw error;
        }
        chunks.push({
          documentId: document.id,
          collectionId: document.collectionId,
          documentVersion: document.version,
          ordinal: span.ordinal,
          startOffset: span.start,
          endOffset: span.end,
          text: span.text,
          vector,
        });
      }
    }

    try {
      const generation = this.store.commitGeneration({
        jobId: job.id,
        owner,
        descriptor,
        chunkStrategy: CHUNK_STRATEGY.id,
        snapshot,
        chunks,
      });
      return {
        job: this.store.getJob(job.id)!,
        generation,
        embedding: {
          texts: texts.length,
          chunks: chunks.length,
          providerRequests: statsAfter.providerRequests - statsBefore.providerRequests,
          textsSent: statsAfter.textsSent - statsBefore.textsSent,
          cacheHits: statsAfter.cacheHits - statsBefore.cacheHits,
          embeddingMs,
        },
      };
    } catch (error) {
      const code = error instanceof AtlasError ? error.code : 'INTERNAL';
      this.failClaimedJob(job, owner, error, code === 'SOURCE_CHANGED');
      throw error;
    }
  }

  private failClaimedJob(
    job: IndexJob,
    owner: string,
    error: unknown,
    requeue: boolean,
  ): void {
    const detail = failureDetail(error);
    try {
      this.store.write(() => {
        this.store.failJob(job.id, owner, detail.code, detail.message);
        if (requeue) this.enqueueInCurrentTransaction();
      });
    } catch (failure) {
      // Another worker may already have recovered the expired claim; never
      // overwrite its state. The commit path reports JOB_CLAIM_LOST.
      if (!(failure instanceof AtlasError) || failure.code !== 'JOB_CLAIM_LOST') throw failure;
    }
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

  recoverInterruptedJobs(): number {
    return this.store.recoverExpiredClaims();
  }

  listJobs(status?: IndexJob['status']): IndexJob[] {
    return this.store.listJobs({ status });
  }

  indexStatus(): ReturnType<AtlasStore['stats']> & { recentJobs: IndexJob[] } {
    return { ...this.store.stats(), recentJobs: this.store.listJobs({ limit: 20 }) };
  }
}
