import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { AtlasError } from '../src/errors.ts';
import { DeterministicEmbeddingProvider, type EmbeddingProvider, type EmbeddingProviderStats } from '../src/embeddings.ts';
import { fuseRrf } from '../src/service.ts';
import { openRuntime } from '../src/runtime.ts';
import { AtlasStore } from '../src/store.ts';
import { tokenize } from '../src/tokenizer.ts';
import { freshDir, prepareSeededDb } from './helpers.ts';

test('tokenizer produces CJK bigrams and Latin word tokens', () => {
  assert.deepEqual(tokenize('备份保留 14 天'), ['备份', '份保', '保留', '14', '天']);
  assert.deepEqual(tokenize('Rate-Limit 429'), ['rate-limit', '429']);
  assert.deepEqual(tokenize('知'), ['知']);
  assert.deepEqual(tokenize('   '), []);
});

test('single, multi and global scopes stay inside the requested collections', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-scope');
  const runtime = openRuntime({ dbPath, engine: 'fts5' });
  try {
    const single = await runtime.service.search({
      query: '备份保留多少天',
      scope: { type: 'collections', ids: ['zh-ops'] },
      limit: 10,
    });
    assert.ok(single.results.length > 0);
    assert.ok(single.results.every((result) => result.collectionId === 'zh-ops'));

    const multi = await runtime.service.search({
      query: '端口和 rate limit',
      scope: { type: 'collections', ids: ['zh-ops', 'en-api'] },
      limit: 20,
    });
    assert.deepEqual(
      [...new Set(multi.results.map((result) => result.collectionId))].sort(),
      ['en-api', 'zh-ops'],
    );

    const global = await runtime.service.search({ query: 'scope 自动扩大', limit: 20 });
    assert.deepEqual(
      [...new Set(global.meta.resolvedScope.collectionIds)].sort(),
      ['en-api', 'mixed-product', 'zh-ops'],
    );
    for (const result of global.results) {
      assert.ok(global.meta.resolvedScope.collectionIds.includes(result.collectionId));
    }
  } finally {
    runtime.close();
  }
});

test('query embedding happens once per fingerprint and survives restart', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-dedupe');
  const first = openRuntime({ dbPath, engine: 'fts5' });
  try {
    const before = first.provider.stats;
    const firstSearch = await first.service.search({ query: '备份保留多少天', limit: 5 });
    const afterFirst = first.provider.stats;
    assert.equal(afterFirst.providerRequests - before.providerRequests, 1);
    assert.equal(afterFirst.textsSent - before.textsSent, 1);
    assert.equal(firstSearch.meta.embedding.providerRequests, 1);
    assert.equal(firstSearch.meta.generation.calls, 0);
    assert.deepEqual(firstSearch.meta.rerank, { configured: false, status: 'not_configured' });

    const secondSearch = await first.service.search({ query: '备份保留多少天', limit: 5 });
    const afterSecond = first.provider.stats;
    assert.equal(afterSecond.providerRequests - afterFirst.providerRequests, 0, 'same query must not call the model twice');
    assert.equal(secondSearch.meta.embedding.providerRequests, 0);
    assert.equal(secondSearch.meta.embedding.cacheHits, 1);
  } finally {
    first.close();
  }

  const restarted = openRuntime({ dbPath, engine: 'fts5' });
  try {
    const before = restarted.provider.stats;
    const response = await restarted.service.search({ query: '备份保留多少天', limit: 5 });
    const after = restarted.provider.stats;
    assert.equal(after.providerRequests - before.providerRequests, 0, 'cache must survive process restart');
    assert.equal(response.meta.embedding.cacheHits, 1);
  } finally {
    restarted.close();
  }
});

test('search results locate original text by exact offsets', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-offsets');
  const runtime = openRuntime({ dbPath, engine: 'fts5' });
  try {
    const response = await runtime.service.search({ query: 'webhook retry attempts', limit: 10 });
    assert.ok(response.results.length > 0);
    for (const result of response.results) {
      const document = runtime.store.getDocument(result.documentId);
      assert.ok(document);
      const chunk = runtime.store.getChunk(result.chunkId);
      assert.ok(chunk);
      assert.equal(document!.content.slice(chunk!.start_offset, chunk!.end_offset), chunk!.text);
      assert.equal(result.startOffset, chunk!.start_offset);
      assert.equal(result.endOffset, chunk!.end_offset);
    }
  } finally {
    runtime.close();
  }
});

test('RRF fuses global lexical and vector ranks deterministically', () => {
  const fused = fuseRrf(
    [
      { chunkId: 'a', score: 1 },
      { chunkId: 'b', score: 2 },
    ],
    [
      { chunkId: 'b', distance: 0.1 },
      { chunkId: 'c', distance: 0.2 },
    ],
  );
  assert.deepEqual(fused.map((candidate) => candidate.chunkId), ['b', 'a', 'c']);
  assert.equal(fused[0].ranks.lexical, 2);
  assert.equal(fused[0].ranks.vector, 1);
  const expected = 1 / (60 + 2) + 1 / (60 + 1);
  assert.ok(Math.abs(fused[0].score - expected) < 1e-12);
});

