import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { AtlasError } from '../src/errors.ts';
import { openAtlas } from '../src/runtime.ts';
import { BarrierProvider, DeterministicTestProvider } from './support/providers.ts';
import { openTestAtlas, runAllJobs } from './helpers.ts';

const execFileAsync = promisify(execFile);
const cliPath = path.resolve(import.meta.dirname, '../src/cli.ts');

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
    const pending = runtime.manager.runNextJob();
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


test('native cancellation aborts embedding and keeps the last valid generation', async()=>{
  const provider=new BarrierProvider(new DeterministicTestProvider(256));
  const {runtime:r}=openTestAtlas('native-cancel',{provider});
  let pending:Promise<unknown>|undefined;
  try {
    r.manager.createCollection({id:'c',name:'C'});
    r.manager.importDocument({id:'d',collectionId:'c',title:'D',mediaType:'text/plain',content:'First synthetic source'});
    await runAllJobs(r);
    const generation=r.store.getActiveGeneration()!.id;
    provider.block();
    r.manager.editDocument('d',{content:'Second synthetic source'});
    const controller=new AbortController();
    pending=r.manager.runNextJob({signal:controller.signal});
    const rejected=assert.rejects(pending,{code:'CANCELLED'});
    await provider.entered;
    const running=(await r.manager.inspectJobs('dispatched'))[0];
    assert.equal(running.nativeTask?.status,'running');
    // A separate process cannot start a second Harness on the same storage.
    const contender=path.resolve(import.meta.dirname,'support/native-crash.ts');
    await assert.rejects(execFileAsync(process.execPath,[contender,r.store.dbPath,'contend'],{
      env:cleanEnvironment(),cwd:path.dirname(cliPath),timeout:15000,
    }),(error:unknown)=>(error as {code:number}).code===75);
    controller.abort();
    provider.release();
    await rejected;
    assert.equal(r.store.getActiveGeneration()?.id,generation);
    const failed=r.manager.listJobs('failed')[0];
    assert.equal(failed.failureCode,'CANCELLED');
    assert.ok(failed.nativeTaskId);
    const nativeFailed=(await r.manager.inspectJobs('failed'))[0].nativeTask;
    assert.equal(nativeFailed?.status,'terminal');
    assert.equal(nativeFailed?.outcome,'aborted');
    const retried=r.manager.retryJob(failed.id);
    assert.equal(retried.attempt,2);
    await runAllJobs(r);
    assert.equal(r.store.getActiveGeneration()?.documentVersions.d,2);
    const latest=(await r.manager.inspectJobs('succeeded')).find(j=>j.id===failed.id)!;
    assert.notEqual(latest.nativeTaskId,failed.nativeTaskId);
    assert.equal(latest.nativeTask?.outcome,'completed');
  }finally{provider.release();if(pending)await pending.catch(()=>{});r.close()}
});

