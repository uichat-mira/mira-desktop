import { CHUNK_STRATEGY, SEARCH_LIMITS } from './config.ts';
import { chunkText } from './chunker.ts';
import { AtlasError } from './errors.ts';
import { sha256Hex, type EmbeddingProvider } from './embeddings.ts';
import type { LexicalIndex } from './lexical-fts.ts';
import type { AtlasStore, ChunkRow, CollectionRow, DocumentRow } from './store.ts';
import { tokenizeForStorage } from './tokenizer.ts';
import { VectorIndex, type CandidateFilterTiming, type VectorLayout } from './vector-index.ts';

export type SearchScope =
  | { type: 'global' }
  | { type: 'collections'; ids: string[] };

export type SearchMode = 'hybrid' | 'lexical' | 'vector';

export interface DocumentInput {
  id: string;
  collectionId: string;
  title: string;
  sourcePath?: string;
  content: string;
}

export interface ResolvedScope {
  type: 'global' | 'collections';
  collectionIds: string[];
}

export interface SearchResult {
  chunkId: string;
  documentId: string;
  collectionId: string;
  documentTitle: string;
  collectionName: string;
  ordinal: number;
  startOffset: number;
  endOffset: number;
  text: string;
  truncated: boolean;
  score: number;
  ranks: { lexical: number | null; vector: number | null };
}

export interface SearchResponse {
  results: SearchResult[];
  meta: {
    query: string;
    mode: SearchMode;
    resolvedScope: ResolvedScope;
    limit: number;
    engine: string;
    fusion: { method: 'rrf'; rrfK: number; candidateLimit: number };
    rerank: { configured: false; status: 'not_configured' };
    generation: { calls: 0 };
    embedding: {
      providerId: string;
      model: string;
      dimensions: number;
      fingerprint: string;
      providerRequests: number;
      textsSent: number;
      cacheHits: number;
    };
    timings: { embeddingMs: number; lexicalMs: number; vectorMs: number; totalMs: number };
  };
}

export interface ReadResponse {
  document: {
    id: string;
    collectionId: string;
    title: string;
    sourcePath: string;
    contentVersion: number;
  };
  chunk: {
    id: string;
    ordinal: number;
    startOffset: number;
    endOffset: number;
    text: string;
  } | null;
  content: string | null;
  truncated: boolean;
  maxChars: number;
}

const RRF_K = 60;
const SNIPPET_CHARS = 600;

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

export interface AtlasServiceOptions {
  store: AtlasStore;
  provider: EmbeddingProvider;
  lexicalIndex: LexicalIndex;
  engine: string;
  layout?: VectorLayout;
  candidateTiming?: CandidateFilterTiming;
}

export class AtlasService {
  private readonly store: AtlasStore;
  private readonly provider: EmbeddingProvider;
  private readonly lexicalIndex: LexicalIndex;
  private readonly engine: string;
  private readonly layout: VectorLayout;
  private readonly candidateTiming: CandidateFilterTiming;

  constructor(options: AtlasServiceOptions) {
    this.store = options.store;
    this.provider = options.provider;
    this.lexicalIndex = options.lexicalIndex;
    this.engine = options.engine;
    this.layout = options.layout ?? 'shared';
    this.candidateTiming = options.candidateTiming ?? 'prefilter';
  }

  private vectorIndex(): VectorIndex {
    return new VectorIndex(
      this.store,
      this.provider.descriptor.fingerprint,
      this.provider.descriptor.dimensions,
      this.layout,
    );
  }

