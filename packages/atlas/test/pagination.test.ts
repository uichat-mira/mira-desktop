import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openTestAtlas, runAllJobs } from './helpers.ts';
import { DeterministicTestProvider } from './support/providers.ts';

function seedDocuments(
  runtime: ReturnType<typeof openTestAtlas>['runtime'],
  collectionId: string,
  count: number,
  prefix = 'doc',
  timestamp = '2026-12-01T00:00:00.000Z',
) {
  const insert = runtime.database.db.prepare(
    `INSERT INTO documents(id, collection_id, title, source_path, origin, media_type, content, normalized_text,
       content_hash, content_version, status, created_at, updated_at)
     VALUES (?, ?, ?, '', 'create', 'text/plain', ?, ?, ?, 1, 'active', ?, ?)`,
  );
  runtime.store.write(() => {
    for (let index = 0; index < count; index += 1) {
      const id = `${prefix}-${String(index).padStart(4, '0')}`;
      const content = `synthetic body ${id}`;
      insert.run(id, collectionId, `Document ${prefix} ${index}`, content, content, `hash-${id}`, timestamp, timestamp);
    }
  });
}

test('document summaries paginate by unique stable keys without OFFSET or content fields', () => {
  const { runtime } = openTestAtlas('pagination-contract');
  try {
    const collection = runtime.manager.createCollection({ id: 'c', name: 'C' });
    runtime.manager.importDocument({
      id: 'only',
      collectionId: collection.id,
      title: 'Only',
      mediaType: 'text/plain',
      content: 'body',
    });

    const first = runtime.manager.listDocumentSummaries();
    assert.deepEqual(first.items.map((item) => item.id), ['only']);
    assert.equal(first.nextCursor, null);
    assert.equal('content' in first.items[0], false);
    assert.equal('normalizedText' in first.items[0], false);
    assert.equal(first.items[0].indexStatus, 'pending');
    assert.deepEqual(
      first.items.map((item) => Object.keys(item).sort()),
      [[
        'collectionId', 'contentVersion', 'createdAt', 'id', 'indexStatus', 'mediaType',
        'origin', 'sourcePath', 'status', 'title', 'updatedAt',
      ]],
    );

    const emptyCollection = runtime.manager.createCollection({ id: 'empty', name: 'Empty' });
    assert.deepEqual(runtime.manager.listDocumentSummaries({ collectionId: emptyCollection.id }), {
      items: [],
      nextCursor: null,
    });

    assert.throws(() => runtime.manager.listDocumentSummaries({ limit: 0 }), { code: 'INVALID_ARGUMENT' });
    assert.throws(() => runtime.manager.listDocumentSummaries({ limit: 201 }), { code: 'INVALID_ARGUMENT' });
    assert.throws(() => runtime.manager.listDocumentSummaries({ limit: 1.5 }), { code: 'INVALID_ARGUMENT' });
    assert.throws(() => runtime.manager.listDocumentSummaries({ cursor: 'not-a-cursor!' }), { code: 'INVALID_ARGUMENT' });
    assert.throws(
      () => runtime.manager.listDocumentSummaries({ cursor: Buffer.from('{}').toString('base64url') }),
      { code: 'INVALID_ARGUMENT' },
    );
    assert.throws(
      () => runtime.manager.listDocumentSummaries({ q: 'x'.repeat(201) }),
      { code: 'INVALID_ARGUMENT' },
    );
    assert.throws(
      () => runtime.manager.listDocumentSummaries({ indexStatus: 'bogus' as never }),
      { code: 'INVALID_ARGUMENT' },
    );
  } finally {
    runtime.close();
  }
});

