import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AtlasError } from '../src/errors.ts';
import { fuseRrf } from '../src/reader.ts';
import {
  DEFAULT_RETRIEVAL_POLICY,
  RETRIEVAL_LIMITS,
  resolveEffectiveRetrieval,
  validateRetrievalPolicy,
  type RetrievalPolicy,
} from '../src/retrieval-policy.ts';
import { openAtlas } from '../src/runtime.ts';
import { freshDatabasePath, seedFixtureAtlas } from './helpers.ts';
import { DeterministicTestProvider } from './support/providers.ts';

const close = (value: number) => Math.abs(value) < 1e-12;

test('retrieval policy defaults and strict validation reject invalid values', () => {
  assert.deepEqual(DEFAULT_RETRIEVAL_POLICY, {
    mode: 'hybrid',
    lexicalWeight: 50,
    vectorWeight: 50,
    rrfK: 60,
    candidateLimit: 40,
    defaultLimit: 5,
  });
  assert.deepEqual(validateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY }), DEFAULT_RETRIEVAL_POLICY);

  const valid: RetrievalPolicy = {
    mode: 'lexical',
    lexicalWeight: 30,
    vectorWeight: 70,
    rrfK: 5,
    candidateLimit: 50,
    defaultLimit: 10,
  };
  assert.deepEqual(validateRetrievalPolicy(valid), valid);

  const invalid: unknown[] = [
    null,
    [],
    {},
    { ...DEFAULT_RETRIEVAL_POLICY, extra: true },
    { ...DEFAULT_RETRIEVAL_POLICY, mode: 'semantic' },
    { ...DEFAULT_RETRIEVAL_POLICY, lexicalWeight: 0, vectorWeight: 100 },
    { ...DEFAULT_RETRIEVAL_POLICY, lexicalWeight: 100, vectorWeight: 0 },
    { ...DEFAULT_RETRIEVAL_POLICY, lexicalWeight: 30, vectorWeight: 60 },
    { ...DEFAULT_RETRIEVAL_POLICY, lexicalWeight: 30.5, vectorWeight: 69.5 },
    { ...DEFAULT_RETRIEVAL_POLICY, lexicalWeight: '50', vectorWeight: 50 },
    { ...DEFAULT_RETRIEVAL_POLICY, rrfK: 0 },
    { ...DEFAULT_RETRIEVAL_POLICY, rrfK: RETRIEVAL_LIMITS.maxRrfK + 1 },
    { ...DEFAULT_RETRIEVAL_POLICY, rrfK: 1.5 },
    { ...DEFAULT_RETRIEVAL_POLICY, candidateLimit: 0 },
    { ...DEFAULT_RETRIEVAL_POLICY, candidateLimit: RETRIEVAL_LIMITS.maxCandidateLimit + 1 },
    { ...DEFAULT_RETRIEVAL_POLICY, defaultLimit: 0 },
    { ...DEFAULT_RETRIEVAL_POLICY, defaultLimit: RETRIEVAL_LIMITS.maxDefaultLimit + 1 },
    { ...DEFAULT_RETRIEVAL_POLICY, candidateLimit: 7, defaultLimit: 8 },
    { ...DEFAULT_RETRIEVAL_POLICY, mode: undefined },
  ];
  for (const candidate of invalid) {
    assert.throws(() => validateRetrievalPolicy(candidate), { code: 'INVALID_ARGUMENT' });
  }
});

