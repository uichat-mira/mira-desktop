import { obj, str, int } from '@earendil-works/pi-schema';
import { EmbeddingError, modelFingerprint, sha256Hex, type EmbeddingProvider, type EmbeddingDescriptor, type EmbeddingProviderStats } from '@ui-chat-mira/vector';
import { CloudflareEmbeddingProvider as Cloudflare, OpenAiCompatibleEmbeddingProvider as Compatible } from '@ui-chat-mira/vector/cloud';
import { CHUNK_STRATEGY } from './config.ts';
import { AtlasError } from './errors.ts';
import type { AtlasDatabase } from './db.ts';

export { sha256Hex, type EmbeddingProvider, type EmbeddingDescriptor, type EmbeddingProviderStats };
export const embeddingDescriptorSchema = obj({
  id: str({minLength:1}), model: str({minLength:1}),
  dimensions: int({minimum:1,maximum:8192}), fingerprint: str({minLength:1}),
});

function atlasFailure(error: unknown): never {
  if (error instanceof EmbeddingError) throw new AtlasError(error.code, error.message, error.details);
  throw error;
}

// Preserve existing index and cache identities, including the chunk strategy.
export function buildEmbeddingFingerprint(input: Parameters<typeof modelFingerprint>[0]): string {
  try {
    return modelFingerprint(input, { prefix: 'atlas', strategy: CHUNK_STRATEGY.id });
  } catch (error) { return atlasFailure(error); }
}

class AtlasEmbedding implements EmbeddingProvider {
  private readonly inner: EmbeddingProvider;
  constructor(create: () => EmbeddingProvider) {
    try { this.inner = create(); }
    catch (error) { atlasFailure(error); }
  }
  get descriptor() { return this.inner.descriptor; }
  get stats() { return this.inner.stats; }
  get maxBatchSize() { return this.inner.maxBatchSize; }
  async embed(input: string[], signal?: AbortSignal) {
    try { return await this.inner.embed(input, signal); }
    catch (error) { return atlasFailure(error); }
  }
}

export class CloudflareEmbeddingProvider extends AtlasEmbedding {
  constructor(options: ConstructorParameters<typeof Cloudflare>[0]) {
    super(() => new Cloudflare(options, buildEmbeddingFingerprint));
  }
}

export class OpenAiCompatibleEmbeddingProvider extends AtlasEmbedding {
  constructor(options: ConstructorParameters<typeof Compatible>[0]) {
    super(() => new Compatible(options, buildEmbeddingFingerprint));
  }
}

/**
 * Content-addressed embedding cache keyed by provider fingerprint and text
 * hash. A changed model, dimension, endpoint or chunk strategy therefore can
 * never reuse another generation's vectors. Cache writes happen outside the
 * index write transaction; concurrent cold misses in distinct processes may
 * both request the provider (no cross-process single-flight).
 */
export class CachedEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly cacheHits = { value: 0 };
  private readonly inner: EmbeddingProvider;
  private readonly database: AtlasDatabase;

  constructor(inner: EmbeddingProvider, database: AtlasDatabase) {
    this.inner = inner;
    this.database = database;
    this.descriptor = inner.descriptor;
  }

  get stats(): EmbeddingProviderStats {
    return {
      providerRequests: this.inner.stats.providerRequests,
      textsSent: this.inner.stats.textsSent,
      cacheHits: this.cacheHits.value,
    };
  }

  private getCached(textHash: string): Float32Array | null {
    const row = this.database.db
      .prepare('SELECT dimensions, vector FROM embedding_cache WHERE fingerprint = ? AND text_hash = ?')
      .get(this.descriptor.fingerprint, textHash) as { dimensions: number; vector: Uint8Array } | undefined;
    if (!row) return null;
    if (Number(row.dimensions) !== this.descriptor.dimensions) {
      throw new AtlasError('DATA_INTEGRITY', 'cached embedding dimensions do not match its fingerprint');
    }
    return new Float32Array(row.vector.buffer, row.vector.byteOffset, row.dimensions);
  }

  private putCached(textHash: string, vector: Float32Array): void {
    this.database.db
      .prepare(
        `INSERT INTO embedding_cache(fingerprint, text_hash, dimensions, vector, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(fingerprint, text_hash) DO UPDATE SET
           dimensions = excluded.dimensions, vector = excluded.vector`,
      )
      .run(
        this.descriptor.fingerprint,
        textHash,
        vector.length,
        new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength),
        new Date().toISOString(),
      );
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    signal?.throwIfAborted();
    if (texts.length === 0) return [];
    const hashByText = new Map<string, string>();
    for (const text of texts) hashByText.set(text, sha256Hex(text));

    const resolved = new Map<string, Float32Array>();
    const missing: string[] = [];
    for (const [text, hash] of hashByText) {
      const cached = this.getCached(hash);
      if (cached) {
        resolved.set(text, cached);
        this.cacheHits.value += 1;
      } else {
        missing.push(text);
      }
    }
    if (missing.length > 0) {
      const vectors = await this.inner.embed(missing, signal);
      if (vectors.length !== missing.length) {
        throw new AtlasError('EMBEDDING_FAILED', 'embedding provider returned the wrong number of vectors');
      }
      for (let index = 0; index < missing.length; index += 1) {
        const text = missing[index];
        const vector = vectors[index];
        if (vector.length !== this.descriptor.dimensions) {
          throw new AtlasError('EMBEDDING_FAILED', 'embedding provider returned the wrong dimensions', {
            expected: this.descriptor.dimensions,
            received: vector.length,
          });
        }
        this.putCached(hashByText.get(text)!, vector);
        resolved.set(text, vector);
      }
    }
    return texts.map((text) => resolved.get(text)!);
  }
}

