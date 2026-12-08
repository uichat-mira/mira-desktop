import crypto from 'node:crypto';
import { CHUNK_STRATEGY } from './config.ts';
import { AtlasError } from './errors.ts';
import type { AtlasStore } from './store.ts';
import { tokenize } from './tokenizer.ts';

/** Bump when the deterministic vector contract changes. */
const EMBEDDING_CONTRACT_VERSION = 'v1';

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
  embed(texts: string[]): Promise<Float32Array[]>;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function buildFingerprint(id: string, model: string, dimensions: number): string {
  return `atlas-poc/${id}/${model}/d${dimensions}/${EMBEDDING_CONTRACT_VERSION}/${CHUNK_STRATEGY.id}`;
}

function normalize(vector: Float32Array): Float32Array {
  let norm = 0;
  for (const value of vector) norm += value * value;
  const length = Math.sqrt(norm);
  if (length === 0) return vector;
  for (let i = 0; i < vector.length; i += 1) vector[i] = vector[i] / length;
  return vector;
}

/**
 * Deterministic hashing embedder for protocol/index evidence only.
 *
 * It is intentionally not a semantic model: vectors come from hashed CJK
 * bigram / Latin word tokens. CI and the offline benchmark use it to prove
 * MCP contracts, index behavior, dedupe and fusion deterministically. Metrics
 * produced with it MUST NOT be reported as real embedding quality.
 */
export class DeterministicEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };

  constructor(dimensions = 256) {
    this.descriptor = {
      id: 'deterministic',
      model: 'hash-token-v1',
      dimensions,
      fingerprint: buildFingerprint('deterministic', 'hash-token-v1', dimensions),
    };
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    this.stats.providerRequests += 1;
    this.stats.textsSent += texts.length;
    const { dimensions } = this.descriptor;
    return texts.map((text) => {
      const vector = new Float32Array(dimensions);
      for (const token of tokenize(text)) {
        const digest = crypto.createHash('sha256').update(token).digest();
        const index = digest.readUInt32BE(0) % dimensions;
        const sign = (digest[4] & 1) === 0 ? 1 : -1;
        const weight = 1 + digest[5] / 255;
        vector[index] += sign * weight;
      }
      return normalize(vector);
    });
  }
}

interface HttpResponsePayload {
  status: number;
  ok: boolean;
  body: string;
}

function redact(message: string, secrets: Array<string | undefined>): string {
  let result = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 6) result = result.split(secret).join('[redacted]');
  }
  return result;
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  secrets: Array<string | undefined>,
): Promise<HttpResponsePayload> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new AtlasError('EMBEDDING_FAILED', `embedding request failed: ${redact(message, secrets)}`, {
      urlHost: new URL(url).host,
    });
  }
  const text = await response.text();
  return { status: response.status, ok: response.ok, body: text };
}

