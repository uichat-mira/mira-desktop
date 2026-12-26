import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAtlas } from '../src/runtime.ts';
import { DeterministicTestProvider } from './support/providers.ts';
import { runAllJobs, openTestAtlas } from './helpers.ts';

test('collections support CRUD, status, statistics and safe deletion', async () => {
  const { runtime } = openTestAtlas('management-collections');
  try {
    const alpha = runtime.manager.createCollection({
      id: 'alpha',
      name: 'Alpha',
      description: 'first',
      tags: ['a', 'b'],
    });
    assert.equal(alpha.status, 'active');
    assert.deepEqual(alpha.tags, ['a', 'b']);
    runtime.manager.createCollection({ id: 'beta', name: 'Beta' });
    assert.equal(runtime.store.listCollections().length, 2);
    assert.throws(() => runtime.manager.createCollection({ id: 'alpha-2', name: 'Alpha' }), { code: 'CONFLICT' });

    const updated = runtime.manager.updateCollection('beta', { description: 'second', tags: ['x'] });
    assert.equal(updated.description, 'second');
    assert.deepEqual(updated.tags, ['x']);
    assert.equal(runtime.manager.setCollectionStatus('beta', 'disabled').status, 'disabled');
    assert.deepEqual(runtime.store.listCollections().map((collection) => collection.id), ['alpha']);
    assert.deepEqual(
      runtime.store.listCollections(true).map((collection) => collection.id),
      ['alpha', 'beta'],
    );

    runtime.manager.importDocument({
      id: 'alpha-doc',
      collectionId: 'alpha',
      title: 'Alpha doc',
      mediaType: 'text/plain',
      content: 'Alpha collection content.',
    });
    assert.throws(() => runtime.manager.deleteCollection('alpha'), { code: 'CONFLICT' });
    const stats = runtime.store.collectionStats('alpha');
    assert.equal(stats.documents.active, 1);
    assert.equal(stats.index.pending, 1);
    await runAllJobs(runtime);
    assert.equal(runtime.store.collectionStats('alpha').index.indexed, 1);
    assert.ok(runtime.store.collectionStats('alpha').index.chunks > 0);

    runtime.manager.deleteDocument('alpha-doc');
    assert.equal(runtime.store.collectionStats('alpha').documents.deleted, 1);
    runtime.manager.deleteCollection('alpha');
    assert.equal(runtime.store.getCollection('alpha'), null);
  } finally {
    runtime.close();
  }
});

test('collection counts preserve empty and disabled collections without per-collection reads', (t) => {
  const { runtime } = openTestAtlas('collection-counts');
  try {
    const { manager, reader, store } = runtime;
    for (const id of ['disabled', 'empty', 'active']) manager.createCollection({ id, name: id });
    for (const id of ['live', 'off', 'gone', 'hidden']) {
      manager.importDocument({
        id, collectionId: id === 'hidden' ? 'disabled' : 'active',
        title: id, mediaType: 'text/plain', content: 'test ' + id,
      });
    }
    manager.disableDocument('off');
    manager.deleteDocument('gone');
    manager.setCollectionStatus('disabled', 'disabled');
    const visible = store.listCollections();
    const prepare = t.mock.method(store.database.db, 'prepare');
    assert.deepEqual(reader.listCollections(), visible.map((collection) => ({
      ...collection, documentCount: collection.id === 'active' ? 1 : 0,
    })));
    assert.equal(prepare.mock.callCount(), 1);
    prepare.mock.resetCalls();
    const counts = store.listCollectionsWithCounts(true);
    assert.equal(prepare.mock.callCount(), 1);
    assert.deepEqual(counts.map(({ collection, active, disabled, deleted }) =>
      [collection.id, active, disabled, deleted]), [
      ['active', 1, 1, 1], ['disabled', 1, 0, 0], ['empty', 0, 0, 0],
    ]);
  } finally {
    runtime.close();
  }
});