  /** Explicit scope resolution. An unavailable id never widens the scope. */
  resolveScope(scope: SearchScope | undefined): ResolvedScope {
    if (!scope || scope.type === 'global') {
      return { type: 'global', collectionIds: this.store.activeCollectionIds() };
    }
    const ids = [...new Set(scope.ids)];
    if (ids.length === 0) {
      throw new AtlasError('INVALID_ARGUMENT', 'collections scope requires at least one collection id');
    }
    const unavailable: Array<{ id: string; reason: string }> = [];
    for (const id of ids) {
      const collection = this.store.getCollection(id);
      if (!collection) unavailable.push({ id, reason: 'not_found' });
      else if (collection.status !== 'active') unavailable.push({ id, reason: 'disabled' });
    }
    if (unavailable.length > 0) {
      throw new AtlasError(
        'SCOPE_NOT_ACCESSIBLE',
        'requested scope contains unavailable collections; scope is not widened',
        { unavailable },
      );
    }
    return { type: 'collections', collectionIds: ids };
  }

  listCollections(): Array<CollectionRow & { documentCount: number }> {
    return this.store.readTransaction(() => this.store.listCollections(false).map((collection) => ({
      ...collection,
      documentCount: this.store.countDocuments(collection.id),
    })));
  }

  private ensureIndexReady(): void {
    const descriptor = this.provider.descriptor;
    const state = this.store.getIndexState(descriptor.fingerprint);
    const corpusVersion = this.store.corpusVersion();
    if (!state) {
      const known = this.store.listIndexStates().map((row) => ({
        fingerprint: row.fingerprint,
        status: row.status,
        corpusVersion: row.corpus_version,
      }));
      throw new AtlasError(
        'INDEX_FINGERPRINT_MISMATCH',
        'no index exists for the active embedding fingerprint; refusing to search',
        { fingerprint: descriptor.fingerprint, corpusVersion, known },
      );
    }
    if (state.status !== 'ready') {
      throw new AtlasError('INDEX_STALE', 'index build failed; refusing to serve partial data', {
        fingerprint: descriptor.fingerprint,
        failureReason: state.failure_reason,
      });
    }
    if (state.dimensions !== descriptor.dimensions || state.model !== descriptor.model) {
      throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'index metadata does not match provider', {
        fingerprint: descriptor.fingerprint,
        indexModel: state.model,
        providerModel: descriptor.model,
        indexDimensions: state.dimensions,
        providerDimensions: descriptor.dimensions,
      });
    }
    if (state.corpus_version !== corpusVersion) {
      throw new AtlasError('INDEX_STALE', 'index was not built for the current corpus version', {
        fingerprint: descriptor.fingerprint,
        indexCorpusVersion: state.corpus_version,
        corpusVersion,
      });
    }
  }

  private ensureImportBase(): void {
    // The POC does not implement in-place reindex across models. A partial
    // import must never promote an incomplete index to ready.
    if (this.store.corpusVersion() > 0) this.ensureIndexReady();
  }

  ensureCollection(input: { id: string; name: string; description?: string; tags?: string[] }): void {
    this.store.upsertCollection(input);
  }

  /**
   * Import documents, then embed and index them.
   *
   * Embeddings are computed before the write transaction. A provider failure
   * records the failure without invalidating an intact ready index and leaves documents untouched. A
   * successful import writes documents, chunks, FTS rows, vectors, and the
   * corpus version in one transaction.
   */
  async importDocuments(documents: DocumentInput[]): Promise<{
    documents: number;
    chunks: number;
    corpusVersion: number;
    providerRequests: number;
    textsSent: number;
    cacheHits: number;
    embeddingMs: number;
  }> {
    if (documents.length === 0) return { documents: 0, chunks: 0, corpusVersion: this.store.corpusVersion(), providerRequests: 0, textsSent: 0, cacheHits: 0, embeddingMs: 0 };
    this.ensureImportBase();
    const collectionIds = [...new Set(documents.map((document) => document.collectionId))];
    for (const collectionId of collectionIds) {
      if (!this.store.getCollection(collectionId)) {
        throw new AtlasError('INVALID_ARGUMENT', `unknown collection: ${collectionId}`);
      }
    }
    const prepared = documents.map((document) => {
      const spans = chunkText(document.content);
      return { document, spans };
    });
    const allTexts = prepared.flatMap((entry) => entry.spans.map((span) => span.text));

    const before = this.provider.stats;
    const embeddingStarted = performance.now();
    let vectors: Float32Array[];
    try {
      vectors = await this.provider.embed(allTexts);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.store.transaction(() => {
        const descriptor = this.provider.descriptor;
        const version = this.store.corpusVersion();
        const current = this.store.getIndexState(descriptor.fingerprint);
        // No corpus mutation occurred. Preserve the last complete generation
        // (including one committed by another writer while embedding awaited).
        if (current?.status === 'ready' && current.corpus_version === version) {
          this.store.setMeta('last_import_failure', JSON.stringify({ fingerprint: descriptor.fingerprint, corpusVersion: version, reason }));
          return;
        }
        this.store.setIndexState({
          fingerprint: descriptor.fingerprint,
          provider_id: descriptor.id,
          model: descriptor.model,
          dimensions: descriptor.dimensions,
          chunk_strategy: CHUNK_STRATEGY.id,
          status: 'failed',
          corpus_version: version,
          failure_reason: reason,
        });
      });
      if (error instanceof AtlasError) throw error;
      throw new AtlasError('EMBEDDING_FAILED', `embedding failed during import: ${reason}`);
    }
    const embeddingMs = performance.now() - embeddingStarted;
    const after = this.provider.stats;

    let vectorOffset = 0;
    const corpusVersion = this.store.transaction(() => {
      this.ensureImportBase();
      const vectorIndex = this.vectorIndex();
      vectorIndex.ensureTables(this.store.listCollections(true).map((collection) => collection.id));
      for (const { document, spans } of prepared) {
        this.store.upsertDocument({
          id: document.id,
          collectionId: document.collectionId,
          title: document.title,
          sourcePath: document.sourcePath,
          content: document.content,
          contentHash: sha256Hex(document.content),
        });
        for (const old of this.store.chunkIdsForDocument(document.id)) {
          vectorIndex.remove(old.id, old.collection_id);
        }
        this.store.removeChunksForDocument(document.id);
        for (const span of spans) {
          const chunk: ChunkRow = {
            id: `${document.id}#c${span.ordinal}`,
            document_id: document.id,
            collection_id: document.collectionId,
            ordinal: span.ordinal,
            start_offset: span.start,
            end_offset: span.end,
            text: span.text,
            token_text: tokenizeForStorage(span.text),
          };
          this.store.insertChunk(chunk);
          const vector = vectors[vectorOffset];
          vectorOffset += 1;
          vectorIndex.upsert(chunk.id, chunk.collection_id, vector);
        }
      }
      const nextVersion = this.store.bumpCorpusVersion();
      this.store.setIndexState({
        fingerprint: this.provider.descriptor.fingerprint,
        provider_id: this.provider.descriptor.id,
        model: this.provider.descriptor.model,
        dimensions: this.provider.descriptor.dimensions,
        chunk_strategy: CHUNK_STRATEGY.id,
        status: 'ready',
        corpus_version: nextVersion,
        failure_reason: null,
      });
      return nextVersion;
    });

    return {
      documents: documents.length,
      chunks: allTexts.length,
      corpusVersion,
      providerRequests: after.providerRequests - before.providerRequests,
      textsSent: after.textsSent - before.textsSent,
      cacheHits: after.cacheHits - before.cacheHits,
      embeddingMs,
    };
  }

  async search(request: {
    query: string;
    scope?: SearchScope;
    limit?: number;
    mode?: SearchMode;
    candidateTiming?: CandidateFilterTiming;
  }): Promise<SearchResponse> {
    const query = request.query?.trim() ?? '';
    if (!query) throw new AtlasError('INVALID_ARGUMENT', 'query must not be empty');
    const limit = clampInt(request.limit, SEARCH_LIMITS.defaultResults, 1, SEARCH_LIMITS.maxResults);
    const mode = request.mode ?? 'hybrid';
    const timing = request.candidateTiming ?? this.candidateTiming;
    const started = performance.now();
    this.ensureIndexReady();
    let resolvedScope = this.resolveScope(request.scope);
    if (resolvedScope.collectionIds.length === 0) {
      return this.emptyResponse(query, mode, resolvedScope, limit, started);
    }

    const statsBefore = this.provider.stats;
    let queryVector: Float32Array | null = null;
    let embeddingMs = 0;
    if (mode !== 'lexical') {
      const embedStarted = performance.now();
      [queryVector] = await this.provider.embed([query]);
      embeddingMs = performance.now() - embedStarted;
    }
    const statsAfter = this.provider.stats;

    return this.store.readTransaction(() => {
      this.ensureIndexReady();
      resolvedScope = this.resolveScope(request.scope);
      const candidateLimit = Math.min(
        Math.max(limit * 5, SEARCH_LIMITS.defaultCandidates),
        200,
      );

      let lexicalHits: Array<{ chunkId: string; score: number }> = [];
      let lexicalMs = 0;
      if (mode !== 'vector') {
        const lexicalStarted = performance.now();
        lexicalHits = this.lexicalIndex.query(query, resolvedScope.collectionIds, {
          limit: candidateLimit,
          timing,
        });
        lexicalMs = performance.now() - lexicalStarted;
      }

      let vectorHits: Array<{ chunkId: string; distance: number }> = [];
      let vectorMs = 0;
      if (mode !== 'lexical' && queryVector) {
        const vectorStarted = performance.now();
        vectorHits = this.vectorIndex().knn(
          queryVector,
          resolvedScope.collectionIds,
          candidateLimit,
          timing,
        );
        vectorMs = performance.now() - vectorStarted;
      }

      const ranked = fuseRrf(lexicalHits, vectorHits);
      const results: SearchResult[] = [];
      for (const candidate of ranked) {
        if (results.length >= limit) break;
        const chunk = this.store.getChunk(candidate.chunkId);
        if (!chunk) continue;
        if (!resolvedScope.collectionIds.includes(chunk.collection_id)) continue;
        const document = this.store.getDocument(chunk.document_id);
        if (!document || document.status !== 'active') continue;
        const collection = this.store.getCollection(chunk.collection_id);
        if (!collection || collection.status !== 'active') continue;
        const bounded = truncate(chunk.text, SNIPPET_CHARS);
        results.push({
          chunkId: chunk.id,
          documentId: chunk.document_id,
          collectionId: chunk.collection_id,
          documentTitle: document.title,
          collectionName: collection.name,
          ordinal: chunk.ordinal,
          startOffset: chunk.start_offset,
          endOffset: chunk.end_offset,
          text: bounded.text,
          truncated: bounded.truncated,
          score: candidate.score,
          ranks: candidate.ranks,
        });
      }

      return {
        results,
        meta: {
          query,
          mode,
          resolvedScope,
          limit,
          engine: this.engine,
          fusion: { method: 'rrf', rrfK: RRF_K, candidateLimit },
          rerank: { configured: false, status: 'not_configured' },
          generation: { calls: 0 },
          embedding: {
            providerId: this.provider.descriptor.id,
            model: this.provider.descriptor.model,
            dimensions: this.provider.descriptor.dimensions,
            fingerprint: this.provider.descriptor.fingerprint,
            providerRequests: statsAfter.providerRequests - statsBefore.providerRequests,
            textsSent: statsAfter.textsSent - statsBefore.textsSent,
            cacheHits: statsAfter.cacheHits - statsBefore.cacheHits,
          },
          timings: {
            embeddingMs,
            lexicalMs,
            vectorMs,
            totalMs: performance.now() - started,
          },
        },
      };
    });
  }

  private emptyResponse(
    query: string,
    mode: SearchMode,
    resolvedScope: ResolvedScope,
    limit: number,
    started: number,
  ): SearchResponse {
    return {
      results: [],
      meta: {
        query,
        mode,
        resolvedScope,
        limit,
        engine: this.engine,
        fusion: { method: 'rrf', rrfK: RRF_K, candidateLimit: 0 },
        rerank: { configured: false, status: 'not_configured' },
        generation: { calls: 0 },
        embedding: {
          providerId: this.provider.descriptor.id,
          model: this.provider.descriptor.model,
          dimensions: this.provider.descriptor.dimensions,
          fingerprint: this.provider.descriptor.fingerprint,
          providerRequests: 0,
          textsSent: 0,
          cacheHits: 0,
        },
        timings: {
          embeddingMs: 0,
          lexicalMs: 0,
          vectorMs: 0,
          totalMs: performance.now() - started,
        },
      },
    };
  }

  /** Read original content with a bounded window and exact source locators. */
  read(input: { documentId: string; chunkId?: string; maxChars?: number }): ReadResponse {
    if (!input.documentId) {
      throw new AtlasError('INVALID_ARGUMENT', 'document_id is required');
    }
    return this.store.readTransaction(() => {
      const maxChars = clampInt(input.maxChars, SEARCH_LIMITS.defaultReadChars, 1, SEARCH_LIMITS.maxReadChars);
      const document: DocumentRow | null = this.store.getDocument(input.documentId);
      const collection = document ? this.store.getCollection(document.collection_id) : null;
      if (!document || document.status !== 'active' || !collection || collection.status !== 'active') {
        throw new AtlasError('NOT_FOUND', 'document is not available', { documentId: input.documentId });
      }

      let chunk: ChunkRow | null = null;
      if (input.chunkId) {
        const candidate = this.store.getChunk(input.chunkId);
        if (!candidate || candidate.document_id !== document.id) {
          throw new AtlasError('NOT_FOUND', 'chunk is not part of the requested document', {
            documentId: input.documentId,
            chunkId: input.chunkId,
          });
        }
        chunk = candidate;
      }

      const source = chunk ? chunk.text : document.content;
      const bounded = truncate(source, maxChars);
      return {
        document: {
          id: document.id,
          collectionId: document.collection_id,
          title: document.title,
          sourcePath: document.source_path,
          contentVersion: document.content_version,
        },
        chunk: chunk
          ? {
              id: chunk.id,
              ordinal: chunk.ordinal,
              startOffset: chunk.start_offset,
              endOffset: chunk.end_offset,
              text: truncate(chunk.text, maxChars).text,
            }
          : null,
        content: chunk ? null : bounded.text,
        truncated: bounded.truncated,
        maxChars,
      };
    });
  }
}

