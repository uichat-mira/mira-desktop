import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAtlas } from '../src/runtime.ts';
import { DeterministicTestProvider, FlakyProvider } from './support/providers.ts';
import {
  FIXTURE_DOCUMENTS,
  openTestAtlas,
  runAllJobs,
  seedFixtureAtlas,
  virtualTableNames,
} from './helpers.ts';

test('real SQLite/FTS5/sqlite-vec index serves multiple collections with exact source offsets', async () => {
  const { runtime, dbPath, jobs } = await seedFixtureAtlas('index-basic');
  try {
    assert.equal(jobs, 1, 'concurrent imports share one queued generation job');
    const generation = runtime.store.getActiveGeneration();
    assert.ok(generation);
    assert.equal(generation.status, 'ready');
    assert.equal(generation.dimensions, 256);
    assert.equal(generation.chunkStrategy, 'sentence-window-v1');
    assert.ok(runtime.store.countChunks(generation.id) > 0);
    assert.equal(runtime.store.stats().documents.indexed, FIXTURE_DOCUMENTS.length);
    assert.equal(runtime.store.stats().activeGeneration?.stale, false);
    const tables = virtualTableNames(runtime);
    assert.equal(tables.filter((name) => name.startsWith('fts_g_')).length, 1);
    assert.equal(tables.filter((name) => name.startsWith('vec_g_')).length, 1);

    const chinese = await runtime.reader!.search({ query: '备份保留多少天', limit: 10 });
    assert.ok(chinese.results.some((result) => result.documentId === 'zh-backup'));
    for (const result of chinese.results) {
      const document = runtime.store.getDocument(result.documentId)!;
      assert.equal(document.content.slice(result.startOffset, result.endOffset), result.text);
      assert.equal(result.documentVersion, document.contentVersion);
    }
    assert.equal(chinese.meta.embedding.providerRequests, 1);
    assert.deepEqual(chinese.meta.rerank, { configured: false, status: 'not_configured' });
    assert.equal(chinese.meta.generation.calls, 0);
    assert.equal(chinese.meta.index.stale, false);

    const english = await runtime.reader!.search({ query: 'webhook retry attempts', limit: 10 });
    assert.ok(english.results.some((result) => result.documentId === 'en-webhook'));

    const scoped = await runtime.reader!.search({
      query: 'rate limit 429',
      scope: { type: 'collections', ids: ['en-api'] },
      limit: 10,
    });
    assert.ok(scoped.results.length > 0);
    assert.ok(scoped.results.every((result) => result.collectionId === 'en-api'));
    assert.deepEqual(scoped.meta.resolvedScope, { type: 'collections', collectionIds: ['en-api'] });

    await assert.rejects(
      runtime.reader!.search({
        query: 'backup',
        scope: { type: 'collections', ids: ['en-api', 'missing'] },
      }),
      { code: 'SCOPE_NOT_ACCESSIBLE' },
    );

    const read = runtime.reader!.read({ documentId: 'zh-backup', maxChars: 10_000 });
    assert.equal(read.document.contentVersion, 1);
    assert.match(read.content ?? '', /数据库备份保留 14 天/);
    assert.equal(read.truncated, false);
    assert.throws(
      () => runtime.reader!.read({ documentId: 'zh-backup', chunkId: 'not-a-chunk' }),
      { code: 'NOT_FOUND' },
    );
    const bounded = runtime.reader!.read({ documentId: 'zh-backup', maxChars: 5 });
    assert.equal(bounded.truncated, true);
    assert.equal(bounded.content?.length, 5);
  } finally {
    runtime.close();
  }

  const reopened = openAtlas({ dbPath, provider: new DeterministicTestProvider(256) });
  try {
    const response = await reopened.reader!.search({ query: 'webhook retry attempts', limit: 5 });
    assert.ok(response.results.some((result) => result.documentId === 'en-webhook'));
    assert.equal(reopened.store.integrityCheck(), 'ok');
  } finally {
    reopened.close();
  }
});

test('a failed generation commit rolls back derived tables and keeps the active generation', async () => {
  const { runtime } = await seedFixtureAtlas('index-commit-rollback');
  try {
    const before = runtime.store.getActiveGeneration()!;
    const beforeTables = virtualTableNames(runtime).filter(
      (name) => name.startsWith('fts_g_') || name.startsWith('vec_g_'),
    );
    runtime.manager.editDocument('zh-backup', {content: 'new revision'});
    runtime.database.db.exec(`
      CREATE TEMP TRIGGER fail_receipt BEFORE UPDATE OF status ON index_requests
      WHEN NEW.status='succeeded' BEGIN SELECT RAISE(ABORT,'synthetic rollback'); END;
    `);
    await assert.rejects(runtime.manager.runNextJob(), /synthetic rollback/);
    assert.equal(runtime.database.db.prepare('SELECT count(*) n FROM index_stage').get()?.n, 0);
    assert.ok(runtime.store.getChunk(before.id,'zh-backup#v1#c0'));
    assert.ok((await runtime.reader.search({query:'webhook retry'})).results.some(hit => hit.documentId === 'en-webhook'));
    assert.equal(runtime.store.getActiveGeneration()!.id, before.id);
    assert.deepEqual(
      virtualTableNames(runtime).filter((name) => name.startsWith('fts_g_') || name.startsWith('vec_g_')),
      beforeTables,
      'virtual tables created by a rolled-back commit must not remain',
    );
    assert.equal(runtime.store.integrityCheck(), 'ok');
    assert.equal(runtime.manager.listJobs('failed').length, 1);
  } finally {
    runtime.close();
  }
});