test('equal sort values paginate without duplicates or gaps and cursors are filter-bound', () => {
  const { runtime } = openTestAtlas('pagination-keyset');
  try {
    const alpha = runtime.manager.createCollection({ id: 'alpha', name: 'Alpha' });
    const beta = runtime.manager.createCollection({ id: 'beta', name: 'Beta' });
    seedDocuments(runtime, alpha.id, 125, 'a');
    seedDocuments(runtime, beta.id, 5, 'b');

    const defaults = runtime.manager.listDocumentSummaries({ collectionId: alpha.id });
    assert.equal(defaults.items.length, 50);
    assert.ok(defaults.nextCursor);

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let last: { items: unknown[]; nextCursor: string | null } | null = null;
    do {
      const page = runtime.manager.listDocumentSummaries({ collectionId: alpha.id, limit: 30, cursor });
      pages += 1;
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
      last = page;
    } while (cursor);
    assert.equal(pages, 5);
    assert.equal(seen.length, 125);
    assert.equal(new Set(seen).size, 125);
    assert.equal(last?.nextCursor, null);
    const expected = Array.from({ length: 125 }, (_, index) => `a-${String(index).padStart(4, '0')}`).sort().reverse();
    assert.deepEqual(seen, expected);

    const betaPage = runtime.manager.listDocumentSummaries({ collectionId: beta.id, limit: 30 });
    assert.equal(betaPage.items.length, 5);
    assert.equal(betaPage.nextCursor, null);

    assert.throws(
      () => runtime.manager.listDocumentSummaries({ collectionId: beta.id, cursor: defaults.nextCursor! }),
      { code: 'INVALID_ARGUMENT' },
    );
    assert.throws(
      () => runtime.manager.listDocumentSummaries({ collectionId: alpha.id, q: 'Document', cursor: defaults.nextCursor! }),
      { code: 'INVALID_ARGUMENT' },
    );
  } finally {
    runtime.close();
  }
});

test('backend search, collection and index-status filters combine with cursor pagination', async () => {
  const { runtime } = openTestAtlas('pagination-filters', { provider: new DeterministicTestProvider() });
  try {
    const active = runtime.manager.createCollection({ id: 'active', name: 'Active' });
    const disabled = runtime.manager.createCollection({ id: 'disabled', name: 'Disabled' });
    for (const [id, collectionId, title] of [
      ['a1', active.id, 'Alpha One'],
      ['a2', active.id, 'Beta Two'],
      ['a3', active.id, 'alpha Three'],
      ['d1', disabled.id, 'Alpha Disabled'],
    ] as const) {
      runtime.manager.importDocument({
        id,
        collectionId,
        title,
        mediaType: 'text/plain',
        content: `body ${id}`,
      });
    }
    await runAllJobs(runtime);
    runtime.manager.importDocument({
      id: 'a4',
      collectionId: active.id,
      title: 'Alpha Pending',
      mediaType: 'text/plain',
      content: 'body a4',
    });
    runtime.manager.disableDocument('a2');
    runtime.manager.disableCollection(disabled.id);
    runtime.manager.deleteDocument('a3');

    const search = runtime.manager.listDocumentSummaries({ collectionId: active.id, q: 'ALPHA' });
    assert.deepEqual(search.items.map((item) => item.id).sort(), ['a1', 'a4']);
    const pendingSearch = runtime.manager.listDocumentSummaries({ collectionId: active.id, q: 'pending' });
    assert.deepEqual(pendingSearch.items.map((item) => item.id), ['a4']);
    assert.equal(pendingSearch.items[0].indexStatus, 'pending');

    const indexed = runtime.manager.listDocumentSummaries({ indexStatus: 'indexed', limit: 10 });
    assert.deepEqual(indexed.items.map((item) => item.id), ['a1']);
    assert.equal(indexed.nextCursor, null);

    const pending = runtime.manager.listDocumentSummaries({ indexStatus: 'pending', limit: 10 });
    assert.deepEqual(pending.items.map((item) => item.id), ['a4']);
    assert.equal(pending.items[0].indexStatus, 'pending');

    const excluded = runtime.manager.listDocumentSummaries({ indexStatus: 'excluded', limit: 10 });
    assert.deepEqual(excluded.items.map((item) => item.id).sort(), ['a2', 'd1']);
    // Deleted documents are excluded from the default list, but appear in includeDeleted listings.
    assert.equal(excluded.items.some((item) => item.id === 'a3'), false);
    assert.ok(excluded.items.every((item) => item.indexStatus === 'excluded'));

    const withDeleted = runtime.manager.listDocumentSummaries({ includeDeleted: true, collectionId: active.id });
    assert.ok(withDeleted.items.some((item) => item.id === 'a3' && item.status === 'deleted'));

    runtime.manager.editDocument('a1', { content: 'body a1 changed' });
    const afterEdit = runtime.manager.listDocumentSummaries({ collectionId: active.id, limit: 10 });
    assert.equal(afterEdit.items.find((item) => item.id === 'a1')?.indexStatus, 'pending');
    assert.equal(afterEdit.items[0].id, 'a1', 'updated document refreshes to the top of the order');
    runtime.manager.deleteDocument('a4');
    const afterDelete = runtime.manager.listDocumentSummaries({ collectionId: active.id, limit: 10 });
    assert.equal(afterDelete.items.some((item) => item.id === 'a4'), false);
    runtime.manager.disableDocument('a1');
    const afterDisable = runtime.manager.listDocumentSummaries({ collectionId: active.id, limit: 10 });
    assert.equal(afterDisable.items.find((item) => item.id === 'a1')?.status, 'disabled');
    assert.equal(afterDisable.items.find((item) => item.id === 'a1')?.indexStatus, 'excluded');
  } finally {
    runtime.close();
  }
});

