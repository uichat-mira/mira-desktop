// Benchmark-only provider: exact Float32 vectors collected via an authorized
// Cloudflare connection. Never usable as a fallback in the runtime.
import fs from 'node:fs';
import { sha256Hex, type EmbeddingProvider, type EmbeddingDescriptor } from '../embeddings.ts';
import { CHUNK_STRATEGY } from '../config.ts';

interface Batch {
  model: string;
  dimensions: number;
  latencyMs: number;
  source: string;
  texts: string[];
  vectors: string[];
}

export class RecordedEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: EmbeddingDescriptor;
  readonly stats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  readonly collectionEvidence: { source: string; requests: number; texts: number; latencyMs: number[]; recordingSha256: string };
  private readonly vectors = new Map<string, Float32Array>();

  constructor(file: string, expectedTexts: string[]) {
    const raw = fs.readFileSync(file, 'utf8');
    const batches: Batch[] = raw.trim().split('\n').map(line => JSON.parse(line));
    const first = batches[0];
    if (!first || !/^@cf\/[\w.-]+\/[\w.-]+$/.test(first.model) || !Number.isInteger(first.dimensions) || first.dimensions < 1 || first.dimensions > 8192) {
      throw new Error('invalid recording model or dimension');
    }
    const expected = new Set(expectedTexts);
    for (const b of batches) {
      if (b.model !== first.model || b.dimensions !== first.dimensions || b.source !== 'Cloudflare authorized connector' ||
          !Number.isFinite(b.latencyMs) || b.latencyMs < 0 || !Array.isArray(b.texts) ||
          !Array.isArray(b.vectors) || b.texts.length !== b.vectors.length) throw new Error('invalid recorded batch');
      for (const [i, text] of b.texts.entries()) {
        if (!expected.has(text) || this.vectors.has(text)) throw new Error('unexpected or duplicate recorded fixture text');
        const bytes = Buffer.from(b.vectors[i], 'base64');
        if (bytes.length !== 4 * first.dimensions) throw new Error('recorded vector dimension mismatch');
        const v = Float32Array.from({length: first.dimensions}, (_, j) => bytes.readFloatLE(j * 4));
        const norm = Math.sqrt(v.reduce((sum, n) => sum + n * n, 0));
        if (!v.every(Number.isFinite) || !Number.isFinite(norm) || norm === 0) throw new Error('invalid recorded vector');
        for (let j = 0; j < v.length; j++) v[j] /= norm;
        this.vectors.set(text, v);
      }
    }
    if (this.vectors.size !== expected.size) throw new Error('recording does not cover all fixtures');
    const digest = sha256Hex(raw);
    this.descriptor = { id: 'recorded-cloudflare', model: first.model, dimensions: first.dimensions,
      fingerprint: ['atlas-poc', 'recorded-cloudflare', first.model, 'd' + first.dimensions, CHUNK_STRATEGY.id, digest].join('/') };
    this.collectionEvidence = { source: first.source, requests: batches.length, texts: this.vectors.size,
      latencyMs: batches.map(b => b.latencyMs), recordingSha256: digest };
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map(text => {
      const vector = this.vectors.get(text);
      if (!vector) throw new Error('recorded fixture not found; live inference is not available in replay');
      return vector.slice();
    });
  }
}