test('retrieval policy persists across reopen and tampered storage fails closed', () => {
  const dbPath = freshDatabasePath('retrieval-persist');
  const first = openAtlas({ dbPath, provider: new DeterministicTestProvider() });
  const saved: RetrievalPolicy = {
    mode: 'vector',
    lexicalWeight: 30,
    vectorWeight: 70,
    rrfK: 5,
    candidateLimit: 50,
    defaultLimit: 10,
  };
  try {
    assert.deepEqual(first.manager.retrievalPolicy(), DEFAULT_RETRIEVAL_POLICY);
    first.manager.updateRetrievalPolicy(saved);
    assert.deepEqual(first.manager.retrievalPolicy(), saved);
    assert.throws(() => first.manager.updateRetrievalPolicy({ ...saved, rrfK: -1 }), {
      code: 'INVALID_ARGUMENT',
    });
    assert.deepEqual(first.manager.retrievalPolicy(), saved);
  } finally {
    first.close();
  }

  const second = openAtlas({ dbPath, provider: null });
  try {
    assert.deepEqual(second.manager.retrievalPolicy(), saved);
    second.manager.resetRetrievalPolicy();
    assert.deepEqual(second.manager.retrievalPolicy(), DEFAULT_RETRIEVAL_POLICY);
    second.database.setMeta('retrieval_policy', '{"mode":"broken"}');
    assert.throws(() => second.manager.retrievalPolicy(), { code: 'DATA_INTEGRITY' });
  } finally {
    second.close();
  }
});

