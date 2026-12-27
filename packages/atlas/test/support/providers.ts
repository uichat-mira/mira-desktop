import crypto from 'node:crypto';
import {
  buildEmbeddingFingerprint,
  type EmbeddingDescriptor,
  type EmbeddingProvider,
  type EmbeddingProviderStats,
} from '../../src/embeddings.ts';
import { tokenize } from '@ui-chat-mira/vector/tokenizer';

function normalize(vector: Float32Array): Float32Array {
  let norm = 0;
  for (const value of vector) norm += value * value;
  const length = Math.sqrt(norm);
  if (length === 0) return vector;
  for (let index = 0; index < vector.length; index += 1) vector[index] /= length;
  return vector;
}

/**
 * Deterministic hashed vectors for tests only. This is deliberately outside
 * src/ so the production package cannot fall back to a fake model.
 */
export class DeterministicTestProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };

  constructor(dimensions = 256, id = 'test-deterministic', model = 'hash-token-v1') {
    this.descriptor = {
      id,
      model,
      dimensions,
      fingerprint: buildEmbeddingFingerprint({ id, model, dimensions }),
    };
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    this.stats.providerRequests += 1;
    this.stats.textsSent += texts.length;
    return texts.map((text) => {
      const vector = new Float32Array(this.descriptor.dimensions);
      for (const token of tokenize(text)) {
        const digest = crypto.createHash('sha256').update(token).digest();
        const index = digest.readUInt32BE(0) % this.descriptor.dimensions;
        const sign = (digest[4] & 1) === 0 ? 1 : -1;
        vector[index] += sign * (1 + digest[5] / 255);
      }
      return normalize(vector);
    });
  }
}

/** Delegate to a real test provider while exposing a controllable barrier. */
export class BarrierProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats;
  private readonly inner: EmbeddingProvider;
  private enteredResolver: (() => void) | null = null;
  private releaseResolver: (() => void) | null = null;
  private waitForRelease = false;
  readonly entered: Promise<void>;
  readonly released: Promise<void>;

  constructor(inner: EmbeddingProvider) {
    this.inner = inner;
    this.descriptor = inner.descriptor;
    this.stats = inner.stats;
    this.entered = new Promise((resolve) => {
      this.enteredResolver = resolve;
    });
    this.released = new Promise((resolve) => {
      this.releaseResolver = resolve;
    });
  }

  block(): void {
    this.waitForRelease = true;
  }

  release(): void {
    this.waitForRelease = false;
    this.releaseResolver?.();
  }

  async embed(texts: string[], signal?:AbortSignal): Promise<Float32Array[]> {
    signal?.throwIfAborted();
    if (this.waitForRelease) {
      this.enteredResolver?.();
      let onAbort:(()=>void)|undefined;
      try {
        await Promise.race([this.released,new Promise<void>((_,reject)=>{
          onAbort=()=>reject(signal?.reason);
          signal?.addEventListener('abort',onAbort,{once:true});
        })]);
      }finally{if(onAbort)signal?.removeEventListener('abort',onAbort);}
    }
    signal?.throwIfAborted();
    return this.inner.embed(texts,signal);
  }
}

/** Fail embedding until released; used to prove failure semantics and retry. */
export class FlakyProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats: EmbeddingProviderStats;
  private readonly inner: EmbeddingProvider;
  failNext = true;

  constructor(inner: EmbeddingProvider) {
    this.inner = inner;
    this.descriptor = inner.descriptor;
    this.stats = inner.stats;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('synthetic temporary provider outage with secret-looking token sk-live-should-not-persist');
    }
    return this.inner.embed(texts);
  }
}