test('corrupted chunk offsets are rejected instead of returning misleading source text', async () => {
  const { runtime } = await seedFixtureAtlas('index-corrupt-offset');
  try {
    const generation = runtime.store.getActiveGeneration()!;
    const chunk = runtime.database.db
      .prepare(
        'SELECT id, document_id, end_offset FROM chunks WHERE generation_id = ? ORDER BY document_id, ordinal LIMIT 1',
      )
      .get(generation.id) as { id: string; document_id: string; end_offset: number };
    const document = runtime.store.getDocument(chunk.document_id)!;
    runtime.database.db
      .prepare('UPDATE chunks SET end_offset = ? WHERE generation_id = ? AND id = ?')
      .run(document.content.length + 50, generation.id, chunk.id);
    assert.throws(
      () => runtime.reader!.read({ documentId: chunk.document_id, chunkId: chunk.id }),
      { code: 'DATA_INTEGRITY' },
    );
  } finally {
    runtime.close();
  }
});

test('disabled and deleted assets disappear immediately and are not reindexed', async () => {
  const { runtime } = await seedFixtureAtlas('index-access');
  try {
    runtime.manager.disableDocument('zh-backup');
    const hidden = await runtime.reader!.search({ query: '备份保留多少天', limit: 20 });
    assert.equal(hidden.results.filter((result) => result.documentId === 'zh-backup').length, 0);
    assert.throws(() => runtime.reader!.read({ documentId: 'zh-backup' }), { code: 'NOT_FOUND' });

    runtime.manager.enableDocument('zh-backup');
    const visible = await runtime.reader!.search({ query: '备份保留多少天', limit: 20 });
    assert.ok(visible.results.some((result) => result.documentId === 'zh-backup'));

    runtime.manager.disableCollection('en-api');
    const global = await runtime.reader!.search({ query: 'rate limit 429', limit: 20 });
    assert.equal(global.results.filter((result) => result.collectionId === 'en-api').length, 0);
    await assert.rejects(
      runtime.reader!.search({ query: 'rate limit', scope: { type: 'collections', ids: ['en-api'] } }),
      { code: 'SCOPE_NOT_ACCESSIBLE' },
    );
    runtime.manager.enableCollection('en-api');

    runtime.manager.deleteDocument('en-rate');
    const afterDelete = await runtime.reader!.search({ query: 'rate limit 429', limit: 20 });
    assert.equal(afterDelete.results.filter((result) => result.documentId === 'en-rate').length, 0);
    assert.throws(() => runtime.reader!.read({ documentId: 'en-rate' }), { code: 'NOT_FOUND' });

    await runAllJobs(runtime);
    const generation = runtime.store.getActiveGeneration()!;
    assert.equal(generation.documentVersions['en-rate'], undefined);
    const chunkCount = runtime.database.db
      .prepare('SELECT COUNT(*) AS count FROM chunks WHERE generation_id = ? AND document_id = ?')
      .get(generation.id, 'en-rate') as { count: number };
    assert.equal(Number(chunkCount.count), 0);
  } finally {
    runtime.close();
  }
});

test('editing a document rejects stale chunks before and after the next generation', async () => {
  const { runtime } = await seedFixtureAtlas('index-edit');
  try {
    const before = await runtime.reader!.search({ query: '备份保留多少天', limit: 10 });
    const oldHit = before.results.find((result) => result.documentId === 'zh-backup');
    assert.ok(oldHit);

    const edit = runtime.manager.editDocument('zh-backup', {
      content: '新的备份策略：备份文件保留 30 天。\r\n每季度进行一次恢复演练。',
    });
    assert.equal(edit.document.contentVersion, 2);
    assert.ok(edit.job);

    const during = await runtime.reader!.search({ query: '备份保留多少天', limit: 20 });
    assert.equal(during.results.filter((result) => result.documentId === 'zh-backup').length, 0);
    assert.equal(during.meta.index.stale, true);
    assert.throws(
      () => runtime.reader!.read({ documentId: 'zh-backup', chunkId: oldHit.chunkId }),
      { code: 'NOT_FOUND' },
    );
    assert.match(runtime.reader!.read({ documentId: 'zh-backup' }).content ?? '', /保留 30 天/);

    const result = await runtime.manager.runNextJob();
    assert.ok(result);
    assert.ok(result.embedding.textsSent < result.embedding.chunks, 'unchanged chunks use the content cache');
    assert.ok(result.embedding.cacheHits > 0);

    const after = await runtime.reader!.search({ query: '备份保留多少天', limit: 20 });
    const newHit = after.results.find((result) => result.documentId === 'zh-backup');
    assert.ok(newHit);
    assert.equal(newHit.documentVersion, 2);
    assert.match(newHit.text, /30 天/);
    assert.equal(after.meta.index.stale, false);
  } finally {
    runtime.close();
  }
});