test('weighted RRF preserves equal-weight ordering, deduplicates, ties deterministically and handles empty lists', () => {
  const lexical = [
    { chunkId: 'b', score: -1 },
    { chunkId: 'a', score: -2 },
  ];
  const vector = [
    { chunkId: 'a', distance: 0.1 },
    { chunkId: 'c', distance: 0.2 },
    { chunkId: 'b', distance: 0.3 },
  ];
  const equal = fuseRrf(lexical, vector, {
    rrfK: 60,
    lexicalWeight: 0.5,
    vectorWeight: 0.5,
  });
  assert.deepEqual(
    equal.map((hit) => hit.chunkId),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(equal, [
    { chunkId: 'a', score: 0.5 / 62 + 0.5 / 61, ranks: { lexical: 2, vector: 1 } },
    { chunkId: 'b', score: 0.5 / 61 + 0.5 / 63, ranks: { lexical: 1, vector: 3 } },
    { chunkId: 'c', score: 0.5 / 62, ranks: { lexical: null, vector: 2 } },
  ]);

  const legacy = new Map<string, number>();
  lexical.forEach((hit, index) => legacy.set(hit.chunkId, 1 / (60 + index + 1)));
  vector.forEach((hit, index) => {
    legacy.set(hit.chunkId, (legacy.get(hit.chunkId) ?? 0) + 1 / (60 + index + 1));
  });
  const legacyOrder = [...legacy.entries()]
    .sort(([leftId, leftScore], [rightId, rightScore]) => rightScore - leftScore || leftId.localeCompare(rightId))
    .map(([id]) => id);
  assert.deepEqual(
    equal.map((hit) => hit.chunkId),
    legacyOrder,
  );
  for (const hit of equal) {
    assert.ok(close(hit.score - legacy.get(hit.chunkId)! * 0.5));
  }

  const weighted = fuseRrf(lexical, vector, {
    rrfK: 5,
    lexicalWeight: 0.3,
    vectorWeight: 0.7,
  });
  assert.deepEqual(
    weighted.map((hit) => hit.chunkId),
    ['a', 'b', 'c'],
  );
  assert.ok(weighted[0].score > equal[0].score);

  const tied = fuseRrf(
    [{ chunkId: 'chunk-z', score: 1 }],
    [{ chunkId: 'chunk-a', distance: 0 }],
    { rrfK: 60, lexicalWeight: 0.5, vectorWeight: 0.5 },
  );
  assert.deepEqual(
    tied.map((hit) => hit.chunkId),
    ['chunk-a', 'chunk-z'],
  );
  assert.deepEqual(fuseRrf([], []), []);
  assert.deepEqual(fuseRrf([], vector, { lexicalWeight: 0, vectorWeight: 1 }).map((hit) => hit.chunkId), [
    'a',
    'c',
    'b',
  ]);
  assert.throws(() => fuseRrf([], [], { rrfK: 0 }), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => fuseRrf([], [], { lexicalWeight: -1 }), { code: 'INVALID_ARGUMENT' });
});

test('effective retrieval precedence uses configured defaults and candidate floor', () => {
  const policy: RetrievalPolicy = {
    mode: 'hybrid',
    lexicalWeight: 30,
    vectorWeight: 70,
    rrfK: 5,
    candidateLimit: 12,
    defaultLimit: 5,
  };
  assert.deepEqual(resolveEffectiveRetrieval(policy, undefined), {
    mode: 'hybrid',
    weights: { lexical: 30, vector: 70 },
    rrfK: 5,
    candidateLimit: 12,
    limit: 5,
    limitSource: 'setting',
  });
  assert.deepEqual(resolveEffectiveRetrieval(policy, 8), {
    mode: 'hybrid',
    weights: { lexical: 30, vector: 70 },
    rrfK: 5,
    candidateLimit: 12,
    limit: 8,
    limitSource: 'caller',
  });
  assert.equal(resolveEffectiveRetrieval(policy, 20).candidateLimit, 20);
  assert.deepEqual(resolveEffectiveRetrieval({ ...policy, mode: 'lexical' }, undefined).weights, {
    lexical: 100,
    vector: 0,
  });
  assert.deepEqual(resolveEffectiveRetrieval({ ...policy, mode: 'vector' }, undefined).weights, {
    lexical: 0,
    vector: 100,
  });
});

test('equal-weight hybrid, pure lexical and pure vector call only their required paths', async () => {
  const seeded = await seedFixtureAtlas('retrieval-modes');
  const { runtime, provider } = seeded;
  const stats = provider.stats as { providerRequests: number; textsSent: number; cacheHits: number };
  let ftsCalls = 0;
  let vectorCalls = 0;
  const originalFts = runtime.store.ftsQuery.bind(runtime.store);
  const originalVector = runtime.store.vectorQuery.bind(runtime.store);
  runtime.store.ftsQuery = (...args) => {
    ftsCalls += 1;
    return originalFts(...args);
  };
  runtime.store.vectorQuery = (...args) => {
    vectorCalls += 1;
    return originalVector(...args);
  };
  try {
    const beforeHybrid = { ...stats };
    const hybrid = await runtime.reader.search({ query: 'backup retention 备份' });
    assert.equal(ftsCalls, 1);
    assert.equal(vectorCalls, 1);
    assert.equal(stats.providerRequests - beforeHybrid.providerRequests, 1);
    assert.equal(hybrid.meta.mode, 'hybrid');
    assert.equal(hybrid.meta.limit, 5);
    assert.equal(hybrid.meta.limitSource, 'setting');
    assert.equal(hybrid.meta.fusion.rrfK, 60);
    assert.equal(hybrid.meta.fusion.candidateLimit, 40);
    assert.deepEqual(hybrid.meta.fusion.weights, { lexical: 50, vector: 50 });
    assert.deepEqual(hybrid.meta.policy, DEFAULT_RETRIEVAL_POLICY);
    assert.equal(hybrid.meta.embedding.required, true);
    assert.equal(hybrid.meta.embedding.providerRequests, 1);
    assert.ok(hybrid.results.length > 0);
    assert.equal(new Set(hybrid.results.map((hit) => hit.chunkId)).size, hybrid.results.length);
    for (const hit of hybrid.results) {
      const expected =
        (hit.ranks.lexical ? 0.5 / (60 + hit.ranks.lexical) : 0) +
        (hit.ranks.vector ? 0.5 / (60 + hit.ranks.vector) : 0);
      assert.ok(close(hit.score - expected));
      const document = runtime.store.getDocument(hit.documentId)!;
      assert.equal(document.content.slice(hit.startOffset, hit.endOffset), hit.text);
      assert.equal(document.contentVersion, hit.documentVersion);
    }

    runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'lexical' });
    ftsCalls = 0;
    vectorCalls = 0;
    const beforeLexical = { ...stats };
    const lexical = await runtime.reader.search({ query: '备份保留 14 天' });
    assert.equal(ftsCalls, 1);
    assert.equal(vectorCalls, 0);
    assert.equal(stats.providerRequests - beforeLexical.providerRequests, 0);
    assert.equal(stats.textsSent - beforeLexical.textsSent, 0);
    assert.equal(lexical.meta.mode, 'lexical');
    assert.deepEqual(lexical.meta.fusion.weights, { lexical: 100, vector: 0 });
    assert.equal(lexical.meta.embedding.required, false);
    assert.equal(lexical.meta.embedding.providerRequests, 0);
    assert.equal(lexical.meta.embedding.textsSent, 0);
    assert.ok(lexical.results.length > 0);
    assert.ok(lexical.results.every((hit) => hit.ranks.vector === null && hit.ranks.lexical !== null));
    for (const hit of lexical.results) {
      assert.ok(close(hit.score - 1 / (60 + hit.ranks.lexical!)));
      const document = runtime.store.getDocument(hit.documentId)!;
      assert.equal(document.content.slice(hit.startOffset, hit.endOffset), hit.text);
      assert.equal(runtime.reader.read({ documentId: hit.documentId, chunkId: hit.chunkId }).chunk?.id, hit.chunkId);
    }
    const lexicalEmpty = await runtime.reader.search({ query: 'no-such-lexical-token' });
    assert.deepEqual(lexicalEmpty.results, []);
    assert.equal(lexicalEmpty.meta.mode, 'lexical');

    runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'vector' });
    ftsCalls = 0;
    vectorCalls = 0;
    const beforeVector = { ...stats };
    const vector = await runtime.reader.search({ query: 'rate limit 429' });
    assert.equal(ftsCalls, 0);
    assert.equal(vectorCalls, 1);
    assert.equal(stats.providerRequests - beforeVector.providerRequests, 1);
    assert.equal(vector.meta.mode, 'vector');
    assert.deepEqual(vector.meta.fusion.weights, { lexical: 0, vector: 100 });
    assert.equal(vector.meta.embedding.required, true);
    assert.ok(vector.results.length > 0);
    assert.ok(vector.results.every((hit) => hit.ranks.lexical === null && hit.ranks.vector !== null));
    for (const hit of vector.results) {
      assert.ok(close(hit.score - 1 / (60 + hit.ranks.vector!)));
      const document = runtime.store.getDocument(hit.documentId)!;
      assert.equal(document.content.slice(hit.startOffset, hit.endOffset), hit.text);
      assert.equal(document.contentVersion, hit.documentVersion);
    }

    runtime.manager.updateRetrievalPolicy(DEFAULT_RETRIEVAL_POLICY);
    ftsCalls = 0;
    vectorCalls = 0;
    const unicodeOnly = await runtime.reader.search({ query: '!!!' });
    assert.equal(ftsCalls, 0);
    assert.equal(vectorCalls, 1);
    assert.equal(unicodeOnly.meta.mode, 'hybrid');
    assert.ok(unicodeOnly.results.every((hit) => hit.ranks.lexical === null));

    const emptyCollection = runtime.manager.createCollection({ id: 'empty-col', name: 'Empty' });
    assert.equal(emptyCollection.id, 'empty-col');
    const empty = await runtime.reader.search({
      query: 'backup',
      scope: { type: 'collections', ids: ['empty-col'] },
    });
    assert.deepEqual(empty.results, []);
    assert.equal(empty.meta.mode, 'hybrid');
  } finally {
    runtime.store.ftsQuery = originalFts;
    runtime.store.vectorQuery = originalVector;
    runtime.close();
  }
});