test('real subprocess exits at each native delivery/publication crash boundary and resumes exactly once',async()=>{
  const child=path.resolve(import.meta.dirname,'support/native-crash.ts');
  for(const mode of ['dispatch','admission','embedding','batch','prepared','publication']){
    const {runtime:r,dbPath}=openTestAtlas('native-crash-'+mode);
    r.manager.createCollection({id:'c',name:'C'});
    const request=r.manager.importDocument({id:'d',collectionId:'c',title:'D',mediaType:'text/plain',content:Array.from({length:130},(_,i)=>'Synthetic durable restart '+i).join('\n\n')});
    const id=request.job!.id;
    r.close();
    await assert.rejects(execFileAsync(process.execPath,[child,dbPath,mode],{
      env:cleanEnvironment(),cwd:path.dirname(cliPath),timeout:15000,
    }),(error:unknown)=>(error as {code:number}).code===73);
    const reopened=openAtlas({dbPath,provider:new DeterministicTestProvider(256)});
    try {
      const before=reopened.store.getJob(id)!;
      const generationBefore=reopened.store.getActiveGeneration()?.id;
      const run=await reopened.manager.runNextJob();
      assert.ok(run,mode);
      assert.equal(run.job.id,id,mode);
      assert.ok(run.job.nativeTaskId,mode);
      assert.equal(run.nativeTask.outcome,'completed',mode);
      assert.equal(run.job.status,'succeeded',mode);
      assert.equal(run.embedding.chunks,130);
      assert.equal(reopened.store.countChunks(run.generation.id),130);
      if(mode==='batch'){
        assert.equal(reopened.provider!.stats.textsSent,66);
        assert.equal(reopened.provider!.stats.cacheHits,0,'checkpointed chunks skipped before cache lookup');
      }
      if(mode==='prepared')assert.equal(reopened.provider!.stats.providerRequests,0);
      if(mode==='publication'){
        assert.equal(run.generation.id,generationBefore,mode);
        assert.equal(reopened.provider!.stats.providerRequests,0,mode);
      }
      if(before.nativeTaskId!==null)assert.equal(run.job.nativeTaskId,before.nativeTaskId,mode);
      assert.equal(await reopened.manager.runNextJob(),null,mode);
      assert.equal(reopened.manager.listJobs().length,1,mode);
      const {openNodeSqliteStorage}=await import('@earendil-works/pi-durable/storage/sqlite/node');
      const {BACKGROUND_CONTEXT}=await import('@earendil-works/chord/context');
      const storage=await openNodeSqliteStorage(dbPath,{prefix:'atlas_pi_'});
      try {
        const tasks=await storage.scanTasks({kind:'atlas.index'},10,undefined,BACKGROUND_CONTEXT);
        assert.equal(tasks.items.length,1,mode);
        assert.equal(tasks.items[0].state.status,'terminal',mode);
        assert.equal(tasks.items[0].state.outcome?.status,'completed',mode);
        assert.equal(tasks.items[0].id,run.job.nativeTaskId,mode);
      }finally{await storage.close(BACKGROUND_CONTEXT)}
      assert.equal(reopened.store.integrityCheck(),'ok',mode);
      assert.ok((await reopened.reader.search({query:'durable restart'})).results.some(x=>x.documentId==='d'),mode);
    }finally{reopened.close()}
  }
});


test('model switch after a native process crash settles the obsolete task without embedding it',async()=>{
  for(const crash of ['admission','embedding']){
  const {runtime:r,dbPath}=openTestAtlas('native-crash-switch-'+crash);
  r.manager.createCollection({id:'c',name:'C'});
  const a=r.manager.importDocument({id:'d',collectionId:'c',title:'D',mediaType:'text/plain',content:'Target switch across restart'}).job!;
  r.close();
  const child=path.resolve(import.meta.dirname,'support/native-crash.ts');
  await assert.rejects(execFileAsync(process.execPath,[child,dbPath,crash],{
    env:cleanEnvironment(),cwd:path.dirname(cliPath),timeout:15000,
  }),(error:unknown)=>(error as {code:number}).code===73);
  const b=openAtlas({dbPath,provider:new DeterministicTestProvider(128,'test','B')});
  try{
    const requested=b.manager.requestIndex().job;
    assert.equal(b.store.getJob(a.id)?.failureCode,'INDEX_TARGET_SUPERSEDED');
    const run=await b.manager.runNextJob();
    assert.equal(run?.job.id,requested.id);
    assert.equal(run?.nativeTask.outcome,'completed');
    assert.equal(b.provider!.stats.providerRequests,1);
    assert.equal(b.store.getActiveGeneration()?.model,'B');
    const old=(await b.manager.inspectJobs('failed')).find(j=>j.id===a.id);
    assert.equal(old?.nativeTask?.status,'terminal');
    assert.equal(old?.nativeTask?.outcome,'failed');
    assert.equal(await b.manager.runNextJob(),null);
    assert.equal(b.store.integrityCheck(),'ok');
  }finally{b.close()}
  }
});

test('a concurrent cancellation before COMMIT rolls back the publication and its receipt', async () => {
  const { runtime: r } = openTestAtlas('cancel-publish');
  try {
    r.manager.createCollection({id:'c',name:'Synthetic'});
    r.manager.importDocument({id:'d',collectionId:'c',title:'D',content:'old',mediaType:'text/plain'});
    await runAllJobs(r);
    const previous = r.store.getActiveGeneration()!.id;
    const request = r.manager.editDocument('d', {content:'new'}).job!;
    let reached = false;
    await assert.rejects(r.manager.runNextJob({
      publicationCancelled: () => {
        reached ||= r.database.getMeta('active_generation') !== previous;
        return reached;
      },
    }), {code:'CANCELLED'});
    assert.ok(reached);
    assert.equal(r.store.getActiveGeneration()?.id, previous);
    assert.equal(r.store.getJob(request.id)?.failureCode, 'CANCELLED');
    assert.equal(r.store.getJob(request.id)?.generationId, null);
    assert.equal(r.store.integrityCheck(), 'ok');
  } finally { r.close(); }
});
