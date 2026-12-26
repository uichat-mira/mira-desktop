import { SEARCH_LIMITS } from './config.ts';
import { AtlasError } from './errors.ts';
import type { EmbeddingProvider, EmbeddingProviderStats } from './embeddings.ts';
import {
  resolveEffectiveRetrieval,
  type EffectiveRetrievalPolicy,
  type RetrievalMode,
  type RetrievalPolicy,
} from './retrieval-policy.ts';
import type { AtlasStore, ChunkRecord, CollectionRecord, DocumentRecord, IndexGeneration } from './store.ts';
import { tokenize, quoteFtsToken } from './tokenizer.ts';

export type SearchScope = { type: 'global' } | { type: 'collections'; ids: string[] };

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
  documentVersion: number;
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
    mode: RetrievalMode;
    resolvedScope: ResolvedScope;
    limit: number;
    limitSource: 'caller' | 'setting';
    index: {
      generationId: string;
      fingerprint: string;
      model: string;
      dimensions: number;
      chunkStrategy: string;
      stale: boolean;
    };
    fusion: {
      method: 'rrf';
      rrfK: number;
      candidateLimit: number;
      weights: { lexical: number; vector: number };
    };
    policy: RetrievalPolicy;
    rerank: { configured: false; status: 'not_configured' };
    generation: { calls: 0 };
    embedding: {
      required: boolean;
      providerId: string | null;
      model: string | null;
      dimensions: number | null;
      fingerprint: string | null;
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
    mediaType: string;
    contentVersion: number;
    updatedAt: string;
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
  /** Character range of the returned text in the original document content. */
  range: { startOffset: number; endOffset: number };
  /** Absolute document offset for the next bounded read, or null when complete. */
  nextOffset: number | null;
}

const RRF_K = 60;

export interface WeightedRrfOptions {
  rrfK?: number;
  /** Relative contribution of each path. Defaults preserve equal-weight RRF. */
  lexicalWeight?: number;
  vectorWeight?: number;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function truncate(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}

function readDocumentSummary(document: DocumentRecord): ReadResponse['document'] {
  return {
    id: document.id,
    collectionId: document.collectionId,
    title: document.title,
    sourcePath: document.sourcePath,
    mediaType: document.mediaType,
    contentVersion: document.contentVersion,
    updatedAt: document.updatedAt,
  };
}

function readStartOffset(value: number | undefined, contentLength: number): number {
  if (value === undefined) return 0;
  if (!Number.isInteger(value) || value < 0 || value > contentLength) {
    throw new AtlasError('INVALID_ARGUMENT', 'start_offset must be an integer within the document content', {
      startOffset: value,
      contentLength,
    });
  }
  return value;
}

interface RrfCandidate {
  chunkId: string;
  score: number;
  ranks: { lexical: number | null; vector: number | null };
}

/** Weighted Reciprocal Rank Fusion over global lexical and vector candidate lists. */
export function fuseRrf(
  lexicalHits: Array<{ chunkId: string; score: number }>,
  vectorHits: Array<{ chunkId: string; distance: number }>,
  options: WeightedRrfOptions = {},
): RrfCandidate[] {
  const rrfK = options.rrfK ?? RRF_K;
  const lexicalWeight = options.lexicalWeight ?? 1;
  const vectorWeight = options.vectorWeight ?? 1;
  if (!Number.isFinite(rrfK) || rrfK <= 0) {
    throw new AtlasError('INVALID_ARGUMENT', 'rrfK must be a positive number');
  }
  if (
    !Number.isFinite(lexicalWeight) ||
    lexicalWeight < 0 ||
    !Number.isFinite(vectorWeight) ||
    vectorWeight < 0
  ) {
    throw new AtlasError('INVALID_ARGUMENT', 'RRF weights must be finite non-negative numbers');
  }
  const byId = new Map<string, RrfCandidate>();
  lexicalHits.forEach((hit, index) => {
    const rank = index + 1;
    byId.set(hit.chunkId, {
      chunkId: hit.chunkId,
      score: lexicalWeight / (rrfK + rank),
      ranks: { lexical: rank, vector: null },
    });
  });
  vectorHits.forEach((hit, index) => {
    const rank = index + 1;
    const existing = byId.get(hit.chunkId);
    if (existing) {
      existing.score += vectorWeight / (rrfK + rank);
      existing.ranks.vector = rank;
    } else {
      byId.set(hit.chunkId, {
        chunkId: hit.chunkId,
        score: vectorWeight / (rrfK + rank),
        ranks: { lexical: null, vector: rank },
      });
    }
  });
  return [...byId.values()].sort(
    (left, right) => right.score - left.score || left.chunkId.localeCompare(right.chunkId),
  );
}

/**
 * Read-only consumption interface for ATLAS-03.
 *
 * It uses the same database and active index generation as the management
 * writer. It never mutates source or index state. Disabled/deleted documents,
 * stale document versions and unavailable collections are filtered before a
 * result or source window is returned.
 */
export class AtlasReader {
  private readonly store: AtlasStore;
  private readonly provider: EmbeddingProvider | null;