test('re-import replaces chunks and vectors without duplicates', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-reimport');
  const runtime = openRuntime({ dbPath, engine: 'fts5' });
  try {
    const result = await runtime.service.importDocuments([
      {
        id: 'zh-ops-backup',
        collectionId: 'zh-ops',
        title: '数据库备份与恢复',
        content: '更新后的备份说明：备份文件保留 30 天。',
      },
    ]);
    assert.ok(result.corpusVersion > 1);
    const chunks = runtime.store
      .allChunks()
      .filter((chunk) => chunk.document_id === 'zh-ops-backup');
    assert.equal(chunks.length, 1);
    assert.match(chunks[0].text, /30 天/);
    const vecTable = (
      runtime.store.db
        .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'vec_%' AND type = 'table'")
        .get() as { name: string }
    ).name;
    const vectorRows = runtime.store.db.prepare(`SELECT COUNT(*) AS count FROM ${vecTable}`).get() as {
      count: number;
    };
    assert.equal(Number(vectorRows.count), runtime.store.allChunks().length);
    const response = await runtime.service.search({
      query: '备份保留多少天',
      scope: { type: 'collections', ids: ['zh-ops'] },
      limit: 5,
    });
    assert.ok(response.results.some((item) => item.chunkId === 'zh-ops-backup#c0'));
  } finally {
    runtime.close();
  }
});

test('Orama snapshot is reused only when its version matches SQLite', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-snapshot', { engine: 'orama' });
  const first = openRuntime({ dbPath, engine: 'orama' });
  await first.service.search({ query: '备份保留多少天', limit: 5 });
  assert.equal(first.lexicalIndex.stats().rebuilds, 1);
  first.close();

  const second = openRuntime({ dbPath, engine: 'orama' });
  try {
    assert.equal(second.lexicalIndex.stats().snapshotLoads, 1, 'fresh snapshot should load');
    const response = await second.service.search({ query: '备份保留多少天', limit: 5 });
    assert.ok(response.results.length > 0);
  } finally {
    second.close();
  }

  const store = new AtlasStore(dbPath);
  store.bumpCorpusVersion();
  store.close();
  const stale = openRuntime({ dbPath, engine: 'orama' });
  try {
    assert.equal(stale.lexicalIndex.stats().snapshotLoads, 0, 'stale snapshot must not be loaded');
  } finally {
    stale.close();
  }
});

test('embedding failure is recorded and does not insert documents', async () => {
  const dbPath = path.join(freshDir('retrieval-failure'), 'atlas.sqlite');
  class FailingProvider implements EmbeddingProvider {
    readonly descriptor = {
      id: 'failing',
      model: 'failing-v1',
      dimensions: 256,
      fingerprint: 'atlas-poc/failing/failing-v1/d256/v1/sentence-window-v1',
    };
    readonly stats: EmbeddingProviderStats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
    async embed(): Promise<Float32Array[]> {
      this.stats.providerRequests += 1;
      throw new AtlasError('EMBEDDING_FAILED', 'synthetic provider failure');
    }
  }
  const runtime = openRuntime({ dbPath, engine: 'fts5', provider: new FailingProvider() });
  runtime.service.ensureCollection({ id: 'zh-ops', name: 'Synthetic' });
  try {
    await assert.rejects(
      runtime.service.importDocuments([
        {
          id: 'failure-doc',
          collectionId: 'zh-ops',
          title: 'must not exist',
          content: '这是失败写入，不应出现在数据库。',
        },
      ]),
      (error: { code?: string }) => {
        assert.equal(error.code, 'EMBEDDING_FAILED');
        return true;
      },
    );
    const store = new AtlasStore(dbPath);
    assert.equal(store.getDocument('failure-doc'), null);
    assert.equal(store.getChunk('failure-doc#c0'), null);
    const state = store.getIndexState('atlas-poc/failing/failing-v1/d256/v1/sentence-window-v1');
    assert.equal(state?.status, 'failed');
    assert.match(state?.failure_reason ?? '', /synthetic provider failure/);
    store.close();
  } finally {
    runtime.close();
  }
});

test('model or layout changes cannot promote a partial index', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-index-identity');
  assert.throws(() => openRuntime({ dbPath, layout: 'per-collection' }), { code: 'INDEX_FINGERPRINT_MISMATCH' });
  const provider = new DeterministicEmbeddingProvider(128);
  const runtime = openRuntime({ dbPath, provider });
  try {
    await assert.rejects(runtime.service.importDocuments([
      { id: 'partial', collectionId: 'zh-ops', title: 'partial', content: 'synthetic content' },
    ]), { code: 'INDEX_FINGERPRINT_MISMATCH' });
    assert.equal(provider.stats.providerRequests, 0);
    assert.equal(runtime.store.getDocument('partial'), null);
    assert.equal(runtime.store.getIndexState(provider.descriptor.fingerprint), null);
  } finally { runtime.close(); }
});

