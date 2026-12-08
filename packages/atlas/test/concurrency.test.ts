import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { AtlasError } from '../src/errors.ts';
import { openAtlas } from '../src/runtime.ts';
import { BarrierProvider, DeterministicTestProvider } from './support/providers.ts';
import { freshDir, openTestAtlas, runAllJobs } from './helpers.ts';

const execFileAsync = promisify(execFile);
const cliPath = path.resolve(import.meta.dirname, '../src/cli.ts');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('ATLAS_')),
  ) as NodeJS.ProcessEnv;
}

test('two separate management processes write to one database without losing data', async () => {
  const { runtime, dbPath } = openTestAtlas('concurrency-cross-process');
  try {
    runtime.manager.createCollection({ id: 'cross', name: 'Cross process' });
    const dir = path.dirname(dbPath);
    const fileA = path.join(dir, 'cross-a.md');
    const fileB = path.join(dir, 'cross-b.txt');
    fs.writeFileSync(fileA, '# 跨进程写入甲\r\n\r\n蓝鲸计划保留九十天。\r\n', 'utf8');
    fs.writeFileSync(fileB, '跨进程写入乙：赤狐计划保留六十天。\r\n', 'utf8');

    const runImport = (file: string, id: string, title: string) =>
      execFileAsync(
        process.execPath,
        [cliPath, 'documents', 'import', '--db', dbPath, '--collection', 'cross', '--file', file, '--id', id, '--title', title],
        { env: cleanEnvironment(), cwd: path.dirname(cliPath) },
      );
    const [resultA, resultB] = await Promise.all([
      runImport(fileA, 'cross-a', 'Cross A'),
      runImport(fileB, 'cross-b', 'Cross B'),
    ]);
    const parsedA = JSON.parse(resultA.stdout) as { document: { id: string; contentVersion: number }; job: unknown };
    const parsedB = JSON.parse(resultB.stdout) as { document: { id: string; contentVersion: number }; job: unknown };
    assert.equal(parsedA.document.id, 'cross-a');
    assert.equal(parsedB.document.id, 'cross-b');
    assert.equal(parsedA.document.contentVersion, 1);
    assert.equal(parsedB.document.contentVersion, 1);
    assert.equal(parsedA.job, null, 'no provider configured in the child process means no queued job');
    assert.equal(parsedB.job, null);

    assert.ok(runtime.store.getDocument('cross-a'));
    assert.ok(runtime.store.getDocument('cross-b'));
    assert.equal(runtime.store.stats().documents.active, 2);
    assert.equal(runtime.store.getActiveGeneration(), null);

    runtime.manager.requestIndex();
    await runAllJobs(runtime);
    const first = await runtime.reader!.search({ query: '蓝鲸计划保留九十天', limit: 10 });
    const second = await runtime.reader!.search({ query: '赤狐计划保留六十天', limit: 10 });
    assert.ok(first.results.some((result) => result.documentId === 'cross-a'));
    assert.ok(second.results.some((result) => result.documentId === 'cross-b'));
    assert.equal(runtime.store.integrityCheck(), 'ok');
  } finally {
    runtime.close();
  }
});

test('a concurrent newer document version rejects the stale index commit and is indexed next', async () => {
  const inner = new DeterministicTestProvider(256);
  const barrier = new BarrierProvider(inner);
  const { runtime, dbPath } = openTestAtlas('concurrency-version-race', { provider: barrier });
  const other = openAtlas({ dbPath, provider: new DeterministicTestProvider(256) });
  try {
    runtime.manager.createCollection({ id: 'race', name: 'Race' });
    runtime.manager.importDocument({
      id: 'race-doc',
      collectionId: 'race',
      title: 'Race',
      mediaType: 'text/plain',
      content: '初始版本：白鹭计划。',
    });
    await runAllJobs(runtime);
    assert.equal(runtime.store.getDocument('race-doc')?.contentVersion, 1);

    barrier.block();
    runtime.manager.editDocument('race-doc', { content: '第一版修改：白鹭计划保留十天。' });
    const pending = runtime.manager.runNextJob({ owner: 'race-a' });
    await barrier.entered;

    // A newer management write lands while the first job is embedding.
    const newer = other.manager.editDocument('race-doc', { content: '第二版修改：白鹭计划保留二十天。' });
    assert.equal(newer.document.contentVersion, 3);
    barrier.release();
    await assert.rejects(pending, (error: unknown) => {
      assert.equal((error as AtlasError).code, 'SOURCE_CHANGED');
      return true;
    });

    assert.equal(runtime.store.getActiveGeneration()?.documentVersions['race-doc'], 1);
    assert.equal(runtime.store.getDocument('race-doc')?.contentVersion, 3);
    const stale = await runtime.reader!.search({ query: '白鹭计划保留十天', limit: 10 });
    assert.equal(stale.results.filter((result) => result.documentId === 'race-doc').length, 0);
    assert.equal(stale.meta.index.stale, true);

    const failed = runtime.manager.listJobs('failed');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].failureCode, 'SOURCE_CHANGED');
    assert.equal(runtime.manager.listJobs('queued').length, 1, 'the newer write remains queued');

    await runAllJobs(other);
    const current = await other.reader!.search({ query: '白鹭计划保留二十天', limit: 10 });
    const hit = current.results.find((result) => result.documentId === 'race-doc');
    assert.ok(hit);
    assert.equal(hit.documentVersion, 3);
    assert.equal(other.store.getActiveGeneration()?.documentVersions['race-doc'], 3);
    assert.equal(other.store.integrityCheck(), 'ok');
  } finally {
    other.close();
    runtime.close();
  }
});

