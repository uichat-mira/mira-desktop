import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { openAtlas } from '../src/runtime.ts';
import { ATLAS_SCHEMA_VERSION } from '../src/db.ts';
import { BarrierProvider, DeterministicTestProvider } from './support/providers.ts';
import { freshDatabasePath, runAllJobs, seedFixtureAtlas } from './helpers.ts';

test('an obsolete generation is fenced even after A -> B -> A; old writers cannot change target', async () => {
  const dbPath = freshDatabasePath('r2-target-fence');
  const slow = new BarrierProvider(new DeterministicTestProvider(256, 'test', 'A'));
  const a = openAtlas({dbPath, provider: slow});
  let b: ReturnType<typeof openAtlas> | undefined;
  let again: ReturnType<typeof openAtlas> | undefined;
  let pending: Promise<unknown> | undefined;
  try {
    a.manager.createCollection({id:'c',name:'Corpus'});
    const imported = a.manager.importDocument({id:'d',collectionId:'c',title:'Source',mediaType:'text/plain',content:'First synthetic document'});
    slow.block();
    pending = a.manager.runNextJob();
    // Attach immediately, since switch explicitly supersedes the old request.
    const rejected = assert.rejects(pending,{code:'INDEX_TARGET_SUPERSEDED'});
    await slow.entered;
    b = openAtlas({dbPath,provider:new DeterministicTestProvider(384,'test','B')});
    b.manager.requestIndex();
    await assert.rejects(b.manager.runNextJob(),{code:'CONFLICT'});
    assert.equal(a.store.getJob(imported.job!.id)?.failureCode,'INDEX_TARGET_SUPERSEDED');
    a.manager.editDocument('d',{content:'Edited by a process still configured with A'});
    assert.equal(a.store.getIndexTarget()?.descriptor.model,'B');
    assert.equal(a.manager.listJobs('queued')[0].model,'B');
    slow.release();
    await rejected;
    await runAllJobs(b);
    assert.equal(b.store.getActiveGeneration()?.model,'B');
    const bGeneration=b.store.getActiveGeneration()!.id;
    await assert.rejects(a.manager.runNextJob(),{code:'INDEX_FINGERPRINT_MISMATCH'});
    assert.equal(b.store.getActiveGeneration()?.id,bGeneration);
    again = openAtlas({dbPath,provider:new DeterministicTestProvider(256,'test','A')});
    again.manager.requestIndex();
    await runAllJobs(again);
    const published = again.store.getActiveGeneration()!;
    assert.equal(published.model,'A');
    assert.throws(()=>again!.manager.retryJob(imported.job!.id),{code:'INDEX_FINGERPRINT_MISMATCH'});
    assert.equal(again.store.getActiveGeneration()?.id,published.id);
    assert.equal(again.store.integrityCheck(),'ok');
  } finally {
    slow.release(); if(pending) await pending.catch(()=>{});
    again?.close(); b?.close(); a.close();
  }
});

test('re-enable after an excluded generation queues work and restores retrieval', async () => {
  const {runtime:r}=await seedFixtureAtlas('r2-reenable');
  try {
    r.manager.disableCollection('en-api'); await runAllJobs(r);
    assert.equal(r.store.getActiveGeneration()?.documentVersions['en-rate'],undefined);
    r.manager.enableCollection('en-api');
    assert.equal(r.manager.listJobs('queued').length,1);
    await runAllJobs(r);
    const result=await r.reader.search({query:'rate limit 429',scope:{type:'collections',ids:['en-api']}});
    assert.ok(result.results.some(x=>x.documentId==='en-rate'));
    r.manager.updateCollection('en-api',{status:'disabled'}); await runAllJobs(r);
    r.manager.updateCollection('en-api',{status:'active'}); await runAllJobs(r);
    assert.ok((await r.reader.search({query:'rate limit 429',scope:{type:'collections',ids:['en-api']}})).results.length);
  } finally {r.close();}
});

test('list and read original and current chunks without embedding; search fails closed', async () => {
  const {runtime,dbPath}=await seedFixtureAtlas('r2-reader');
  const hit=(await runtime.reader.search({query:'rate limit 429'})).results.find(x=>x.documentId==='en-rate')!;
  assert.ok(hit);
  runtime.close();
  const r=openAtlas({dbPath,provider:null});
  try {
    assert.ok(r.reader.listCollections().length>=2);
    assert.match(r.reader.read({documentId:'en-rate'}).content??'',/429/);
    assert.ok(r.reader.read({documentId:'en-rate',chunkId:hit.chunkId}).chunk);
    await assert.rejects(r.reader.search({query:'rate limit'}),{code:'EMBEDDING_NOT_CONFIGURED'});
    r.manager.editDocument('en-rate',{content:'New source'});
    assert.equal(r.manager.listJobs('queued').length,1,'persisted target queues changes even without credentials');
    assert.throws(()=>r.reader.read({documentId:'en-rate',chunkId:hit.chunkId}),{code:'NOT_FOUND'});
    r.manager.disableCollection('en-api');
    assert.throws(()=>r.reader.read({documentId:'en-rate'}),{code:'NOT_FOUND'});
  } finally{r.close();}
});

