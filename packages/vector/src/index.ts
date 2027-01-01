import crypto from 'node:crypto';
export { tokenize } from './tokenizer.ts';

export class EmbeddingError extends Error {
  readonly code: 'EMBEDDING_FAILED' | 'EMBEDDING_NOT_CONFIGURED';
  readonly details: Record<string, unknown>;
  constructor(code: EmbeddingError['code'], message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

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
  /** Upper bound for one remote request, for callers that revalidate per send. */
  readonly maxBatchSize?: number;
  embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]>;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function modelFingerprint(input: {
  id: string;
  model: string;
  dimensions: number;
  endpointIdentity?: string;
}, profile?: { prefix: string; strategy: string }): string {
  const { id, model, dimensions, endpointIdentity } = input;
  if (!id || !model) {
    throw new EmbeddingError('EMBEDDING_NOT_CONFIGURED', 'embedding provider id and model must not be empty');
  }
  if (!Number.isInteger(dimensions) || dimensions <= 0 || dimensions > 8192) {
    throw new EmbeddingError('EMBEDDING_NOT_CONFIGURED', 'embedding dimensions must be an integer in 1..8192');
  }
  const endpoint = endpointIdentity ? `/endpoint-${sha256Hex(endpointIdentity)}` : '';
  const version = profile ? `/${profile.strategy}` : '';
  return `${profile?.prefix ?? 'embedding'}/${id}/${model}/d${dimensions}/v1${version}${endpoint}`;
}
