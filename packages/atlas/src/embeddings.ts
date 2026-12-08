import crypto from 'node:crypto';
import { embedMany } from 'ai';
import { OpenAICompatibleEmbeddingModel } from '@ai-sdk/openai-compatible';
import { arr, compile, int, num, obj, str } from '@earendil-works/pi-schema';
import { CHUNK_STRATEGY } from './config.ts';
import { AtlasError } from './errors.ts';
import type { AtlasDatabase } from './db.ts';

/** Bump when the embedding contract changes without a model change. */
const EMBEDDING_CONTRACT_VERSION = 'v1';
const OPENAI_BATCH_SIZE = 32;
const CLOUDFLARE_BATCH_SIZE = 10;
const REQUEST_TIMEOUT_MS = 30_000;

export const embeddingDescriptorSchema = obj({
  id: str({minLength:1}), model: str({minLength:1}),
  dimensions: int({minimum:1,maximum:8192}), fingerprint: str({minLength:1}),
});
const indexedEmbeddingResponse = compile(obj({
  data: arr(obj({index:int({minimum:0}),embedding:arr(num())},{open:true})),
},{open:true}));

export interface EmbeddingProviderStats {
  providerRequests: number;
  textsSent: number;
  cacheHits: number;
}

export interface EmbeddingDescriptor {
  id: string;
  model: string;
  dimensions: number;
  fingerprint: string;
}

export interface EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats;
  embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]>;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function buildEmbeddingFingerprint(input: {
  id: string;
  model: string;
  dimensions: number;
  endpointIdentity?: string;
}): string {
  const { id, model, dimensions, endpointIdentity } = input;
  if (!id || !model) {
    throw new AtlasError('EMBEDDING_NOT_CONFIGURED', 'embedding provider id and model must not be empty');
  }
  if (!Number.isInteger(dimensions) || dimensions <= 0 || dimensions > 8192) {
    throw new AtlasError('EMBEDDING_NOT_CONFIGURED', 'embedding dimensions must be an integer in 1..8192');
  }
  const endpoint = endpointIdentity ? `/endpoint-${sha256Hex(endpointIdentity)}` : '';
  return `atlas/${id}/${model}/d${dimensions}/${EMBEDDING_CONTRACT_VERSION}/${CHUNK_STRATEGY.id}${endpoint}`;
}

function normalize(vector: Float32Array): Float32Array {
  let norm = 0;
  for (const value of vector) norm += value * value;
  const length = Math.sqrt(norm);
  if (length === 0) return vector;
  for (let index = 0; index < vector.length; index += 1) vector[index] = vector[index] / length;
  return vector;
}

// Validate before coercion to Float32Array: JSON null, strings, NaN or
// overflow must never become apparently valid indexed vectors.
function decodeVector(values: unknown, dimensions: number): Float32Array {
  if (
    !Array.isArray(values) ||
    values.length !== dimensions ||
    !values.every(
      (value) => typeof value === 'number' && Number.isFinite(value) && Number.isFinite(Math.fround(value)),
    )
  ) {
    throw new AtlasError('EMBEDDING_FAILED', 'embedding vector shape, dimension or numeric values invalid', {
      configured: dimensions,
      received: Array.isArray(values) ? values.length : null,
    });
  }
  const vector = Float32Array.from(values);
  if (!vector.some((value) => value !== 0)) {
    throw new AtlasError('EMBEDDING_FAILED', 'embedding vector is all zero');
  }
  return normalize(vector);
}

function redact(message: string, secrets: Array<string | undefined>): string {
  let result = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) result = result.split(secret).join('[redacted]');
  }
  return result;
}

interface HttpResponsePayload {
  status: number;
  ok: boolean;
  body: string;
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  secrets: Array<string | undefined>,
  signal?: AbortSignal,
): Promise<HttpResponsePayload> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new AtlasError('EMBEDDING_FAILED', `embedding request failed: ${redact(message, secrets)}`, {
      urlHost: new URL(url).host,
    });
  }
  // Error bodies may echo credentials or caller text; never publish them.
  const text = response.ok ? await response.text() : '';
  return { status: response.status, ok: response.ok, body: text };
}

