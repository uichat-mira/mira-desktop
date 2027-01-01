import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UNCATEGORIZED_COLLECTION, isUncategorizedCollectionId } from '../src/config.ts';
import { openTestAtlas } from './helpers.ts';

test('uncategorized collection is idempotent, stable and protected', () => {
  const { runtime } = openTestAtlas('management-api-uncategorized');
  try {
    const first = runtime.manager.ensureUncategorizedCollection();
    const second = runtime.manager.ensureUncategorizedCollection();
    assert.equal(first.id, UNCATEGORIZED_COLLECTION.id);
    assert.equal(first.name, UNCATEGORIZED_COLLECTION.name);
    assert.equal(second.id, first.id);
    assert.equal(runtime.store.listCollections(true).length, 1);
    assert.equal(isUncategorizedCollectionId(first.id), true);

    assert.throws(() => runtime.manager.updateCollection(first.id, { name: 'Renamed' }), { code: 'CONFLICT' });
    assert.throws(() => runtime.manager.disableCollection(first.id), { code: 'CONFLICT' });
    assert.throws(() => runtime.manager.deleteCollection(first.id), { code: 'CONFLICT' });
    assert.throws(() => runtime.manager.createCollection({ name: UNCATEGORIZED_COLLECTION.name }), {
      code: 'CONFLICT',
    });
    assert.equal(runtime.store.requireCollection(first.id).status, 'active');

    const custom = runtime.manager.createCollection({ id: 'custom', name: 'Custom' });
    runtime.manager.disableCollection(custom.id);
    assert.deepEqual(
      runtime.store.listCollections(true).map((collection) => collection.id).sort(),
      [UNCATEGORIZED_COLLECTION.id, 'custom'].sort(),
    );
    runtime.manager.deleteCollection(custom.id);
  } finally {
    runtime.close();
  }
});

test('management summaries exclude source content and detail is on demand', () => {
  const { runtime } = openTestAtlas('management-api-detail');
  try {
    const uncategorized = runtime.manager.ensureUncategorizedCollection();
    const imported = runtime.manager.importDocument({
      id: 'doc-a',
      collectionId: uncategorized.id,
      title: 'Source A',
      mediaType: 'text/plain',
      content: 'first source body',
    });
    assert.equal(imported.created, true);
    const summaries = runtime.manager.listDocumentSummaries().items;
    assert.equal(summaries.length, 1);
    assert.equal('content' in summaries[0], false);
    assert.equal('normalizedText' in summaries[0], false);
    assert.equal(summaries[0].indexStatus, 'pending');

    runtime.manager.disableDocument('doc-a');
    const detail = runtime.manager.documentDetail('doc-a');
    assert.equal(detail.document.status, 'disabled');
    assert.equal(detail.document.content, 'first source body');
    assert.deepEqual(detail.versions.map((version) => version.version), [1]);
    assert.equal(runtime.manager.documentVersion('doc-a', 1).content, 'first source body');

    runtime.manager.deleteDocument('doc-a');
    assert.throws(() => runtime.manager.documentDetail('doc-a'), { code: 'NOT_FOUND' });
    assert.throws(() => runtime.manager.documentVersion('doc-a', 1), { code: 'NOT_FOUND' });
    assert.equal(runtime.store.getDocument('doc-a')?.content, '');
  } finally {
    runtime.close();
  }
});

test('expected version is checked inside the same write transaction', () => {
  const { runtime } = openTestAtlas('management-api-version');
  try {
    const collection = runtime.manager.createCollection({ id: 'c', name: 'C' });
    runtime.manager.importDocument({
      id: 'd',
      collectionId: collection.id,
      title: 'D',
      mediaType: 'text/plain',
      content: 'version one',
    });
    const edited = runtime.manager.editDocument('d', { content: 'version two' }, { expectedVersion: 1 });
    assert.equal(edited.document.contentVersion, 2);
    assert.throws(
      () => runtime.manager.editDocument('d', { content: 'stale edit' }, { expectedVersion: 1 }),
      { code: 'SOURCE_CHANGED' },
    );
    assert.equal(runtime.store.getDocument('d')?.content, 'version two');
    assert.equal(runtime.store.getDocument('d')?.contentVersion, 2);
    assert.throws(
      () => runtime.manager.editDocument('d', { content: 'future edit' }, { expectedVersion: 99 }),
      { code: 'SOURCE_CHANGED' },
    );
  } finally {
    runtime.close();
  }
});