test('missing dependencies fail explicitly and lexical search works without a provider', async () => {
  const seeded = await seedFixtureAtlas('retrieval-dependencies');
  const dbPath = seeded.dbPath;
  seeded.runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'lexical' });
  seeded.runtime.close();

  const lexical = openAtlas({ dbPath, provider: null });
  try {
    const result = await lexical.reader.search({ query: '备份保留 14 天' });
    assert.equal(result.meta.mode, 'lexical');
    assert.equal(result.meta.embedding.providerId, null);
    assert.equal(result.meta.embedding.required, false);
    assert.ok(result.results.some((hit) => hit.documentId === 'zh-backup'));

    lexical.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'vector' });
    await assert.rejects(lexical.reader.search({ query: '备份' }), { code: 'EMBEDDING_NOT_CONFIGURED' });
    lexical.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'hybrid' });
    await assert.rejects(lexical.reader.search({ query: '备份' }), { code: 'EMBEDDING_NOT_CONFIGURED' });
  } finally {
    lexical.close();
  }

  const mismatched = openAtlas({
    dbPath,
    provider: new DeterministicTestProvider(128, 'other', 'other-model'),
  });
  try {
    mismatched.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'vector' });
    await assert.rejects(mismatched.reader.search({ query: '备份' }), {
      code: 'INDEX_FINGERPRINT_MISMATCH',
    });
    mismatched.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'hybrid' });
    await assert.rejects(mismatched.reader.search({ query: '备份' }), {
      code: 'INDEX_FINGERPRINT_MISMATCH',
    });
    mismatched.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'lexical' });
    const lexicalWithMismatch = await mismatched.reader.search({ query: '备份保留 14 天' });
    assert.ok(lexicalWithMismatch.results.length > 0);
  } finally {
    mismatched.close();
  }

  const provider = new DeterministicTestProvider();
  const unindexedDb = freshDatabasePath('retrieval-unindexed');
  const unindexed = openAtlas({ dbPath: unindexedDb, provider });
  try {
    unindexed.manager.createCollection({ id: 'c', name: 'C' });
    for (const mode of ['lexical', 'vector', 'hybrid'] as const) {
      unindexed.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode });
      await assert.rejects(unindexed.reader.search({ query: 'anything' }), { code: 'INDEX_NOT_READY' });
    }
    assert.equal((provider.stats as { providerRequests: number }).providerRequests, 0);
  } finally {
    unindexed.close();
  }
});