  constructor(store: AtlasStore, provider: EmbeddingProvider | null) {
    this.store = store;
    this.provider = provider;
  }

  listCollections(): Array<CollectionRecord & { documentCount: number }> {
    return this.store.read(() =>
      this.store.listCollections(false).map((collection) => ({
        ...collection,
        documentCount: this.store.countDocuments(collection.id, 'active'),
      })),
    );
  }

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

  checkIndex() {
    const provider = this.provider;
    if (!provider) throw new AtlasError('EMBEDDING_NOT_CONFIGURED', 'Model required');
    return this.store.read(() => {
      const generation = this.activeGenerationFor(provider);
      if (generation.status !== 'ready' || !this.store.countChunks(generation.id)) throw new AtlasError('INDEX_NOT_READY', 'No indexed chunks');
    });
  }

  private activeGenerationFor(provider: EmbeddingProvider): IndexGeneration {
    const generation = this.store.getActiveGeneration();
    if (!generation) {
      throw new AtlasError('INDEX_NOT_READY', 'no index generation has been published for this database');
    }
    const descriptor = provider.descriptor;
    if (
      generation.fingerprint !== descriptor.fingerprint ||
      generation.dimensions !== descriptor.dimensions ||
      generation.model !== descriptor.model
    ) {
      throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'active index does not match the configured embedding provider', {
        providerFingerprint: descriptor.fingerprint,
        providerModel: descriptor.model,
        providerDimensions: descriptor.dimensions,
        activeFingerprint: generation.fingerprint,
        activeModel: generation.model,
        activeDimensions: generation.dimensions,
      });
    }
    return generation;
  }

  private requireLexicalGeneration(): IndexGeneration {
    const generation = this.store.getActiveGeneration();
    if (!generation) {
      throw new AtlasError('INDEX_NOT_READY', 'no index generation has been published for this database');
    }
    return generation;
  }

  private emptyEmbedding(provider: EmbeddingProvider | null): EmbeddingProviderStats & {
    providerId: string | null;
    model: string | null;
    dimensions: number | null;
    fingerprint: string | null;
    required: boolean;
  } {
    const descriptor = provider?.descriptor;
    return {
      required: false,
      providerId: descriptor?.id ?? null,
      model: descriptor?.model ?? null,
      dimensions: descriptor?.dimensions ?? null,
      fingerprint: descriptor?.fingerprint ?? null,
      providerRequests: 0,
      textsSent: 0,
      cacheHits: 0,
    };
  }

  private emptyResponse(input: {
    query: string;
    resolvedScope: ResolvedScope;
    policy: RetrievalPolicy;
    effective: EffectiveRetrievalPolicy;
    generation: IndexGeneration;
    started: number;
    provider: EmbeddingProvider | null;
  }): SearchResponse {
    const { query, resolvedScope, policy, effective, generation, started, provider } = input;
    const embedding = this.emptyEmbedding(provider);
    embedding.required = policy.mode !== 'lexical';
    return {
      results: [],
      meta: {
        query,
        mode: policy.mode,
        resolvedScope,
        limit: effective.limit,
        limitSource: effective.limitSource,
        index: {
          generationId: generation.id,
          fingerprint: generation.fingerprint,
          model: generation.model,
          dimensions: generation.dimensions,
          chunkStrategy: generation.chunkStrategy,
          stale: this.store.hasStaleDocuments(generation),
        },
        fusion: {
          method: 'rrf',
          rrfK: effective.rrfK,
          candidateLimit: 0,
          weights: effective.weights,
        },
        policy: { ...policy },
        rerank: { configured: false, status: 'not_configured' },
        generation: { calls: 0 },
        embedding,
        timings: { embeddingMs: 0, lexicalMs: 0, vectorMs: 0, totalMs: performance.now() - started },
      },
    };
  }