test('embedding failure keeps the last complete generation and is retryable without leaking secrets', async () => {
  const seeded = await seedFixtureAtlas('index-failure');
  const dbPath = seeded.dbPath;
  seeded.runtime.close();

  const inner = new DeterministicTestProvider(256);
  const flaky = new FlakyProvider(inner);
  const runtime = openAtlas({ dbPath, provider: flaky });
  try {
    const edit = runtime.manager.editDocument('zh-backup', { content: '失败期间的新备份说明：保留 60 天。' });
    assert.ok(edit.job);
    await assert.rejects(runtime.manager.runNextJob(), (error: { code?: string }) => {
      assert.equal(error.code, 'EMBEDDING_FAILED');
      return true;
    });
    const failed = runtime.manager.listJobs('failed');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].failureCode, 'EMBEDDING_FAILED');
    assert.match(failed[0].failureReason ?? '', /synthetic temporary provider outage/);
    assert.doesNotMatch(failed[0].failureReason ?? '', /sk-live-should-not-persist/);

    const generation = runtime.store.getActiveGeneration()!;
    assert.equal(generation.documentVersions['zh-backup'], 1, 'last complete generation must stay active');
    assert.match(runtime.reader!.read({ documentId: 'zh-backup' }).content ?? '', /保留 60 天/);
    const other = await runtime.reader!.search({ query: 'webhook retry attempts', limit: 5 });
    assert.ok(other.results.some((result) => result.documentId === 'en-webhook'));
    assert.throws(() => runtime.reader!.read({ documentId: 'zh-backup', chunkId: `${'zh-backup'}#v1#c0` }), {
      code: 'NOT_FOUND',
    });

    flaky.failNext = false;
    const retried = runtime.manager.retryJob(failed[0].id);
    assert.equal(retried.status, 'queued');
    assert.equal(retried.attempt, 2);
    await runAllJobs(runtime);
    const fresh = await runtime.reader!.search({ query: '备份保留多少天', limit: 10 });
    assert.ok(fresh.results.some((result) => result.documentId === 'zh-backup' && result.documentVersion === 2));
  } finally {
    runtime.close();
  }
});

test('a failed model switch preserves the previous complete generation', async () => {
  const seeded = await seedFixtureAtlas('index-switch-failure');
  const dbPath = seeded.dbPath;
  seeded.runtime.close();

  const nextProvider = new FlakyProvider(new DeterministicTestProvider(128, 'test-next', 'hash-token-v2'));
  const next = openAtlas({ dbPath, provider: nextProvider });
  try {
    await assert.rejects(next.reader!.search({ query: '备份保留多少天' }), {
      code: 'INDEX_FINGERPRINT_MISMATCH',
    });
    next.manager.requestIndex();
    await assert.rejects(next.manager.runNextJob(), { code: 'EMBEDDING_FAILED' });
  } finally {
    next.close();
  }

  const previous = openAtlas({ dbPath, provider: new DeterministicTestProvider(256) });
  try {
    const response = await previous.reader!.search({ query: '备份保留多少天', limit: 5 });
    assert.ok(response.results.some((result) => result.documentId === 'zh-backup'));
    assert.equal(previous.store.getActiveGeneration()?.dimensions, 256);
  } finally {
    previous.close();
  }
});