test('changing retrieval parameters takes effect immediately and never rebuilds the index', async () => {
  const seeded = await seedFixtureAtlas('retrieval-no-rebuild');
  const { runtime } = seeded;
  try {
    const generationBefore = runtime.store.getActiveGeneration()!;
    const corpusBefore = runtime.store.corpusVersion();
    const jobsBefore = runtime.store.listJobs();
    const targetBefore = runtime.store.getIndexTarget();
    const policy: RetrievalPolicy = {
      mode: 'hybrid',
      lexicalWeight: 30,
      vectorWeight: 70,
      rrfK: 5,
      candidateLimit: 50,
      defaultLimit: 10,
    };
    runtime.manager.updateRetrievalPolicy(policy);
    const response = await runtime.reader.search({ query: '备份 保留 webhook' });
    assert.equal(response.meta.mode, 'hybrid');
    assert.deepEqual(response.meta.policy, policy);
    assert.deepEqual(response.meta.fusion.weights, { lexical: 30, vector: 70 });
    assert.equal(response.meta.fusion.rrfK, 5);
    assert.equal(response.meta.fusion.candidateLimit, 50);
    assert.equal(response.meta.limit, 10);
    assert.equal(response.meta.limitSource, 'setting');
    assert.equal(runtime.store.getActiveGeneration()!.id, generationBefore.id);
    assert.equal(runtime.store.corpusVersion(), corpusBefore);
    assert.deepEqual(runtime.store.getIndexTarget(), targetBefore);
    assert.deepEqual(
      runtime.store.listJobs().map((job) => job.id),
      jobsBefore.map((job) => job.id),
    );
    assert.equal(runtime.manager.listJobs('queued').length, 0);

    runtime.manager.resetRetrievalPolicy();
    const restored = await runtime.reader.search({ query: '备份 保留' });
    assert.deepEqual(restored.meta.policy, DEFAULT_RETRIEVAL_POLICY);
    assert.equal(runtime.store.getActiveGeneration()!.id, generationBefore.id);
  } finally {
    runtime.close();
  }
});

