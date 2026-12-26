#!/usr/bin/env node
import fs from 'node:fs';
import { AtlasError } from '../errors.ts';
import { createEmbeddingFromEnv } from '../embeddings.ts';

interface ProbeResult {
  ok: boolean;
  provider: { id: string; model: string; configuredDimensions: number; fingerprint: string };
  input: { texts: number; sampleCharacters: number[] };
  output: { vectors: number; observedDimensions: number; norms: number[] };
  timing: { calls: number; latencyMs: number[]; totalMs: number };
  diagnostics?: Record<string, unknown>;
}

const SAMPLE_TEXTS = [
  '知屿本地知识检索：中文查询向量探测。',
  'Atlas local knowledge retrieval: English embedding probe.',
];

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function norm(vector: Float32Array): number {
  let total = 0;
  for (const value of vector) total += value * value;
  return Math.sqrt(total);
}

const flags = parseFlags(process.argv.slice(2));
const repeats = Math.max(1, Math.min(5, Number(flags.repeat ?? '2')));
const startedAt = performance.now();

try {
  const provider = createEmbeddingFromEnv();
  const latencies: number[] = [];
  let vectors: Float32Array[] = [];
  for (let index = 0; index < repeats; index += 1) {
    const started = performance.now();
    vectors = await provider.embed(SAMPLE_TEXTS);
    latencies.push(performance.now() - started);
  }
  const observedDimensions = vectors[0]?.length ?? 0;
  const result: ProbeResult = {
    ok: observedDimensions === provider.descriptor.dimensions,
    provider: {
      id: provider.descriptor.id,
      model: provider.descriptor.model,
      configuredDimensions: provider.descriptor.dimensions,
      fingerprint: provider.descriptor.fingerprint,
    },
    input: {
      texts: SAMPLE_TEXTS.length,
      sampleCharacters: SAMPLE_TEXTS.map((text) => [...text].length),
    },
    output: {
      vectors: vectors.length,
      observedDimensions,
      norms: vectors.map((vector) => Number(norm(vector).toFixed(6))),
    },
    timing: {
      calls: latencies.length,
      latencyMs: latencies.map((value) => Number(value.toFixed(3))),
      totalMs: Number((performance.now() - startedAt).toFixed(3)),
    },
    diagnostics: {
      note: 'No secret values are read into or printed by this probe; credentials stay in the caller environment.',
      providerStats: provider.stats,
    },
  };
  if (!result.ok) {
    result.diagnostics = {
      ...result.diagnostics,
      error: `configured dimensions ${provider.descriptor.dimensions} != observed ${observedDimensions}`,
    };
  }
  console.log(JSON.stringify(result, null, 2));
  if (typeof flags.out === 'string') fs.writeFileSync(flags.out, `${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exitCode = 1;
} catch (error) {
  const payload =
    error instanceof AtlasError
      ? { ok: false, error: error.toJSON() }
      : { ok: false, error: { code: 'INTERNAL', message: error instanceof Error ? error.message : String(error) } };
  console.log(JSON.stringify(payload, null, 2));
  if (typeof flags.out === 'string') fs.writeFileSync(flags.out, `${JSON.stringify(payload, null, 2)}\n`);
  process.exitCode = 1;
}
