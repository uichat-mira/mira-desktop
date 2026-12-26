import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CloudflareEmbeddingProvider, OpenAiCompatibleEmbeddingProvider } from '../src/embeddings.ts';

test('OpenAI-compatible embeddings respect response indices and endpoint identity', async t => {
  const options = { baseUrl: 'https://example.invalid/v1', apiKey: 'synthetic-test-token', model: 'test-model', dimensions: 2 };
  const provider = new OpenAiCompatibleEmbeddingProvider(options);
  const other = new OpenAiCompatibleEmbeddingProvider({ ...options, baseUrl: 'https://other.invalid/v1' });
  assert.notEqual(provider.descriptor.fingerprint, other.descriptor.fingerprint);
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }],
  })));
  const result = await provider.embed(['a', 'b']);
  assert.deepEqual(result.map(v => Array.from(v)), [[1, 0], [0, 1]]);
});

test('provider rejects invalid vector content, duplicate indices and secret-bearing URL', async t => {
  const options = { baseUrl: 'https://example.invalid/v1', apiKey: 'synthetic-test-token', model: 'test-model', dimensions: 2 };
  assert.throws(() => new OpenAiCompatibleEmbeddingProvider({ ...options, baseUrl: 'https://example.invalid/v1?token=secret' }), { code: 'EMBEDDING_NOT_CONFIGURED' });
  assert.throws(() => new OpenAiCompatibleEmbeddingProvider({ ...options, dimensions: 0 }), { code: 'EMBEDDING_NOT_CONFIGURED' });
  const provider = new OpenAiCompatibleEmbeddingProvider(options);
  let data: unknown = [{ index: 0, embedding: [null, 1] }];
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ data })));
  await assert.rejects(provider.embed(['a']), { code: 'EMBEDDING_FAILED' });
  data = [{ index: 0, embedding: [1, 0] }, { index: 0, embedding: [0, 1] }];
  await assert.rejects(provider.embed(['a', 'b']), { code: 'EMBEDDING_FAILED' });
});

test('Cloudflare HTTP errors never expose returned request data', async t => {
  const provider = new CloudflareEmbeddingProvider({ accountId: 'synthetic-account', apiToken: 'synthetic-token', dimensions: 2 });
  t.mock.method(globalThis, 'fetch', async () => new Response('echoed-private-request', { status: 400 }));
  await assert.rejects(provider.embed(['synthetic']), (error: unknown) => {
    const serialized = JSON.stringify(error);
    assert.doesNotMatch(serialized, /echoed-private-request|synthetic-token/);
    return (error as { code: string }).code === 'EMBEDDING_FAILED';
  });
});