/** Cloudflare Workers AI embeddings (BGE-M3 / Qwen3 candidates). */
export class CloudflareEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  private readonly accountId: string;
  private readonly apiToken: string;

  constructor(options: {
    accountId: string;
    apiToken: string;
    model?: string;
    dimensions?: number;
  }) {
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
      fingerprint: buildFingerprint('cloudflare', model, dimensions),
    };
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    this.stats.providerRequests += 1;
    this.stats.textsSent += texts.length;
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.descriptor.model}`;
    const payload = await postJson(
      url,
      { authorization: `Bearer ${this.apiToken}` },
      { text: texts },
      [this.apiToken],
    );
    if (!payload.ok) {
      throw new AtlasError('EMBEDDING_FAILED', `Cloudflare embedding HTTP ${payload.status}`, {
        status: payload.status,
        body: redact(payload.body.slice(0, 500), [this.apiToken]),
      });
    }
    let parsed: { result?: { data?: number[][] }; success?: boolean; errors?: unknown };
    try {
      parsed = JSON.parse(payload.body) as typeof parsed;
    } catch {
      throw new AtlasError('EMBEDDING_FAILED', 'Cloudflare embedding returned non-JSON body', {
        status: payload.status,
      });
    }
    const data = parsed.result?.data;
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new AtlasError('EMBEDDING_FAILED', 'Cloudflare embedding response shape mismatch', {
        expected: texts.length,
        received: Array.isArray(data) ? data.length : null,
        errors: parsed.errors ?? null,
      });
    }
    return data.map((values) => {
      if (values.length !== this.descriptor.dimensions) {
        throw new AtlasError(
          'EMBEDDING_FAILED',
          `Cloudflare embedding dimension mismatch: configured ${this.descriptor.dimensions}, received ${values.length}`,
          { configured: this.descriptor.dimensions, received: values.length },
        );
      }
      return normalize(Float32Array.from(values));
    });
  }
}

/** OpenAI-compatible embedding endpoint (OpenCode candidate). */
export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  private readonly baseUrl: string;
  private readonly apiKey: string;

  constructor(options: {
    baseUrl: string;
    apiKey: string;
    model: string;
    dimensions: number;
    id?: string;
  }) {
    if (!options.baseUrl || !options.model) {
      throw new AtlasError(
        'EMBEDDING_NOT_CONFIGURED',
        'OpenCode embedding requires ATLAS_OPENCODE_BASE_URL and ATLAS_OPENCODE_EMBED_MODEL',
      );
    }
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.apiKey = options.apiKey;
    this.descriptor = {
      id: options.id ?? 'opencode',
      model: options.model,
      dimensions: options.dimensions,
      fingerprint: buildFingerprint(options.id ?? 'opencode', options.model, options.dimensions),
    };
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    this.stats.providerRequests += 1;
    this.stats.textsSent += texts.length;
    const payload = await postJson(
      `${this.baseUrl}/embeddings`,
      this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {},
      { model: this.descriptor.model, input: texts },
      [this.apiKey],
    );
    if (!payload.ok) {
      throw new AtlasError('EMBEDDING_FAILED', `OpenCode embedding HTTP ${payload.status}`, {
        status: payload.status,
        body: redact(payload.body.slice(0, 500), [this.apiKey]),
      });
    }
    let parsed: { data?: Array<{ embedding?: number[] }> };
    try {
      parsed = JSON.parse(payload.body) as typeof parsed;
    } catch {
      throw new AtlasError('EMBEDDING_FAILED', 'OpenCode embedding returned non-JSON body', {
        status: payload.status,
      });
    }
    if (!Array.isArray(parsed.data) || parsed.data.length !== texts.length) {
      throw new AtlasError('EMBEDDING_FAILED', 'OpenCode embedding response shape mismatch', {
        expected: texts.length,
        received: Array.isArray(parsed.data) ? parsed.data.length : null,
      });
    }
    return parsed.data.map((item) => {
      const values = item.embedding;
      if (!Array.isArray(values)) {
        throw new AtlasError('EMBEDDING_FAILED', 'OpenCode embedding item has no embedding array');
      }
      if (values.length !== this.descriptor.dimensions) {
        throw new AtlasError(
          'EMBEDDING_FAILED',
          `OpenCode embedding dimension mismatch: configured ${this.descriptor.dimensions}, received ${values.length}`,
          { configured: this.descriptor.dimensions, received: values.length },
        );
      }
      return normalize(Float32Array.from(values));
    });
  }
}

/**
 * Content-addressed embedding cache.
 *
 * A query with the same provider fingerprint and text is embedded at most
 * once across searches, clients, and restarts because the cache lives in the
 * shared SQLite file. Provider-level stats only count real network requests.
 */
export class CachedEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly cacheHits: { value: number };
  private readonly inner: EmbeddingProvider;
  private readonly store: AtlasStore;

  constructor(inner: EmbeddingProvider, store: AtlasStore) {
    this.inner = inner;
    this.store = store;
    this.descriptor = inner.descriptor;
    this.cacheHits = { value: 0 };
  }

  get stats(): EmbeddingProviderStats {
    return {
      providerRequests: this.inner.stats.providerRequests,
      textsSent: this.inner.stats.textsSent,
      cacheHits: this.cacheHits.value,
    };
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const hashByText = new Map<string, string>();
    for (const text of texts) hashByText.set(text, sha256Hex(text));

    const resolved = new Map<string, Float32Array>();
    const missing: string[] = [];
    for (const [text, hash] of hashByText) {
      const cached = this.store.getCachedVector(this.descriptor.fingerprint, hash);
      if (cached) {
        resolved.set(text, cached);
        this.cacheHits.value += 1;
      } else {
        missing.push(text);
      }
    }
    if (missing.length > 0) {
      const vectors = await this.inner.embed(missing);
      for (let i = 0; i < missing.length; i += 1) {
        const text = missing[i];
        const vector = vectors[i];
        this.store.putCachedVector(this.descriptor.fingerprint, hashByText.get(text)!, vector);
        resolved.set(text, vector);
      }
    }
    return texts.map((text) => resolved.get(text)!);
  }
}

export interface EmbeddingProviderSelection {
  provider: EmbeddingProvider;
  note: string;
}

export function createEmbeddingFromEnv(): EmbeddingProvider {
  const requested = (process.env.ATLAS_POC_EMBED_PROVIDER ?? 'deterministic').toLowerCase();
  if (requested === 'deterministic') {
    return new DeterministicEmbeddingProvider(Number(process.env.ATLAS_POC_DIM ?? '256'));
  }
  if (requested === 'cloudflare') {
    return new CloudflareEmbeddingProvider({
      accountId: process.env.ATLAS_CF_ACCOUNT_ID ?? '',
      apiToken: process.env.ATLAS_CF_API_TOKEN ?? '',
      model: process.env.ATLAS_CF_EMBED_MODEL,
      dimensions: Number(process.env.ATLAS_CF_EMBED_DIM ?? '1024'),
    });
  }
  if (requested === 'opencode') {
    return new OpenAiCompatibleEmbeddingProvider({
      baseUrl: process.env.ATLAS_OPENCODE_BASE_URL ?? '',
      apiKey: process.env.ATLAS_OPENCODE_API_KEY ?? '',
      model: process.env.ATLAS_OPENCODE_EMBED_MODEL ?? '',
      dimensions: Number(process.env.ATLAS_OPENCODE_EMBED_DIM ?? '0'),
    });
  }
  throw new AtlasError('EMBEDDING_NOT_CONFIGURED', `unknown ATLAS_POC_EMBED_PROVIDER: ${requested}`, {
    allowed: ['deterministic', 'cloudflare', 'opencode'],
  });
}

export function vectorTableName(fingerprint: string, layout: 'shared' | 'per-collection', collectionId?: string): string {
  const hash = sha256Hex(fingerprint).slice(0, 12);
  if (layout === 'shared') return `vec_${hash}_shared`;
  if (!collectionId) throw new Error('collectionId required for per-collection vector tables');
  return `vec_${hash}_c_${sha256Hex(collectionId).slice(0, 10)}`;
}