/** Cloudflare Workers AI embeddings (BGE-M3 first candidate). */
export class CloudflareEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  private readonly accountId: string;
  private readonly apiToken: string;

  constructor(options: { accountId: string; apiToken: string; model?: string; dimensions?: number }) {
    if (!options.accountId || !options.apiToken) {
      throw new AtlasError(
        'EMBEDDING_NOT_CONFIGURED',
        'Cloudflare embedding requires ATLAS_CF_ACCOUNT_ID and ATLAS_CF_API_TOKEN',
      );
    }
    const model = options.model ?? '@cf/baai/bge-m3';
    const dimensions = options.dimensions ?? 1024;
    this.accountId = options.accountId;
    this.apiToken = options.apiToken;
    this.descriptor = {
      id: 'cloudflare',
      model,
      dimensions,
      fingerprint: buildEmbeddingFingerprint({ id: 'cloudflare', model, dimensions }),
    };
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    const result: Float32Array[] = [];
    for (let offset = 0; offset < texts.length; offset += CLOUDFLARE_BATCH_SIZE) {
      signal?.throwIfAborted();
      result.push(...await this.embedBatch(texts.slice(offset, offset + CLOUDFLARE_BATCH_SIZE), signal));
    }
    return result;
  }

  private async embedBatch(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    this.stats.providerRequests += 1;
    this.stats.textsSent += texts.length;
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.descriptor.model}`;
    const payload = await postJson(
      url,
      { authorization: `Bearer ${this.apiToken}` },
      { text: texts },
      [this.apiToken],
      signal,
    );
    if (!payload.ok) {
      throw new AtlasError('EMBEDDING_FAILED', `Cloudflare embedding HTTP ${payload.status}`, {
        status: payload.status,
      });
    }
    let parsed: { result?: { data?: number[][] }; success?: boolean };
    try {
      parsed = JSON.parse(payload.body) as typeof parsed;
    } catch {
      throw new AtlasError('EMBEDDING_FAILED', 'Cloudflare embedding returned non-JSON body', {
        status: payload.status,
      });
    }
    const data = parsed.result?.data;
    if (parsed.success !== true || !Array.isArray(data) || data.length !== texts.length) {
      throw new AtlasError('EMBEDDING_FAILED', 'Cloudflare embedding response shape mismatch', {
        expected: texts.length,
        received: Array.isArray(data) ? data.length : null,
      });
    }
    return data.map((values) => decodeVector(values, this.descriptor.dimensions));
  }
}

/** OpenAI-compatible embedding endpoint. */
export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  private readonly baseUrl: string;
  private readonly model: OpenAICompatibleEmbeddingModel;

  constructor(options: {
    baseUrl: string;
    apiKey: string;
    model: string;
    dimensions: number;
    id?: string;
  }) {
    if (!options.baseUrl || !options.model || !options.apiKey.trim()) {
      throw new AtlasError(
        'EMBEDDING_NOT_CONFIGURED',
        'OpenAI-compatible embedding requires ATLAS_OPENAI_BASE_URL, ATLAS_OPENAI_EMBED_MODEL and ATLAS_OPENAI_API_KEY',
      );
    }
    let endpoint: URL;
    try {
      endpoint = new URL(options.baseUrl);
    } catch {
      throw new AtlasError('EMBEDDING_NOT_CONFIGURED', 'invalid OpenAI-compatible embedding base URL');
    }
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new AtlasError(
        'EMBEDDING_NOT_CONFIGURED',
        'embedding base URL must use HTTPS without embedded credentials, query or fragment',
      );
    }
    buildEmbeddingFingerprint({
      id: options.id ?? 'openai-compatible',
      model: options.model,
      dimensions: options.dimensions,
    });
    this.baseUrl = endpoint.href.replace(/\/+$/, '');
    this.descriptor = {
      id: options.id ?? 'openai-compatible',
      model: options.model,
      dimensions: options.dimensions,
      fingerprint: buildEmbeddingFingerprint({
        id: options.id ?? 'openai-compatible',
        model: options.model,
        dimensions: options.dimensions,
        endpointIdentity: this.baseUrl,
      }),
    };
    this.model = new OpenAICompatibleEmbeddingModel(options.model, {
      provider: 'atlas.openai-compatible',
      url: ({path}) => this.baseUrl + path,
      headers: () => ({authorization: `Bearer ${options.apiKey}`}),
      maxEmbeddingsPerCall: OPENAI_BATCH_SIZE,
      supportsParallelCalls: false,
      fetch: async (url, init) => {
        init?.signal?.throwIfAborted();
        // SDK 3.0.5 discards response indexes. Guard the wire response before
        // SDK parsing; the ordered vector must correspond to the source text.
        const request = JSON.parse(String(init?.body)) as {input?:unknown};
        if (!Array.isArray(request.input) || request.input.length > OPENAI_BATCH_SIZE) {
          throw new AtlasError('EMBEDDING_FAILED', 'invalid SDK embedding batch');
        }
        this.stats.providerRequests += 1;
        this.stats.textsSent += request.input.length;
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
        const response = await fetch(url, {
          ...init, redirect: 'error',
          signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
        });
        if (!response.ok) {
          // Never allow a provider error body (which may echo source text or
          // credentials) into SDK exceptions or persistent failure diagnostics.
          return new Response(JSON.stringify({error:{message:'embedding provider rejected request'}}),
            {status:response.status, headers:{'content-type':'application/json'}});
        }
        const parsed: unknown = await response.json();
        if (!indexedEmbeddingResponse.check(parsed) || parsed.data.length !== request.input.length) {
          throw new AtlasError('EMBEDDING_FAILED', 'embedding response shape mismatch');
        }
        const ordered = [...parsed.data].sort((a,b)=>a.index-b.index);
        if (ordered.some((item,index)=>item.index!==index)) {
          throw new AtlasError('EMBEDDING_FAILED', 'embedding response has missing, duplicate or invalid index');
        }
        // Validate in Float32 before the SDK discards indexes. Never pass
        // provider response metadata through to the application.
        for (const item of ordered) decodeVector(item.embedding, this.descriptor.dimensions);
        return new Response(JSON.stringify({data:ordered.map(({embedding})=>({embedding}))}),
          {status:200,headers:{'content-type':'application/json'}});
      },
    });
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    signal?.throwIfAborted();
    if (texts.length === 0) return [];
    try {
      const result = await embedMany({
        model:this.model, values:texts, maxParallelCalls:1, maxRetries:0, abortSignal:signal,
      });
      if (result.embeddings.length !== texts.length) {
        throw new AtlasError('EMBEDDING_FAILED', 'embedding response count mismatch');
      }
      return result.embeddings.map(values=>decodeVector(values,this.descriptor.dimensions));
    } catch (error) {
      if (error instanceof AtlasError) throw error;
      throw new AtlasError('EMBEDDING_FAILED', 'OpenAI-compatible embedding request failed');
    }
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
    return new CloudflareEmbeddingProvider({
      accountId: env.ATLAS_CF_ACCOUNT_ID ?? '',
      apiToken: env.ATLAS_CF_API_TOKEN ?? '',
      model: env.ATLAS_CF_EMBED_MODEL,
      dimensions: Number(env.ATLAS_CF_EMBED_DIM ?? '1024'),
    });
  }
  if (providerId === 'openai-compatible' || providerId === 'openai') {
    return new OpenAiCompatibleEmbeddingProvider({
      baseUrl: env.ATLAS_OPENAI_BASE_URL ?? '',
      apiKey: env.ATLAS_OPENAI_API_KEY ?? '',
      model: env.ATLAS_OPENAI_EMBED_MODEL ?? '',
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