test('caller limit overrides setting and multi-collection search uses one deterministic global ranking', async () => {
  const seeded = await seedFixtureAtlas('retrieval-precedence');
  const { runtime } = seeded;
  try {
    runtime.manager.updateRetrievalPolicy({
      ...DEFAULT_RETRIEVAL_POLICY,
      mode: 'hybrid',
      lexicalWeight: 40,
      vectorWeight: 60,
      rrfK: 7,
      candidateLimit: 12,
      defaultLimit: 5,
    });
    const fromSetting = await runtime.reader.search({ query: 'Webhook 429 备份' });
    assert.equal(fromSetting.meta.limit, 5);
    assert.equal(fromSetting.meta.limitSource, 'setting');
    assert.equal(fromSetting.meta.fusion.candidateLimit, 12);

    const caller = await runtime.reader.search({ query: 'Webhook 429 备份', limit: 20 });
    assert.equal(caller.meta.limit, 20);
    assert.equal(caller.meta.limitSource, 'caller');
    assert.equal(caller.meta.fusion.candidateLimit, 20);

    const scope = { type: 'collections' as const, ids: ['zh-ops', 'en-api'] };
    const first = await runtime.reader.search({ query: 'Webhook 429 备份', scope, limit: 10 });
    const second = await runtime.reader.search({ query: 'Webhook 429 备份', scope, limit: 10 });
    assert.deepEqual(
      first.results.map((hit) => hit.chunkId),
      second.results.map((hit) => hit.chunkId),
    );
    assert.deepEqual(first.meta.resolvedScope, { type: 'collections', collectionIds: ['zh-ops', 'en-api'] });
    assert.deepEqual(first.meta.policy, runtime.manager.retrievalPolicy());
    assert.deepEqual(first.meta.fusion.weights, { lexical: 40, vector: 60 });
    assert.equal(first.meta.fusion.rrfK, 7);
    assert.ok(first.results.some((hit) => hit.collectionId === 'zh-ops'));
    assert.ok(first.results.some((hit) => hit.collectionId === 'en-api'));
    for (const [index, hit] of first.results.entries()) {
      const expected =
        (hit.ranks.lexical ? 0.4 / (7 + hit.ranks.lexical) : 0) +
        (hit.ranks.vector ? 0.6 / (7 + hit.ranks.vector) : 0);
      assert.ok(close(hit.score - expected));
      if (index > 0) {
        const previous = first.results[index - 1];
        assert.ok(
          previous.score > hit.score ||
            (close(previous.score - hit.score) && previous.chunkId.localeCompare(hit.chunkId) < 0),
        );
      }
    }
  } finally {
    runtime.close();
  }
});

test('pure lexical search works on a reopened database without any provider object', async () => {
  const seeded = await seedFixtureAtlas('retrieval-lexical-no-provider');
  seeded.runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'lexical' });
  seeded.runtime.close();
  const runtime = openAtlas({ dbPath: seeded.dbPath, provider: null });
  try {
    const result = await runtime.reader.search({ query: 'webhook retry' });
    assert.equal(result.meta.mode, 'lexical');
    assert.ok(result.results.length > 0);
    assert.equal(result.meta.embedding.required, false);
    assert.equal(result.meta.timings.embeddingMs, 0);
  } finally {
    runtime.close();
  }
});

test('legacy direct helper rejects invalid options as AtlasError', () => {
  assert.throws(() => fuseRrf([], [], { vectorWeight: Number.NaN }), (error: unknown) => {
    assert.ok(error instanceof AtlasError);
    assert.equal(error.code, 'INVALID_ARGUMENT');
    return true;
  });
});

test('factory candidate window scales with limit without overriding custom budgets', () => {
  for (const [limit, expected] of [[8, 40], [10, 50], [20, 100]]) {
    assert.equal(resolveEffectiveRetrieval({ ...DEFAULT_RETRIEVAL_POLICY }, limit).candidateLimit, expected);
  }
  assert.equal(resolveEffectiveRetrieval({ ...DEFAULT_RETRIEVAL_POLICY, candidateLimit: 50 }, 20).candidateLimit, 50);
});
