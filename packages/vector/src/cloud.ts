import { embedMany } from 'ai';
import { OpenAICompatibleEmbeddingModel } from '@ai-sdk/openai-compatible';
import { arr, compile, int, num, obj, str } from '@earendil-works/pi-schema';
import { EmbeddingError, modelFingerprint, type EmbeddingDescriptor, type EmbeddingProvider, type EmbeddingProviderStats } from './index.ts';

const OPENAI_BATCH_SIZE = 32;
const CLOUDFLARE_BATCH_SIZE = 10;
const REQUEST_TIMEOUT_MS = 30_000;

const indexedEmbeddingResponse = compile(obj({
  data: arr(obj({index:int({minimum:0}),embedding:arr(num())},{open:true})),
},{open:true}));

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
    throw new EmbeddingError('EMBEDDING_FAILED', 'embedding vector shape, dimension or numeric values invalid', {
      configured: dimensions,
      received: Array.isArray(values) ? values.length : null,
    });
  }
  const vector = Float32Array.from(values);
  if (!vector.some((value) => value !== 0)) {
    throw new EmbeddingError('EMBEDDING_FAILED', 'embedding vector is all zero');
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
    throw new EmbeddingError('EMBEDDING_FAILED', `embedding request failed: ${redact(message, secrets)}`, {
      urlHost: new URL(url).host,
    });
  }
  // Error bodies may echo credentials or caller text; never publish them.
  const text = response.ok ? await response.text() : '';
  return { status: response.status, ok: response.ok, body: text };
}

/** Cloudflare Workers AI embeddings (BGE-M3 first candidate). */
export class CloudflareEmbeddingProvider implements EmbeddingProvider {
  readonly maxBatchSize = CLOUDFLARE_BATCH_SIZE;
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  private readonly accountId: string;
  private readonly apiToken: string;

  constructor(options: { accountId: string; apiToken: string; model?: string; dimensions?: number }, fingerprint = modelFingerprint) {
    if (!options.accountId || !options.apiToken) {
      throw new EmbeddingError(
        'EMBEDDING_NOT_CONFIGURED',
        'Cloudflare embedding requires an account ID and API token',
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
      fingerprint: fingerprint({ id: 'cloudflare', model, dimensions }),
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
      throw new EmbeddingError('EMBEDDING_FAILED', `Cloudflare embedding HTTP ${payload.status}`, {
        status: payload.status,
      });
    }
    let parsed: { result?: { data?: number[][] }; success?: boolean };
    try {
      parsed = JSON.parse(payload.body) as typeof parsed;
    } catch {
      throw new EmbeddingError('EMBEDDING_FAILED', 'Cloudflare embedding returned non-JSON body', {
        status: payload.status,
      });
    }
    const data = parsed.result?.data;
    if (parsed.success !== true || !Array.isArray(data) || data.length !== texts.length) {
      throw new EmbeddingError('EMBEDDING_FAILED', 'Cloudflare embedding response shape mismatch', {
        expected: texts.length,
        received: Array.isArray(data) ? data.length : null,
      });
    }
    return data.map((values) => decodeVector(values, this.descriptor.dimensions));
  }
}

/** OpenAI-compatible embedding endpoint. */
export class OpenAiCompatibleEmbeddingProvider implements EmbeddingProvider {
  readonly maxBatchSize = OPENAI_BATCH_SIZE;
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
  }, fingerprint = modelFingerprint) {
    if (!options.baseUrl || !options.model || !options.apiKey.trim()) {
      throw new EmbeddingError(
        'EMBEDDING_NOT_CONFIGURED',
        'OpenAI-compatible embedding requires a base URL, model and API key',
      );
    }
    let endpoint: URL;
    try {
      endpoint = new URL(options.baseUrl);
    } catch {
      throw new EmbeddingError('EMBEDDING_NOT_CONFIGURED', 'invalid OpenAI-compatible embedding base URL');
    }
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      throw new EmbeddingError(
        'EMBEDDING_NOT_CONFIGURED',
        'embedding base URL must use HTTPS without embedded credentials, query or fragment',
      );
    }
    modelFingerprint({
      id: options.id ?? 'openai-compatible',
      model: options.model,
      dimensions: options.dimensions,
    });
    this.baseUrl = endpoint.href.replace(/\/+$/, '');
    this.descriptor = {
      id: options.id ?? 'openai-compatible',
      model: options.model,
      dimensions: options.dimensions,
      fingerprint: fingerprint({
        id: options.id ?? 'openai-compatible',
        model: options.model,
        dimensions: options.dimensions,
        endpointIdentity: this.baseUrl,
      }),
    };
    this.model = new OpenAICompatibleEmbeddingModel(options.model, {
      provider: 'vector.openai-compatible',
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
          throw new EmbeddingError('EMBEDDING_FAILED', 'invalid SDK embedding batch');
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
          throw new EmbeddingError('EMBEDDING_FAILED', 'embedding response shape mismatch');
        }
        const ordered = [...parsed.data].sort((a,b)=>a.index-b.index);
        if (ordered.some((item,index)=>item.index!==index)) {
          throw new EmbeddingError('EMBEDDING_FAILED', 'embedding response has missing, duplicate or invalid index');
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
        throw new EmbeddingError('EMBEDDING_FAILED', 'embedding response count mismatch');
      }
      return result.embeddings.map(values=>decodeVector(values,this.descriptor.dimensions));
    } catch (error) {
      if (error instanceof EmbeddingError) throw error;
      throw new EmbeddingError('EMBEDDING_FAILED', 'OpenAI-compatible embedding request failed');
    }
  }
}