test('two cold initializers converge on one database identity',async()=>{
  const dbPath=freshDatabasePath('r2-cold-init');
  const exec=promisify(execFile);
  const cli=path.resolve(import.meta.dirname,'../src/cli.ts');
  const results=await Promise.all(Array.from({length:4},()=>exec(process.execPath,[cli,'init','--db',dbPath],{env:process.env})));
  assert.ok(results.every(r=>JSON.parse(r.stdout).ok!==false));
  const r=openAtlas({dbPath,provider:null});
  try{
    assert.equal(r.store.integrityCheck(),'ok');
    const row=r.database.db.prepare("SELECT count(*) AS n FROM schema_migrations").get() as {n:number};
    assert.equal(row.n,ATLAS_SCHEMA_VERSION);
  }finally{r.close()}
});

test('obsolete rows cannot consume lexical or vector top-k slots',async()=>{
  const dbPath=freshDatabasePath('r2-prefilter');
  const r=openAtlas({dbPath,provider:new DeterministicTestProvider(256)});
  try {
    r.manager.createCollection({id:'c',name:'C'});
    for(let i=0;i<45;i++)r.manager.importDocument({id:'old'+i,collectionId:'c',title:'old'+i,mediaType:'text/plain',content:'exact query token'});
    r.manager.importDocument({id:'live',collectionId:'c',title:'Live',mediaType:'text/plain',content:'exact query token with valid content'});
    await runAllJobs(r);
    for(let i=0;i<45;i++)r.manager.disableDocument('old'+i);
    const result=await r.reader.search({query:'exact query token',limit:1});
    assert.equal(result.results[0]?.documentId,'live');
    assert.equal(result.results[0]?.ranks.lexical,1);
    assert.equal(result.results[0]?.ranks.vector,1);
  } finally{r.close()}
});

test('stale document versions cannot consume lexical or vector top-k slots',async()=>{
  const dbPath=freshDatabasePath('r3-stale-prefilter');
  const r=openAtlas({dbPath,provider:new DeterministicTestProvider(256)});
  try {
    r.manager.createCollection({id:'c',name:'C'});
    for(let i=0;i<45;i++)r.manager.importDocument({id:'old'+i,collectionId:'c',title:'old'+i,mediaType:'text/plain',content:'exact stale token'});
    r.manager.importDocument({id:'live',collectionId:'c',title:'Live',mediaType:'text/plain',content:'exact stale token with current version'});
    await runAllJobs(r);
    // Change every old document without rebuilding the active generation. Its
    // v1 chunks are now stale but still physically present in FTS/vec tables.
    for(let i=0;i<45;i++)r.manager.editDocument('old'+i,{content:'exact stale token rewritten '+i});
    const result=await r.reader.search({query:'exact stale token',limit:1});
    assert.equal(result.meta.index.stale,true);
    assert.equal(result.results[0]?.documentId,'live');
    assert.equal(result.results[0]?.ranks.lexical,1);
    assert.equal(result.results[0]?.ranks.vector,1);
  } finally{r.close()}
});

test('the current target has at most one native driver; queued successor is preserved',async()=>{
  const dbPath=freshDatabasePath('r2-single-claim');
  const provider=new BarrierProvider(new DeterministicTestProvider(256));
  const a=openAtlas({dbPath,provider});
  const b=openAtlas({dbPath,provider:new DeterministicTestProvider(256)});
  let pending:Promise<unknown>|undefined;
  try{
    a.manager.createCollection({id:'c',name:'C'});
    a.manager.importDocument({id:'d',collectionId:'c',title:'D',mediaType:'text/plain',content:'Synthetic one'});
    provider.block();
    pending=a.manager.runNextJob();
    const rejected=assert.rejects(pending,{code:'SOURCE_CHANGED'});
    await provider.entered;
    b.manager.editDocument('d',{content:'Synthetic two'});
    await assert.rejects(b.manager.runNextJob(),{code:'CONFLICT'});
    assert.equal(b.manager.listJobs('queued').length,1);
    provider.release();
    await rejected;
    await runAllJobs(b);
    assert.equal(b.store.getActiveGeneration()?.documentVersions.d,2);
  }finally{provider.release();if(pending)await pending.catch(()=>{});b.close();a.close()}
});