test('sparse filters page once, preserve zero-chunk documents and reject stale versions', async () => {
  const { runtime } = openTestAtlas('pagination-sparse', { provider: new DeterministicTestProvider() });
  try {
    const { id: collectionId } = runtime.manager.createCollection({ id: 'sparse', name: 'Sparse' });
    for (const id of ['empty', 'current', 'stale']) {
      runtime.manager.importDocument({
        collectionId, id, title: id, mediaType: 'text/plain', content: id === 'empty' ? '' : id,
      });
    }
    const query = { collectionId, indexStatus: 'indexed', limit: 1 } as const;
    assert.deepEqual(runtime.manager.listDocumentSummaries(query), { items: [], nextCursor: null });
    await runAllJobs(runtime);
    runtime.manager.editDocument('stale', { content: 'next' });
    seedDocuments(runtime, collectionId, 1501, 'bulk', '2030-01-01T00:00:00.000Z');

    runtime.manager.listDocumentSummaries({ collectionId }); // Prime the immutable generation.
    const db = runtime.database.db;
    const prepare = db.prepare.bind(db);
    const sql: string[] = [];
    db.prepare = (statement) => {
      sql.push(statement);
      return prepare(statement);
    };
    const first = runtime.manager.listDocumentSummaries(query);
    assert.ok(first.nextCursor);
    const last = runtime.manager.listDocumentSummaries({ ...query, cursor: first.nextCursor });
    assert.equal(last.nextCursor, null);
    assert.deepEqual([...first.items, ...last.items].map(d => d.id).sort(), ['current', 'empty']);
    assert.equal(sql.length, 4, 'one generation lookup and one statement per page');
    assert.equal(sql.filter(s => s.includes('FROM documents d')).length, 2);

    const pending = runtime.manager.listDocumentSummaries({ indexStatus: 'pending', q: 'stale' });
    assert.deepEqual(pending.items.map(d => d.id), ['stale']);
    const filtered = sql.at(-1)!;
    const plan = prepare(`EXPLAIN QUERY PLAN ${filtered}`).all('stale', 51);
    assert.match(JSON.stringify(plan), /documents_page_live_idx/);
    assert.doesNotMatch(JSON.stringify(plan), /TEMP B-TREE/i);
    sql.length = 0;
    runtime.manager.listDocumentSummaries({ collectionId });
    runtime.manager.listDocumentSummaries({ collectionId });
    assert.doesNotMatch(sql.join(' '), /json_each/i, 'ordinary pages must not expand version JSON');
    assert.equal(sql.filter(s => s.includes('FROM index_generations')).length, 0);
    db.prepare = prepare;
    assert.deepEqual(
      runtime.manager.listDocumentSummaries({ collectionId, indexStatus: 'indexed', q: 'stale' }).items, [],
    );
  } finally {
    runtime.close();
  }
});