test('an expired job claim cannot be committed after another process recovers it', async () => {
  const inner = new DeterministicTestProvider(256);
  const barrier = new BarrierProvider(inner);
  const { runtime, dbPath } = openTestAtlas('concurrency-stale-claim', { provider: barrier });
  const recoverer = openAtlas({ dbPath, provider: new DeterministicTestProvider(256) });
  try {
    runtime.manager.createCollection({ id: 'claim', name: 'Claim' });
    runtime.manager.importDocument({
      id: 'claim-doc',
      collectionId: 'claim',
      title: 'Claim',
      mediaType: 'text/plain',
      content: '初始内容：灰熊计划。',
    });
    await runAllJobs(runtime);
    const generationBefore = runtime.store.getActiveGeneration()!.id;

    barrier.block();
    runtime.manager.editDocument('claim-doc', { content: '新内容：灰熊计划保留五天。' });
    const pending = runtime.manager.runNextJob({ owner: 'slow-worker', leaseMs: 40 });
    await barrier.entered;
    await sleep(120);
    assert.equal(recoverer.manager.recoverInterruptedJobs(), 1);

    barrier.release();
    await assert.rejects(pending, (error: unknown) => {
      assert.equal((error as AtlasError).code, 'JOB_CLAIM_LOST');
      return true;
    });
    assert.equal(runtime.store.getActiveGeneration()!.id, generationBefore);
    const failed = recoverer.manager.listJobs('failed');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].failureCode, 'INTERRUPTED');
    assert.equal(recoverer.manager.listJobs('succeeded').length, 1);

    const retried = recoverer.manager.retryJob(failed[0].id);
    assert.equal(retried.status, 'queued');
    await runAllJobs(recoverer);
    const response = await recoverer.reader!.search({ query: '灰熊计划保留五天', limit: 10 });
    assert.ok(response.results.some((result) => result.documentId === 'claim-doc' && result.documentVersion === 2));
  } finally {
    recoverer.close();
    runtime.close();
  }
});

test('an interrupted running job becomes explicitly retryable after reopen', async () => {
  const { runtime, dbPath, provider } = openTestAtlas('concurrency-restart-recovery');
  const descriptor = provider.descriptor;
  let jobId = '';
  try {
    runtime.manager.createCollection({ id: 'restart', name: 'Restart' });
    runtime.manager.importDocument({
      id: 'restart-doc',
      collectionId: 'restart',
      title: 'Restart',
      mediaType: 'text/plain',
      content: '重启恢复：雪豹计划保留七天。',
    });
    const queued = runtime.manager.listJobs('queued');
    assert.equal(queued.length, 1);
    jobId = queued[0].id;
  } finally {
    runtime.close();
  }

  // A separate process claims the job and exits without committing; this is
  // the same durable state a crash leaves behind.
  const claimed = await execFileAsync(
    process.execPath,
    [
      path.resolve(import.meta.dirname, 'support/claim-job.ts'),
      '--db',
      dbPath,
      '--owner',
      'crashed-process',
      '--fingerprint',
      descriptor.fingerprint,
      '--lease-ms',
      '1',
    ],
    { env: cleanEnvironment(), cwd: path.dirname(cliPath) },
  );
  const claim = JSON.parse(claimed.stdout) as { jobId: string | null; status: string | null };
  assert.equal(claim.jobId, jobId);
  assert.equal(claim.status, 'running');
  await sleep(20);

  const reopened = openAtlas({ dbPath, provider: new DeterministicTestProvider(256) });
  try {
    const failed = reopened.manager.listJobs('failed');
    assert.equal(failed.length, 1);
    assert.equal(failed[0].id, jobId);
    assert.equal(failed[0].failureCode, 'INTERRUPTED');
    const retried = reopened.manager.retryJob(jobId);
    assert.equal(retried.status, 'queued');
    await runAllJobs(reopened);
    const response = await reopened.reader!.search({ query: '雪豹计划保留七天', limit: 5 });
    assert.ok(response.results.some((result) => result.documentId === 'restart-doc'));
  } finally {
    reopened.close();
  }
});