/**
 * Resolve an explicitly configured real provider. There is no deterministic or
 * mock fallback in production: missing configuration, unknown providers and
 * cloud egress without opt-in all fail closed.
 */
export function createEmbeddingFromEnv(env: NodeJS.ProcessEnv = process.env): EmbeddingProvider {
  const providerId = (env.ATLAS_EMBED_PROVIDER ?? '').trim().toLowerCase();
  if (!providerId) {
    throw new AtlasError(
      'EMBEDDING_NOT_CONFIGURED',
      'ATLAS_EMBED_PROVIDER is required (cloudflare or openai-compatible); Atlas ships no fake default model',
    );
  }
  if (env.ATLAS_ALLOW_CLOUD_TEXT_EGRESS !== '1') {
    throw new AtlasError(
      'EMBEDDING_NOT_CONFIGURED',
      'cloud model use requires explicit ATLAS_ALLOW_CLOUD_TEXT_EGRESS=1 consent for text egress',
    );
  }
  if (providerId === 'cloudflare') {
    const { ATLAS_CF_ACCOUNT_ID: accountId, ATLAS_CF_API_TOKEN: apiToken } = env;
    if (!accountId || !apiToken) {
      throw new AtlasError('EMBEDDING_NOT_CONFIGURED', 'Cloudflare embedding requires ATLAS_CF_ACCOUNT_ID and ATLAS_CF_API_TOKEN');
    }
    return new CloudflareEmbeddingProvider({
      accountId, apiToken,
      model: env.ATLAS_CF_EMBED_MODEL,
      dimensions: Number(env.ATLAS_CF_EMBED_DIM ?? '1024'),
    });
  }
  if (providerId === 'openai-compatible' || providerId === 'openai') {
    const { ATLAS_OPENAI_BASE_URL: baseUrl, ATLAS_OPENAI_API_KEY: apiKey, ATLAS_OPENAI_EMBED_MODEL: model } = env;
    if (!baseUrl || !model || !apiKey?.trim()) {
      throw new AtlasError(
        'EMBEDDING_NOT_CONFIGURED',
        'OpenAI-compatible embedding requires ATLAS_OPENAI_BASE_URL, ATLAS_OPENAI_EMBED_MODEL and ATLAS_OPENAI_API_KEY',
      );
    }
    return new OpenAiCompatibleEmbeddingProvider({
      baseUrl, apiKey, model,
      dimensions: Number(env.ATLAS_OPENAI_EMBED_DIM ?? '0'),
    });
  }
  throw new AtlasError('EMBEDDING_NOT_CONFIGURED', `unknown ATLAS_EMBED_PROVIDER: ${providerId}`, {
    allowed: ['cloudflare', 'openai-compatible'],
  });
}

export interface OptionalProviderResult {
  provider: EmbeddingProvider | null;
  note: string;
}

/** CLI helper: absent provider configuration is allowed for management-only commands. */
export function createEmbeddingFromEnvIfConfigured(env: NodeJS.ProcessEnv = process.env): OptionalProviderResult {
  if (!(env.ATLAS_EMBED_PROVIDER ?? '').trim()) {
    return {
      provider: null,
      note: 'ATLAS_EMBED_PROVIDER is not set; source assets are stored but indexing requires explicit provider configuration',
    };
  }
  return { provider: createEmbeddingFromEnv(env), note: 'provider configured explicitly' };
}