test('document page query uses indexes, no OFFSET and a constant number of prepared statements', () => {
  const { runtime } = openTestAtlas('pagination-plan');
  try {
    const collection = runtime.manager.createCollection({ id: 'plan', name: 'Plan' });
    seedDocuments(runtime, collection.id, 1000, 'p');

    const raw = runtime.database.db;
    const plan = raw
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT d.id, d.collection_id, d.title, d.source_path, d.origin, d.media_type,
                d.content_version, d.status, d.created_at, d.updated_at,
                c.status AS collection_status
         FROM documents d
         LEFT JOIN collections c ON c.id = d.collection_id
         WHERE d.collection_id = ? AND d.status != 'deleted'
           AND (d.updated_at, d.id) < (?, ?)
         ORDER BY d.updated_at DESC, d.id DESC
         LIMIT ?`,
      )
      .all('plan', '2026-12-02', 'p-9999', 51) as Array<{ detail: string }>;
    const planText = plan.map((row) => row.detail).join('\n');
    assert.match(planText, /documents_collection_page_all_idx.*updated_at/);
    assert.doesNotMatch(planText, /TEMP B-TREE/i);
    assert.doesNotMatch(planText, /SCAN d\b/);
    const globalPlan = raw
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT d.id
         FROM documents d
         LEFT JOIN collections c ON c.id = d.collection_id
         WHERE d.status != 'deleted'
           AND (d.updated_at, d.id) < (?, ?)
         ORDER BY d.updated_at DESC, d.id DESC
         LIMIT ?`,
      )
      .all('2026-12-02', 'p-9999', 51) as Array<{ detail: string }>;
    const globalPlanText = globalPlan.map((row) => row.detail).join('\n');
    assert.match(globalPlanText, /documents_page_live_idx/);
    assert.doesNotMatch(globalPlanText, /TEMP B-TREE/i);

    const statements: string[] = [];
    const originalPrepare = raw.prepare.bind(raw);
    (raw as unknown as { prepare: typeof raw.prepare }).prepare = ((sql: string) => {
      statements.push(sql);
      return originalPrepare(sql);
    }) as typeof raw.prepare;
    try {
      const page = runtime.manager.listDocumentSummaries({ collectionId: collection.id });
      assert.equal(page.items.length, 50);
      assert.ok(statements.length >= 2 && statements.length <= 3);
      assert.ok(statements.every((sql) => !/\bOFFSET\b/i.test(sql)));
      assert.ok(statements.every((sql) => !/\bcontent\b|\bnormalized_text\b|\bcontent_hash\b/.test(sql)));

      statements.length = 0;
      const second = runtime.manager.listDocumentSummaries({ collectionId: collection.id, cursor: page.nextCursor! });
      assert.equal(second.items.length, 50);
      assert.equal(statements.length, 2);
      assert.equal(statements.some((sql) => /FROM documents d/.test(sql)), true);

      statements.length = 0;
      const small = runtime.manager.listDocumentSummaries({ collectionId: collection.id, limit: 10 });
      assert.equal(small.items.length, 10);
      assert.equal(statements.length, 2, 'query count does not scale with page size or document count');
    } finally {
      (raw as unknown as { prepare: typeof raw.prepare }).prepare = originalPrepare as typeof raw.prepare;
    }
  } finally {
    runtime.close();
  }
});