test('document import preserves raw UTF-8, CRLF, source, version history and status', async () => {
  const { runtime } = openTestAtlas('management-documents');
  try {
    runtime.manager.createCollection({ id: 'docs', name: 'Docs' });
    const content = '# 标题\r\n\r\n第一段中文内容。\r\nSecond line.\r\n';
    const imported = runtime.manager.importDocument({
      id: 'doc-1',
      collectionId: 'docs',
      title: 'Doc 1',
      sourcePath: '/tmp/source/doc.md',
      mediaType: 'text/markdown',
      content,
    });
    assert.equal(imported.created, true);
    assert.equal(imported.contentChanged, true);
    assert.ok(imported.job, 'content import must queue an index job');
    assert.equal(imported.document.content, content);
    assert.equal(imported.document.normalizedText.includes('\r'), false);
    assert.equal(imported.document.sourcePath, '/tmp/source/doc.md');
    assert.equal(imported.document.mediaType, 'text/markdown');
    assert.equal(imported.document.contentVersion, 1);
    assert.deepEqual(runtime.manager.documentVersions('doc-1').map((version) => version.version), [1]);

    const unchanged = runtime.manager.importDocument({
      id: 'doc-1',
      collectionId: 'docs',
      title: 'Doc 1 renamed',
      sourcePath: '/tmp/source/doc.md',
      mediaType: 'text/markdown',
      content,
    });
    assert.equal(unchanged.created, false);
    assert.equal(unchanged.contentChanged, false);
    assert.equal(unchanged.job, null, 'metadata-only change does not need an index generation');
    assert.equal(unchanged.document.contentVersion, 1);
    assert.equal(unchanged.document.title, 'Doc 1 renamed');
    assert.equal(runtime.manager.documentVersions('doc-1').length, 1);

    const edited = runtime.manager.editDocument('doc-1', { content: '更新后的内容。\r\n' });
    assert.equal(edited.document.contentVersion, 2);
    assert.ok(edited.job);
    const versions = runtime.manager.documentVersions('doc-1');
    assert.deepEqual(versions.map((version) => version.version), [1, 2]);
    assert.equal(versions[0].content, content);
    assert.equal(versions[1].content, '更新后的内容。\r\n');

    assert.throws(
      () => runtime.manager.importDocument({ collectionId: 'docs', title: 'bad', mediaType: 'application/pdf', content: 'x' }),
      { code: 'INVALID_ARGUMENT' },
    );
    assert.throws(
      () =>
        runtime.manager.importDocument({
          id: '',
          collectionId: 'docs',
          title: 'bad',
          mediaType: 'text/plain',
          content: 'x',
        }),
      { code: 'INVALID_ARGUMENT' },
    );
    assert.throws(
      () => runtime.manager.importDocument({ collectionId: 'missing', title: 'bad', mediaType: 'text/plain', content: 'x' }),
      { code: 'NOT_FOUND' },
    );

    runtime.manager.disableDocument('doc-1');
    assert.equal(runtime.store.getDocument('doc-1')?.status, 'disabled');
    runtime.manager.enableDocument('doc-1');
    assert.equal(runtime.store.getDocument('doc-1')?.status, 'active');
    runtime.manager.deleteDocument('doc-1');
    const deleted = runtime.store.getDocument('doc-1');
    assert.equal(deleted?.status, 'deleted');
    assert.equal(deleted?.content, '');
    assert.equal(deleted?.contentHash, '');
    assert.deepEqual(runtime.manager.documentVersions('doc-1'), []);
    assert.throws(() => runtime.manager.editDocument('doc-1', { title: 'x' }), { code: 'NOT_FOUND' });
  } finally {
    runtime.close();
  }
});

test('management records and source versions survive reopening the same database', async () => {
  const opened = openTestAtlas('management-reopen');
  const dbPath = opened.dbPath;
  try {
    opened.runtime.manager.createCollection({ id: 'persist', name: 'Persist' });
    const imported = opened.runtime.manager.importDocument({
      id: 'persist-doc',
      collectionId: 'persist',
      title: 'Persist',
      sourcePath: '/docs/persist.md',
      mediaType: 'text/markdown',
      content: '# 持久化\r\n\r\n重开之后仍然存在。\r\n',
    });
    assert.ok(imported.job);
    await runAllJobs(opened.runtime);
  } finally {
    opened.runtime.close();
  }

  const reopened = openAtlas({ dbPath, provider: new DeterministicTestProvider(256) });
  try {
    const collection = reopened.store.getCollection('persist');
    assert.equal(collection?.name, 'Persist');
    const document = reopened.store.getDocument('persist-doc');
    assert.equal(document?.contentVersion, 1);
    assert.equal(document?.sourcePath, '/docs/persist.md');
    assert.equal(document?.content, '# 持久化\r\n\r\n重开之后仍然存在。\r\n');
    assert.equal(reopened.manager.documentVersions('persist-doc').length, 1);
    assert.equal(reopened.store.stats().documents.indexed, 1);
    const response = await reopened.reader!.search({ query: '重开之后仍然存在', limit: 5 });
    assert.ok(response.results.some((result) => result.documentId === 'persist-doc'));
    assert.equal(reopened.store.integrityCheck(), 'ok');
  } finally {
    reopened.close();
  }
});

test('document index status becomes indexed only for the current published version', async () => {
  const { runtime } = openTestAtlas('management-status');
  try {
    runtime.manager.createCollection({ id: 'c', name: 'C' });
    runtime.manager.importDocument({
      id: 'd',
      collectionId: 'c',
      title: 'D',
      mediaType: 'text/plain',
      content: '版本一的内容。',
    });
    assert.equal(runtime.manager.listDocumentSummaries().items[0].indexStatus, 'pending');
    await runAllJobs(runtime);
    assert.equal(runtime.manager.listDocumentSummaries().items[0].indexStatus, 'indexed');
    const edited = runtime.manager.editDocument('d', { content: '版本二的内容。' });
    assert.equal(edited.document.contentVersion, 2);
    assert.equal(runtime.manager.listDocumentSummaries().items[0].indexStatus, 'pending');
    assert.equal(runtime.store.stats().activeGeneration?.stale, true);
    await runAllJobs(runtime);
    assert.equal(runtime.manager.listDocumentSummaries().items[0].indexStatus, 'indexed');
    assert.equal(runtime.store.stats().activeGeneration?.stale, false);
  } finally {
    runtime.close();
  }
});
