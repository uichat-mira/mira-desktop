import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunkText, normalizeText } from '../src/chunker.ts';
import {
  CloudflareEmbeddingProvider,
  OpenAiCompatibleEmbeddingProvider,
  buildEmbeddingFingerprint,
  createEmbeddingFromEnv,
} from '../src/embeddings.ts';
import { AtlasError } from '../src/errors.ts';
import { tokenize } from '../src/tokenizer.ts';

test('CJK tokenizer keeps deterministic bigrams and Latin words', () => {
  assert.deepEqual(tokenize('备份保留 14 天'), ['备份', '份保', '保留', '14', '天']);
  assert.deepEqual(tokenize('Rate-Limit 429'), ['rate-limit', '429']);
  assert.deepEqual(tokenize('知'), ['知']);
  assert.deepEqual(tokenize('   '), []);
});

test('chunker offsets address the original CRLF content exactly', () => {
  const content = '第一段内容。\r\n第二行文字。\r\n\r\n独立段落。\r\n最后一段保留。';
  const chunks = chunkText(content);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.equal(content.slice(chunk.start, chunk.end), chunk.text);
    assert.ok(chunk.text.length > 0);
  }
  assert.ok(chunks.some((chunk) => chunk.start > 0));
  assert.doesNotMatch(normalizeText(content), /\r/);
  assert.match(normalizeText(content), /第一段内容。\n第二行文字。/);
});

test('empty and whitespace-only documents produce no chunks', () => {
  assert.deepEqual(chunkText(''), []);
  assert.deepEqual(chunkText('   \n\n \t '), []);
});

test('embedding fingerprint encodes model, dimensions, strategy and endpoint identity', () => {
  const base = buildEmbeddingFingerprint({ id: 'cloudflare', model: '@cf/baai/bge-m3', dimensions: 1024 });
  assert.match(base, /^atlas\/cloudflare\/@cf\/baai\/bge-m3\/d1024\/v1\/sentence-window-v1$/);
  assert.notEqual(
    base,
    buildEmbeddingFingerprint({ id: 'cloudflare', model: '@cf/baai/bge-m3', dimensions: 768 }),
  );
  assert.notEqual(
    base,
    buildEmbeddingFingerprint({ id: 'other', model: '@cf/baai/bge-m3', dimensions: 1024 }),
  );
  const endpointA = buildEmbeddingFingerprint({
    id: 'openai-compatible',
    model: 'embed-v1',
    dimensions: 2,
    endpointIdentity: 'https://a.invalid/v1',
  });
  const endpointB = buildEmbeddingFingerprint({
    id: 'openai-compatible',
    model: 'embed-v1',
    dimensions: 2,
    endpointIdentity: 'https://b.invalid/v1',
  });
  assert.notEqual(endpointA, endpointB);
  assert.throws(
    () => buildEmbeddingFingerprint({ id: 'x', model: 'y', dimensions: 0 }),
    { code: 'EMBEDDING_NOT_CONFIGURED' },
  );
});

test('provider configuration fails closed without credentials, egress consent or a known provider', () => {
  assert.throws(() => createEmbeddingFromEnv({}), { code: 'EMBEDDING_NOT_CONFIGURED' });
  assert.throws(
    () => createEmbeddingFromEnv({ ATLAS_EMBED_PROVIDER: 'cloudflare', ATLAS_CF_ACCOUNT_ID: 'a', ATLAS_CF_API_TOKEN: 'b' }),
    { code: 'EMBEDDING_NOT_CONFIGURED' },
  );
  assert.throws(
    () =>
      createEmbeddingFromEnv({
        ATLAS_EMBED_PROVIDER: 'cloudflare',
        ATLAS_ALLOW_CLOUD_TEXT_EGRESS: '1',
      }),
    /ATLAS_CF_ACCOUNT_ID/,
  );
  const configured = createEmbeddingFromEnv({
    ATLAS_EMBED_PROVIDER: 'cloudflare',
    ATLAS_ALLOW_CLOUD_TEXT_EGRESS: '1',
    ATLAS_CF_ACCOUNT_ID: 'a',
    ATLAS_CF_API_TOKEN: 'b',
  });
  assert.equal(configured.descriptor.id, 'cloudflare');
  assert.equal(configured.descriptor.dimensions, 1024);
  assert.throws(
    () =>
      createEmbeddingFromEnv({
        ATLAS_EMBED_PROVIDER: 'unknown',
        ATLAS_ALLOW_CLOUD_TEXT_EGRESS: '1',
      }),
    { code: 'EMBEDDING_NOT_CONFIGURED' },
  );
});