test('Orama snapshot never crosses database identity even at the same version', async () => {
  const { dbPath, dir } = await prepareSeededDb('retrieval-snapshot-identity', { engine: 'orama' });
  const original = openRuntime({ dbPath, engine: 'orama' });
  await original.service.search({ query: '备份', mode: 'lexical' });
  original.close();
  const otherPath = path.join(dir, 'other.sqlite');
  const other = openRuntime({ dbPath: otherPath, engine: 'orama' });
  other.service.ensureCollection({ id: 'zh-ops', name: 'Other' });
  await other.service.importDocuments([{ id: 'other', collectionId: 'zh-ops', title: 'Other', content: '独立知识库。' }]);
  other.close();
  fs.copyFileSync(dbPath + '.orama-index.json', otherPath + '.orama-index.json');
  const reopened = openRuntime({ dbPath: otherPath, engine: 'orama' });
  try {
    assert.equal(reopened.lexicalIndex.stats().snapshotLoads, 0);
    const result = await reopened.service.search({ query: '独立知识库', mode: 'lexical' });
    assert.equal(result.results[0]?.documentId, 'other');
  } finally { reopened.close(); }
});

test('explicit scope is rechecked after an asynchronous embedding call', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-scope-race');
  const inner = new DeterministicEmbeddingProvider(256);
  let notify!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { notify = resolve; });
  const resumed = new Promise<void>(resolve => { release = resolve; });
  const delayed: EmbeddingProvider = {
    descriptor: inner.descriptor,
    stats: inner.stats,
    async embed(texts) { notify(); await resumed; return inner.embed(texts); },
  };
  const runtime = openRuntime({ dbPath, provider: delayed });
  const writer = new AtlasStore(dbPath);
  try {
    const pending = runtime.service.search({ query: 'unique synthetic query not cached', scope: { type: 'collections', ids: ['zh-ops'] } });
    await entered;
    writer.setCollectionStatus('zh-ops', 'disabled');
    release();
    await assert.rejects(pending, { code: 'SCOPE_NOT_ACCESSIBLE' });
  } finally { release(); writer.close(); runtime.close(); }
});


test('failed incremental import preserves the ready generation and is retryable', async () => {
  const { dbPath } = await prepareSeededDb('retrieval-incremental-failure');
  const inner = new DeterministicEmbeddingProvider(256);
  let fail = true;
  const provider: EmbeddingProvider = {
    descriptor: inner.descriptor, stats: inner.stats,
    async embed(texts) {
      if (fail) throw new AtlasError('EMBEDDING_FAILED', 'synthetic temporary outage');
      return inner.embed(texts);
    },
  };
  const runtime = openRuntime({ dbPath, provider });
  const doc = { id: 'new-retry-doc', collectionId: 'zh-ops', title: 'Retry', content: '临时失败后重新导入。' };
  try {
    const version = runtime.store.corpusVersion();
    await assert.rejects(runtime.service.importDocuments([doc]), { code: 'EMBEDDING_FAILED' });
    assert.equal(runtime.store.getDocument(doc.id), null);
    assert.equal(runtime.store.corpusVersion(), version);
    assert.equal(runtime.store.getIndexState(inner.descriptor.fingerprint)?.status, 'ready');
    assert.match(runtime.store.getMeta('last_import_failure') ?? '', /temporary outage/);
    const old = await runtime.service.search({ query: '备份', mode: 'lexical' });
    assert.ok(old.results.length > 0);
    fail = false;
    await runtime.service.importDocuments([doc]);
    assert.equal(runtime.store.corpusVersion(), version + 1);
    assert.ok(runtime.store.getDocument(doc.id));
  } finally { runtime.close(); }
});

test('CRLF documents retain exact original source offsets', async () => {
  const runtime = openRuntime({ dbPath: path.join(freshDir('crlf-offset'), 'atlas.sqlite') });
  const content = '第一段内容。\r\n第二行文字。\r\n\r\n独立段落。';
  try {
    runtime.service.ensureCollection({id:'crlf',name:'CRLF'});
    await runtime.service.importDocuments([{id:'crlf-doc',collectionId:'crlf',title:'CRLF',content}]);
    const result = await runtime.service.search({query:'独立段落',mode:'lexical'});
    assert.ok(result.results.length > 0);
    for (const r of result.results) {
      assert.equal(content.slice(r.startOffset,r.endOffset),r.text);
    }
    assert.ok(result.results.some(r=>r.startOffset>0));
  } finally {runtime.close();}
});