test('model switch builds a new full generation and rejects the old fingerprint', async () => {
  const seeded = await seedFixtureAtlas('index-model-switch');
  const dbPath = seeded.dbPath;
  const oldGenerationId = seeded.runtime.store.getActiveGeneration()!.id;
  seeded.runtime.close();

  const nextProvider = new DeterministicTestProvider(128, 'test-next', 'hash-token-v2');
  const next = openAtlas({ dbPath, provider: nextProvider });
  try {
    await assert.rejects(next.reader!.search({ query: '备份保留多少天' }), {
      code: 'INDEX_FINGERPRINT_MISMATCH',
    });
    next.manager.requestIndex();
    const run = await next.manager.runNextJob();
    assert.ok(run);
    assert.equal(run.generation.dimensions, 128);
    assert.equal(run.generation.fingerprint, nextProvider.descriptor.fingerprint);
    const response = await next.reader!.search({ query: '备份保留多少天', limit: 5 });
    assert.ok(response.results.some((result) => result.documentId === 'zh-backup'));
    assert.equal(response.meta.index.generationId, run.generation.id);
    assert.notEqual(response.meta.index.generationId, oldGenerationId);
    const tables = virtualTableNames(next);
    assert.equal(tables.filter((name) => name.startsWith('fts_g_')).length, 1);
    assert.equal(tables.filter((name) => name.startsWith('vec_g_')).length, 1);
  } finally {
    next.close();
  }

  const previous = openAtlas({ dbPath, provider: new DeterministicTestProvider(256) });
  try {
    await assert.rejects(previous.reader!.search({ query: '备份保留多少天' }), {
      code: 'INDEX_FINGERPRINT_MISMATCH',
    });
  } finally {
    previous.close();
  }
});

test('editing A preserves physical B rows, cache and citations without embedding B', async () => {
  const { runtime: r } = await seedFixtureAtlas('incremental-partitions');
  const db = r.database.db;
  try {
    const storage = r.database.getMeta('index_storage');
    const first = r.store.getActiveGeneration()!;
    const chunks = () => db.prepare("SELECT rowid,* FROM chunks WHERE collection_id='en-api' ORDER BY id").all();
    const before = chunks();
    const cached = db.prepare('SELECT * FROM embedding_cache ORDER BY text_hash').all();
    const visible = (await r.reader.search({query:'webhook retry'})).results.find(x => x.documentId === 'en-webhook')!;
    db.exec(`
      CREATE TEMP TRIGGER protect_b BEFORE DELETE ON chunks WHEN OLD.collection_id='en-api'
      BEGIN SELECT RAISE(ABORT,'unchanged partition deleted'); END;
    `);
    r.manager.editDocument('zh-backup', {content:'changed backup retention'});
    const result = (await r.manager.runNextJob())!;
    assert.notEqual(first.id, result.generation.id);
    assert.equal(storage, r.database.getMeta('index_storage'));
    assert.deepEqual(chunks(), before);
    assert.equal(result.embedding.chunks, r.store.collectionStats('zh-ops').index.chunks);
    assert.equal(result.embedding.textsSent, 1);
    for (const row of cached) {
      assert.deepEqual(db.prepare('SELECT * FROM embedding_cache WHERE fingerprint=? AND text_hash=?')
        .get(row.fingerprint, row.text_hash), row);
    }
    assert.equal(r.reader.read({documentId:visible.documentId, chunkId:visible.chunkId}).chunk?.text, visible.text);
    const mixed = await r.reader.search({query:'webhook retry changed backup retention',limit:10});
    assert.deepEqual(new Set(mixed.results.map(x => x.collectionId)), new Set(['zh-ops','en-api']));
    assert.ok(mixed.results.every((hit, i) => !i || mixed.results[i-1].score >= hit.score));
    r.manager.disableCollection('zh-ops');
    const disabled = (await r.manager.runNextJob())!;
    assert.equal(disabled.embedding.chunks, 0);
    assert.equal(r.store.collectionStats('zh-ops').index.chunks, 0);
    assert.deepEqual(chunks(), before);
    r.manager.enableCollection('zh-ops');
    await runAllJobs(r);
    assert.deepEqual(chunks(), before);
    assert.equal(db.prepare('SELECT count(*) n FROM index_builds').get()?.n, 0);
    assert.equal(db.prepare('SELECT count(*) n FROM index_generations').get()?.n, 2);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { r.close(); }
});

test('empty changes skip other collections and reused IDs cannot revive a deleted citation', async () => {
  const { runtime: r } = await seedFixtureAtlas('incremental-empty');
  try {
    r.manager.disableCollection('zh-ops');
    r.manager.enableCollection('zh-ops');
    assert.equal((await r.manager.runNextJob())!.embedding.chunks, 0);
    r.manager.deleteDocument('zh-backup');
    r.manager.deleteDocument('zh-incident');
    r.manager.deleteCollection('zh-ops');
    r.manager.importDocument({...FIXTURE_DOCUMENTS[0], collectionId:'en-api', content:'replacement'});
    assert.throws(() => r.reader.read({documentId:'zh-backup',chunkId:'zh-backup#v1#c0'}), {code:'NOT_FOUND'});
    await runAllJobs(r);
    assert.equal(r.store.getActiveGeneration()?.documentVersions['zh-backup'],2);
    assert.equal(r.database.db.prepare("SELECT count(*) n FROM chunks WHERE collection_id='zh-ops'").get()?.n,0);
  } finally { r.close(); }
});