test('OpenAI-compatible adapter validates response order, shape and vector values', async (t) => {
  const options = {
    baseUrl: 'https://example.invalid/v1',
    apiKey: 'synthetic-test-token',
    model: 'test-model',
    dimensions: 2,
  };
  const provider = new OpenAiCompatibleEmbeddingProvider(options);
  const other = new OpenAiCompatibleEmbeddingProvider({ ...options, baseUrl: 'https://other.invalid/v1' });
  assert.notEqual(provider.descriptor.fingerprint, other.descriptor.fingerprint);
  assert.throws(
    () => new OpenAiCompatibleEmbeddingProvider({ ...options, baseUrl: 'https://example.invalid/v1?token=secret' }),
    { code: 'EMBEDDING_NOT_CONFIGURED' },
  );
  assert.throws(
    () => new OpenAiCompatibleEmbeddingProvider({ ...options, dimensions: 0 }),
    { code: 'EMBEDDING_NOT_CONFIGURED' },
  );

  let data: unknown = [
    { index: 1, embedding: [0, 1] },
    { index: 0, embedding: [1, 0] },
  ];
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ data })));
  const ordered = await provider.embed(['a', 'b']);
  assert.deepEqual(ordered.map((vector) => Array.from(vector)), [[1, 0], [0, 1]]);

  data = [{ index: 0, embedding: [null, 1] }];
  await assert.rejects(provider.embed(['a']), { code: 'EMBEDDING_FAILED' });
  data = [
    { index: 0, embedding: [1, 0] },
    { index: 0, embedding: [0, 1] },
  ];
  await assert.rejects(provider.embed(['a', 'b']), { code: 'EMBEDDING_FAILED' });
  data = [{ index: 0, embedding: [0, 0] }];
  await assert.rejects(provider.embed(['a']), { code: 'EMBEDDING_FAILED' });
});

test('Cloudflare adapter rejects non-success responses without echoing request data', async (t) => {
  const provider = new CloudflareEmbeddingProvider({
    accountId: 'synthetic-account',
    apiToken: 'synthetic-token',
    dimensions: 2,
  });
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('echoed-private-request synthetic-token', { status: 400 }),
  );
  await assert.rejects(provider.embed(['synthetic']), (error: unknown) => {
    const serialized = JSON.stringify(error);
    assert.doesNotMatch(serialized, /echoed-private-request|synthetic-token/);
    assert.equal((error as AtlasError).code, 'EMBEDDING_FAILED');
    return true;
  });

  t.mock.method(globalThis, 'fetch', async () =>
    new Response(JSON.stringify({ success: true, result: { data: [[1, 0]] } })),
  );
  await assert.rejects(provider.embed(['a', 'b']), { code: 'EMBEDDING_FAILED' });
});

test('SDK bounds batches, preserves sequence and reports actual wire requests', async(t)=>{
  const provider=new OpenAiCompatibleEmbeddingProvider({baseUrl:'https://example.invalid/v1',apiKey:'synthetic',model:'test',dimensions:2});
  const sizes:number[]=[];
  const input=Array.from({length:71},(_,i)=>String(i));
  t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
    assert.equal(init.redirect,'error');
    const body=JSON.parse(String(init.body)) as {input:string[]};
    sizes.push(body.input.length);
    return new Response(JSON.stringify({data:body.input.map((x,i)=>({index:i,embedding:Number(x)%2?[0,1]:[1,0]})).reverse()}));
  });
  const vectors=await provider.embed(input);
  assert.deepEqual(sizes,[32,32,7]);
  assert.deepEqual(vectors.map(x=>Array.from(x)),input.map(x=>Number(x)%2?[0,1]:[1,0]));
  assert.equal(provider.stats.providerRequests,3);
  assert.equal(provider.stats.textsSent,71);
  assert.throws(()=>new OpenAiCompatibleEmbeddingProvider({baseUrl:'https://example.invalid/v1',apiKey:'',model:'test',dimensions:2}),{code:'EMBEDDING_NOT_CONFIGURED'});
  const abort=new AbortController();abort.abort();
  await assert.rejects(provider.embed(['no request'],abort.signal));
  assert.deepEqual(sizes,[32,32,7]);
});

test('native Cloudflare adapter has bounded batches and no automatic retry',async(t)=>{
  const provider=new CloudflareEmbeddingProvider({accountId:'synthetic',apiToken:'synthetic-token',dimensions:2});
  const sizes:number[]=[];
  t.mock.method(globalThis,'fetch',async(_url:unknown,init:RequestInit)=>{
    const body=JSON.parse(String(init.body)) as {text:string[]};
    sizes.push(body.text.length);
    return new Response(JSON.stringify({success:true,result:{data:body.text.map(()=>[1,0])}}));
  });
  const vectors=await provider.embed(Array.from({length:23},(_,i)=>String(i)));
  assert.deepEqual(sizes,[10,10,3]);
  assert.equal(vectors.length,23);
  assert.equal(provider.stats.providerRequests,3);
  const abort=new AbortController();abort.abort();
  await assert.rejects(provider.embed(['no request'],abort.signal));
  assert.deepEqual(sizes,[10,10,3]);
});