  async search(request: { signal?: AbortSignal; query: string; scope?: SearchScope; limit?: number }): Promise<SearchResponse> {
    const provider = this.provider;
    const query = request.query?.trim() ?? '';
    if (!query) throw new AtlasError('INVALID_ARGUMENT', 'query must not be empty');

    const policy = this.store.read(() => this.store.getRetrievalPolicy());
    if (policy.mode !== 'lexical' && !provider) {
      throw new AtlasError('EMBEDDING_NOT_CONFIGURED', 'search requires an explicitly configured embedding provider');
    }
    const effective = resolveEffectiveRetrieval(policy, request.limit);
    const started = performance.now();

    // Reject before any provider call when the database has no compatible index.
    const initialGeneration = this.store.read(() =>
      policy.mode === 'lexical'
        ? this.requireLexicalGeneration()
        : this.activeGenerationFor(provider!),
    );
    let resolvedScope = this.store.read(() => this.resolveScope(request.scope));
    if (resolvedScope.collectionIds.length === 0) {
      return this.store.read(() =>
        this.emptyResponse({
          query,
          resolvedScope,
          policy,
          effective,
          generation: initialGeneration,
          started,
          provider,
        }),
      );
    }

    const statsBefore = provider?.stats ?? { providerRequests: 0, textsSent: 0, cacheHits: 0 };
    let queryVector: Float32Array | null = null;
    let embeddingMs = 0;
    if (policy.mode !== 'lexical') {
      const embeddingStarted = performance.now();
      const [vector] = await provider!.embed([query], request.signal);
      embeddingMs = performance.now() - embeddingStarted;
      if (!vector || vector.length !== provider!.descriptor.dimensions) {
        throw new AtlasError('EMBEDDING_FAILED', 'query embedding dimensions do not match the provider');
      }
      queryVector = vector;
    }
    const statsAfter = provider?.stats ?? statsBefore;
    const tokens = policy.mode === 'vector' ? [] : tokenize(query);
    const expression = tokens.length > 0 ? tokens.map(quoteFtsToken).join(' OR ') : null;

    return this.store.read(() => {
      // Re-check after the asynchronous embedding call: scope or model may
      // have changed while the provider was running.
      const generation =
        policy.mode === 'lexical'
          ? this.requireLexicalGeneration()
          : this.activeGenerationFor(provider!);
      resolvedScope = this.resolveScope(request.scope);
      const stale = this.store.hasStaleDocuments(generation);
      const candidateLimit = effective.candidateLimit;

      let lexicalHits: Array<{ chunkId: string; score: number }> = [];
      let lexicalMs = 0;
      if (policy.mode !== 'vector' && expression) {
        const lexicalStarted = performance.now();
        lexicalHits = this.store.ftsQuery(
          generation.id,
          expression,
          resolvedScope.collectionIds,
          candidateLimit,
        );
        lexicalMs = performance.now() - lexicalStarted;
      }

      let vectorHits: Array<{ chunkId: string; distance: number }> = [];
      let vectorMs = 0;
      if (policy.mode !== 'lexical' && queryVector) {
        const vectorStarted = performance.now();
        vectorHits = this.store.vectorQuery(
          generation,
          queryVector,
          resolvedScope.collectionIds,
          candidateLimit,
        );
        vectorMs = performance.now() - vectorStarted;
      }

      const ranked = fuseRrf(lexicalHits, vectorHits, {
        rrfK: effective.rrfK,
        lexicalWeight: effective.weights.lexical / 100,
        vectorWeight: effective.weights.vector / 100,
      });
      const scope = new Set(resolvedScope.collectionIds);
      const results: SearchResult[] = [];
      for (const candidate of ranked) {
        if (results.length >= effective.limit) break;
        const chunk = this.store.getChunk(generation.id, candidate.chunkId);
        if (!chunk) continue;
        if (!scope.has(chunk.collectionId)) continue;
        const document = this.store.getDocument(chunk.documentId);
        if (!document || document.status !== 'active') continue;
        if (document.contentVersion !== chunk.documentVersion) continue;
        const collection = this.store.getCollection(chunk.collectionId);
        if (!collection || collection.status !== 'active') continue;
        this.assertChunkOffsets(document, chunk);
        const bounded = truncate(chunk.text, SEARCH_LIMITS.snippetChars);
        results.push({
          chunkId: chunk.id,
          documentId: chunk.documentId,
          collectionId: chunk.collectionId,
          documentTitle: document.title,
          collectionName: collection.name,
          documentVersion: chunk.documentVersion,
          ordinal: chunk.ordinal,
          startOffset: chunk.startOffset,
          endOffset: chunk.endOffset,
          text: bounded.text,
          truncated: bounded.truncated,
          score: candidate.score,
          ranks: candidate.ranks,
        });
      }

      const descriptor = provider?.descriptor;
      return {
        results,
        meta: {
          query,
          mode: policy.mode,
          resolvedScope,
          limit: effective.limit,
          limitSource: effective.limitSource,
          index: {
            generationId: generation.id,
            fingerprint: generation.fingerprint,
            model: generation.model,
            dimensions: generation.dimensions,
            chunkStrategy: generation.chunkStrategy,
            stale,
          },
          fusion: {
            method: 'rrf',
            rrfK: effective.rrfK,
            candidateLimit,
            weights: effective.weights,
          },
          policy: { ...policy },
          rerank: { configured: false, status: 'not_configured' },
          generation: { calls: 0 },
          embedding: {
            required: policy.mode !== 'lexical',
            providerId: descriptor?.id ?? null,
            model: descriptor?.model ?? null,
            dimensions: descriptor?.dimensions ?? null,
            fingerprint: descriptor?.fingerprint ?? null,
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

  read(input: {
    documentId: string;
    chunkId?: string;
    maxChars?: number;
    /** Zero-based offset into the original document content. Only valid without chunkId. */
    startOffset?: number;
    /** Expected source version, mandatory for a nonzero document offset. */
    documentVersion?: number;
  }): ReadResponse {
    if (!input.documentId) throw new AtlasError('INVALID_ARGUMENT', 'document_id is required');
    if (input.chunkId && input.startOffset !== undefined) {
      throw new AtlasError('INVALID_ARGUMENT', 'start_offset cannot be combined with chunk_id');
    }
    if (input.documentVersion !== undefined && (!Number.isSafeInteger(input.documentVersion) || input.documentVersion < 1)) {
      throw new AtlasError('INVALID_ARGUMENT', 'document_version must be a positive integer');
    }
    if (input.startOffset !== undefined && input.startOffset > 0 && input.documentVersion === undefined) {
      throw new AtlasError('INVALID_ARGUMENT', 'document_version is required when continuing a document read');
    }
    return this.store.read(() => {
      const maxChars = clampInt(
        input.maxChars,
        SEARCH_LIMITS.defaultReadChars,
        1,
        SEARCH_LIMITS.maxReadChars,
      );
      const document = this.store.getActiveDocument(input.documentId);
      if (!document) {
        throw new AtlasError('NOT_FOUND', 'document is not available', { documentId: input.documentId });
      }

      if (input.documentVersion !== undefined && input.documentVersion !== document.contentVersion) {
        throw new AtlasError('SOURCE_CHANGED', 'document version changed; restart the read or search again', {
          documentId: document.id,
          expectedVersion: input.documentVersion,
          currentVersion: document.contentVersion,
        });
      }

      if (input.chunkId) {
        const generation = this.store.getActiveGeneration();
        if (!generation) throw new AtlasError('INDEX_NOT_READY', 'no index generation has been published for this database');
        const candidate = this.store.getChunk(generation.id, input.chunkId);
        if (
          !candidate ||
          candidate.documentId !== document.id ||
          candidate.collectionId !== document.collectionId ||
          candidate.documentVersion !== document.contentVersion
        ) {
          throw new AtlasError('NOT_FOUND', 'chunk is not part of the current document version', {
            documentId: input.documentId,
            chunkId: input.chunkId,
          });
        }
        this.assertChunkOffsets(document, candidate);
        const bounded = truncate(candidate.text, maxChars);
        return {
          document: readDocumentSummary(document),
          chunk: {
            id: candidate.id,
            ordinal: candidate.ordinal,
            startOffset: candidate.startOffset,
            endOffset: candidate.endOffset,
            text: bounded.text,
          },
          content: null,
          truncated: bounded.truncated,
          maxChars,
          range: {
            startOffset: candidate.startOffset,
            endOffset: candidate.startOffset + bounded.text.length,
          },
          nextOffset: bounded.truncated ? candidate.startOffset + bounded.text.length : null,
        };
      }

      const startOffset = readStartOffset(input.startOffset, document.content.length);
      const bounded = truncate(document.content.slice(startOffset), maxChars);
      return {
        document: readDocumentSummary(document),
        chunk: null,
        content: bounded.text,
        truncated: bounded.truncated,
        maxChars,
        range: { startOffset, endOffset: startOffset + bounded.text.length },
        nextOffset: bounded.truncated ? startOffset + bounded.text.length : null,
      };
    });
  }

  private assertChunkOffsets(document: DocumentRecord, chunk: ChunkRecord): void {
    if (
      chunk.startOffset < 0 ||
      chunk.endOffset < chunk.startOffset ||
      chunk.endOffset > document.content.length ||
      document.content.slice(chunk.startOffset, chunk.endOffset) !== chunk.text
    ) {
      throw new AtlasError('DATA_INTEGRITY', 'index chunk offsets do not address the current source document', {
        documentId: document.id,
        chunkId: chunk.id,
      });
    }
  }

  stats(): ReturnType<AtlasStore['stats']> {
    return this.store.stats();
  }
}
