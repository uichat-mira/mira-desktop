import { CHUNK_STRATEGY } from './config.ts';
import { AtlasError } from './errors.ts';
import type { EmbeddingDescriptor, EmbeddingProvider, EmbeddingProviderStats } from './embeddings.ts';
import type {
  CollectionRecord,
  CollectionStatus,
  DocumentMutationResult,
  DocumentRecord,
  DocumentVersionRecord,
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
  mediaType: string;
  content: string;
}

export interface DocumentMutationOutcome {
  document: DocumentRecord;
  created: boolean;
  contentChanged: boolean;
  job: IndexJob | null;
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

  indexStatus(): ReturnType<AtlasStore['stats']> & { recentJobs: IndexJob[] } {
    return { ...this.store.stats(), recentJobs: this.store.listJobs({ limit: 20 }) };
  }
}
