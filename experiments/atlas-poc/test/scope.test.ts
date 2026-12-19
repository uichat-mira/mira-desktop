import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AtlasStore } from '../src/store.ts';
import { callToolJson, connectAtlasClient } from '../src/mcp/client-lib.ts';
import { prepareSeededDb } from './helpers.ts';

interface SearchPayload {
  results: Array<{ documentId: string; collectionId: string }>;
  meta: { resolvedScope: { type: string; collectionIds: string[] } };
}

test('unavailable explicit scope fails instead of widening', async () => {
  const { dbPath } = await prepareSeededDb('scope-unknown');
  const handle = await connectAtlasClient({ dbPath, engine: 'fts5' });
  try {
    await assert.rejects(
      callToolJson(handle.client, 'atlas_search', {
        query: 'backup retention',
        scope: { type: 'collections', ids: ['zh-ops', 'does-not-exist'] },
      }),
      (error: { code?: string; details?: { unavailable?: unknown[] } }) => {
        assert.equal(error.code, 'SCOPE_NOT_ACCESSIBLE');
        assert.deepEqual(error.details?.unavailable, [{ id: 'does-not-exist', reason: 'not_found' }]);
        return true;
      },
    );
  } finally {
    await handle.close();
  }
});

test('disabled collection is not searched globally and cannot be requested explicitly', async () => {
  const { dbPath } = await prepareSeededDb('scope-disabled-collection');
  const store = new AtlasStore(dbPath);
  store.setCollectionStatus('en-api', 'disabled');
  store.close();

  const handle = await connectAtlasClient({ dbPath, engine: 'fts5' });
  try {
    const global = await callToolJson<SearchPayload>(handle.client, 'atlas_search', {
      query: 'rate limit 429',
      scope: { type: 'global' },
      limit: 20,
    });
    assert.ok(global.results.length > 0);
    assert.equal(global.results.filter((result) => result.collectionId === 'en-api').length, 0);
    assert.deepEqual(
      [...new Set(global.meta.resolvedScope.collectionIds)].sort(),
      ['mixed-product', 'zh-ops'],
    );

    await assert.rejects(
      callToolJson(handle.client, 'atlas_search', {
        query: 'rate limit',
        scope: { type: 'collections', ids: ['en-api'] },
      }),
      (error: { code?: string }) => {
        assert.equal(error.code, 'SCOPE_NOT_ACCESSIBLE');
        return true;
      },
    );
  } finally {
    await handle.close();
  }
});

test('disabled or deleted documents are excluded from search and read', async () => {
  const { dbPath } = await prepareSeededDb('scope-disabled-document');
  const store = new AtlasStore(dbPath);
  store.setDocumentStatus('zh-ops-backup', 'disabled');
  store.setDocumentStatus('zh-ops-incident', 'deleted');
  store.close();

  const handle = await connectAtlasClient({ dbPath, engine: 'fts5' });
  try {
    const search = await callToolJson<SearchPayload>(handle.client, 'atlas_search', {
      query: '备份保留 14 天',
      scope: { type: 'global' },
      limit: 20,
    });
    assert.equal(search.results.filter((result) => result.documentId === 'zh-ops-backup').length, 0);

    const deletedSearch = await callToolJson<SearchPayload>(handle.client, 'atlas_search', {
      query: 'P1 告警响应',
      scope: { type: 'global' },
      limit: 20,
    });
    assert.equal(
      deletedSearch.results.filter((result) => result.documentId === 'zh-ops-incident').length,
      0,
    );

    for (const documentId of ['zh-ops-backup', 'zh-ops-incident']) {
      await assert.rejects(
        callToolJson(handle.client, 'atlas_read', { document_id: documentId }),
        (error: { code?: string }) => {
          assert.equal(error.code, 'NOT_FOUND');
          return true;
        },
      );
    }
  } finally {
    await handle.close();
  }
});

test('embedding fingerprint mismatch is reported, never silently served', async () => {
  const { dbPath } = await prepareSeededDb('scope-fingerprint');
  const handle = await connectAtlasClient({
    dbPath,
    engine: 'fts5',
    env: { ATLAS_POC_DIM: '128' },
  });
  try {
    await assert.rejects(
      callToolJson(handle.client, 'atlas_search', { query: '备份保留多少天' }),
      (error: { code?: string; details?: { fingerprint?: string } }) => {
        assert.equal(error.code, 'INDEX_FINGERPRINT_MISMATCH');
        assert.match(error.details?.fingerprint ?? '', /d128/);
        return true;
      },
    );
  } finally {
    await handle.close();
  }
});

test('stale corpus version is reported, never served as a valid index', async () => {
  const { dbPath } = await prepareSeededDb('scope-stale');
  const store = new AtlasStore(dbPath);
  const previous = store.corpusVersion();
  store.bumpCorpusVersion();
  store.close();

  const handle = await connectAtlasClient({ dbPath, engine: 'fts5' });
  try {
    await assert.rejects(
      callToolJson(handle.client, 'atlas_search', { query: '备份保留多少天' }),
      (error: { code?: string; details?: { corpusVersion?: number; indexCorpusVersion?: number } }) => {
        assert.equal(error.code, 'INDEX_STALE');
        assert.equal(error.details?.indexCorpusVersion, previous);
        assert.equal(error.details?.corpusVersion, previous + 1);
        return true;
      },
    );
  } finally {
    await handle.close();
  }
});