interface RrfCandidate {
  chunkId: string;
  score: number;
  ranks: { lexical: number | null; vector: number | null };
}

/** Reciprocal Rank Fusion over global lexical and vector candidate lists. */
export function fuseRrf(
  lexicalHits: Array<{ chunkId: string; score: number }>,
  vectorHits: Array<{ chunkId: string; distance: number }>,
): RrfCandidate[] {
  const byId = new Map<string, RrfCandidate>();
  lexicalHits.forEach((hit, index) => {
    const rank = index + 1;
    byId.set(hit.chunkId, {
      chunkId: hit.chunkId,
      score: 1 / (RRF_K + rank),
      ranks: { lexical: rank, vector: null },
    });
  });
  vectorHits.forEach((hit, index) => {
    const rank = index + 1;
    const existing = byId.get(hit.chunkId);
    if (existing) {
      existing.score += 1 / (RRF_K + rank);
      existing.ranks.vector = rank;
    } else {
      byId.set(hit.chunkId, {
        chunkId: hit.chunkId,
        score: 1 / (RRF_K + rank),
        ranks: { lexical: null, vector: rank },
      });
    }
  });
  return [...byId.values()].sort(
    (left, right) => right.score - left.score || left.chunkId.localeCompare(right.chunkId),
  );
}
