import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { RecordedEmbeddingProvider } from '../src/cli/recorded-embeddings.ts';
import { freshDir } from './helpers.ts';

test('recorded benchmark accepts only complete, finite and correctly scoped vectors', async () => {
  const file = path.join(freshDir('recorded-provider'), 'recording.jsonl');
  const vec = Buffer.alloc(8);
  vec.writeFloatLE(3, 0);
  vec.writeFloatLE(4, 4);
  const batch = { model: '@cf/test/model', dimensions: 2, latencyMs: 1, source: 'Cloudflare authorized connector', texts: ['fixture'], vectors: [vec.toString('base64')] };
  const write = (batches: unknown[]) => fs.writeFileSync(file, batches.map(b => JSON.stringify(b)).join('\n') + '\n');
  write([batch]);
  const provider = new RecordedEmbeddingProvider(file, ['fixture']);
  const [v] = await provider.embed(['fixture']);
  assert.ok(Math.abs(v[0] - 0.6) < 1e-6 && Math.abs(v[1] - 0.8) < 1e-6);
  assert.equal(provider.stats.providerRequests, 0);
  await assert.rejects(provider.embed(['not a fixture']), /not found/);
  assert.throws(() => new RecordedEmbeddingProvider(file, ['fixture', 'missing']), /does not cover/);
  write([batch, batch]);
  assert.throws(() => new RecordedEmbeddingProvider(file, ['fixture']), /duplicate/);
  write([{ ...batch, vectors: [Buffer.alloc(8).toString('base64')] }]);
  assert.throws(() => new RecordedEmbeddingProvider(file, ['fixture']), /invalid recorded vector/);
});
