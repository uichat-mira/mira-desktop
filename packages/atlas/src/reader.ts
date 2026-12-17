import { SEARCH_LIMITS } from './config.ts';
import { AtlasError } from './errors.ts';
import type { EmbeddingProvider } from './embeddings.ts';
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
    mode: 'hybrid';
    resolvedScope: ResolvedScope;
    limit: number;
    index: {
      generationId: string;
      fingerprint: string;
      model: string;
      dimensions: number;
      chunkStrategy: string;
      stale: boolean;
    };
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

  async search(request: { query: string; scope?: SearchScope; limit?: number }): Promise<SearchResponse> {
    const provider = this.provider;
    if (!provider) throw new AtlasError('EMBEDDING_NOT_CONFIGURED', 'search requires an explicitly configured embedding provider');
    const query = request.query?.trim() ?? '';
    if (!query) throw new AtlasError('INVALID_ARGUMENT', 'query must not be empty');
    const limit = clampInt(request.limit, SEARCH_LIMITS.defaultResults, 1, SEARCH_LIMITS.maxResults);
    const started = performance.now();

    // Reject before any provider call when the database has no compatible index.
    this.store.read(() => this.activeGenerationFor(provider));
    let resolvedScope = this.store.read(() => this.resolveScope(request.scope));
    if (resolvedScope.collectionIds.length === 0) {
      return this.emptyResponse(query, resolvedScope, limit, started, provider);
    }

    const statsBefore = provider.stats;
    const embeddingStarted = performance.now();
    const [queryVector] = await provider.embed([query]);
    const embeddingMs = performance.now() - embeddingStarted;
    const statsAfter = provider.stats;
    if (!queryVector || queryVector.length !== provider.descriptor.dimensions) {
      throw new AtlasError('EMBEDDING_FAILED', 'query embedding dimensions do not match the provider');
    }

    const tokens = tokenize(query);
    const expression = tokens.length > 0 ? tokens.map(quoteFtsToken).join(' OR ') : null;

    return this.store.read(() => {
      // Re-check after the asynchronous embedding call: scope or model may
      // have changed while the provider was running.
      const generation = this.activeGenerationFor(provider);
      resolvedScope = this.resolveScope(request.scope);
      const stale = this.store.hasStaleDocuments(generation);
      const candidateLimit = Math.min(
        Math.max(limit * 5, SEARCH_LIMITS.defaultCandidates),
        SEARCH_LIMITS.maxCandidates,
      );

      let lexicalHits: Array<{ chunkId: string; score: number }> = [];
      let lexicalMs = 0;
      if (expression) {
        const lexicalStarted = performance.now();
        lexicalHits = this.store.ftsQuery(
          generation.id,
          expression,
          resolvedScope.collectionIds,
          candidateLimit,
        );
        lexicalMs = performance.now() - lexicalStarted;
      }

      const vectorStarted = performance.now();
      const vectorHits = this.store.vectorQuery(
        generation,
        queryVector,
        resolvedScope.collectionIds,
        candidateLimit,
      );
      const vectorMs = performance.now() - vectorStarted;

      const ranked = fuseRrf(lexicalHits, vectorHits);
      const scope = new Set(resolvedScope.collectionIds);
      const results: SearchResult[] = [];
      for (const candidate of ranked) {
        if (results.length >= limit) break;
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

      return {
        results,
        meta: {
          query,
          mode: 'hybrid',
          resolvedScope,
          limit,
          index: {
            generationId: generation.id,
            fingerprint: generation.fingerprint,
            model: generation.model,
            dimensions: generation.dimensions,
            chunkStrategy: generation.chunkStrategy,
            stale,
          },
          fusion: { method: 'rrf', rrfK: RRF_K, candidateLimit },
          rerank: { configured: false, status: 'not_configured' },
          generation: { calls: 0 },
          embedding: {
            providerId: provider.descriptor.id,
            model: provider.descriptor.model,
            dimensions: provider.descriptor.dimensions,
            fingerprint: provider.descriptor.fingerprint,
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
    resolvedScope: ResolvedScope,
    limit: number,
    started: number,
    provider: EmbeddingProvider,
  ): SearchResponse {
    const generation = this.store.getActiveGeneration();
    const descriptor = provider.descriptor;
    return {
      results: [],
      meta: {
        query,
        mode: 'hybrid',
        resolvedScope,
        limit,
        index: {
          generationId: generation?.id ?? '',
          fingerprint: generation?.fingerprint ?? descriptor.fingerprint,
          model: generation?.model ?? descriptor.model,
          dimensions: generation?.dimensions ?? descriptor.dimensions,
          chunkStrategy: generation?.chunkStrategy ?? '',
          stale: generation ? this.store.hasStaleDocuments(generation) : false,
        },
        fusion: { method: 'rrf', rrfK: RRF_K, candidateLimit: 0 },
        rerank: { configured: false, status: 'not_configured' },
        generation: { calls: 0 },
        embedding: {
          providerId: descriptor.id,
          model: descriptor.model,
          dimensions: descriptor.dimensions,
          fingerprint: descriptor.fingerprint,
          providerRequests: 0,
          textsSent: 0,
          cacheHits: 0,
        },
        timings: { embeddingMs: 0, lexicalMs: 0, vectorMs: 0, totalMs: performance.now() - started },
      },
    };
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
