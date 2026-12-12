import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from 'pi-ai-durable';
import { Harness, createRegistry, defineDocFamily, defineExtension, defineTask, type TaskId } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { compile, int, obj, str } from '@earendil-works/pi-schema';
import { CHUNK_STRATEGY } from './config.ts';
import { chunkText } from './chunker.ts';
import { AtlasError, failureDetail, type AtlasErrorCode } from './errors.ts';
import type { EmbeddingProvider } from './embeddings.ts';
import type { AtlasStore, IndexJob, PreparedChunk } from './store.ts';
import type { JobRunResult, PublicationResult, NativeTaskView } from './manager.ts';

const ctx = BACKGROUND_CONTEXT;
const inputSchema = compile(obj({requestId:str({minLength:1}),attempt:int({minimum:1})}));
type RequestInput = {requestId:string;attempt:number};
type NativeResult = {generationId:string};
const ADMISSION = defineDocFamily<{taskId:number|null},null>({
  kind:'atlas.index.admission',version:1,scope:'session',family:true,
  initial:()=>({taskId:null}),checkpointWhen:()=>true,
});

function requestInput(input:unknown):RequestInput {
  if (!inputSchema.check(input)) throw new AtlasError('DATA_INTEGRITY','invalid native index request input');
  return input;
}

/** The native storage contract has one writer/scheduler. The kernel releases
 * this separate SQLite mutex on process death; there is no expiry, heartbeat,
 * job claim or task state in the mutex. Never unlink an open lock file. */
function openDriverLock(dbPath:string):DatabaseSync {
  const lock = new DatabaseSync(fs.realpathSync(dbPath)+'.driver-lock.sqlite');
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    return lock;
  } catch(error) {
    lock.close();
    if ((error as {errcode?:number}).errcode===5) {
      throw new AtlasError('CONFLICT','another process is driving the Atlas index');
    }
    throw error;
  }
}

function fromReceipt(store:AtlasStore,job:IndexJob):PublicationResult {
  const generation=job.generationId ? store.getGeneration(job.generationId):null;
  if (!generation || !job.embeddingReceipt) throw new AtlasError('DATA_INTEGRITY','published index receipt is incomplete');
  return {job,generation,embedding:job.embeddingReceipt};
}

async function buildAndPublish(store:AtlasStore,provider:EmbeddingProvider,job:IndexJob,id:number,signal?:AbortSignal):Promise<PublicationResult> {
  const descriptor=provider.descriptor;
  if (job.fingerprint!==descriptor.fingerprint) throw new AtlasError('INDEX_FINGERPRINT_MISMATCH','native task provider mismatch');
  signal?.throwIfAborted();
  const snapshot=store.read(()=>store.snapshotForIndex());
  const prepared=snapshot.documents.map(document=>({document,spans:chunkText(document.content)}));
  const texts=prepared.flatMap(entry=>entry.spans.map(span=>span.text));
  const before=provider.stats;
  const start=performance.now();
  let vectors:Float32Array[];
  try { vectors=await provider.embed(texts,signal); }
  catch(error) {
    signal?.throwIfAborted();
    throw error instanceof AtlasError ? error : new AtlasError('EMBEDDING_FAILED',failureDetail(error).message);
  }
  signal?.throwIfAborted();
  const embeddingMs=performance.now()-start;
  const after=provider.stats;
  if (vectors.length!==texts.length) throw new AtlasError('EMBEDDING_FAILED','embedding provider returned the wrong number of vectors');
  let offset=0;
  const chunks:PreparedChunk[]=[];
  for(const {document,spans} of prepared) for(const span of spans) {
    const vector=vectors[offset++];
    if(vector.length!==descriptor.dimensions) throw new AtlasError('EMBEDDING_FAILED','embedding vector dimensions do not match the provider');
    chunks.push({documentId:document.id,collectionId:document.collectionId,documentVersion:document.version,
      ordinal:span.ordinal,startOffset:span.start,endOffset:span.end,text:span.text,vector});
  }
  const embedding={texts:texts.length,chunks:chunks.length,providerRequests:after.providerRequests-before.providerRequests,
    textsSent:after.textsSent-before.textsSent,cacheHits:after.cacheHits-before.cacheHits,embeddingMs};
  signal?.throwIfAborted();
  const generation=store.commitGeneration({jobId:job.id,attempt:job.attempt,nativeTaskId:id,
    descriptor,chunkStrategy:CHUNK_STRATEGY.id,snapshot,chunks,embedding});
  return {job:store.getJob(job.id)!,generation,embedding};
}

/** Native tasks execute the work. Business receipts fence replays and close
 * the crash window between the asset transaction and Durable's checkpoint. */
function indexTask(store:AtlasStore,provider:EmbeddingProvider,callerSignal?:AbortSignal) {
  const reject=(input:RequestInput,id:number,code:string,message:string,requeue=false)=>{
    store.write(()=>{
      const rejected=store.rejectRequest(input.requestId,input.attempt,id,code,message);
      if (rejected && requeue) {
        const target=store.getIndexTarget();
        if (target) store.enqueueJob(target.descriptor,target.chunkStrategy);
      }
    });
  };
  return defineTask<RequestInput,{phase:'index'},NativeResult>({
    name:'atlas.index',version:1,initial:()=>({phase:'index'}),
    phases:{
      index:async(task,api,context)=>{
        const input=requestInput(task.input);
        try {
          const job=store.bindNativeTask(input.requestId,input.attempt,task.id);
          if (job.status==='failed') {
            await api.commit(()=>({status:'terminal',outcome:{status:'failed',error:{
              message:job.failureReason??'request rejected',detail:{code:job.failureCode??'INTERNAL'},
            }}}),context);
            return;
          }
          const signal=callerSignal && context.abortSignal ? AbortSignal.any([callerSignal,context.abortSignal]) : callerSignal??context.abortSignal;
          const result=job.status==='succeeded' ? fromReceipt(store,job)
            : await buildAndPublish(store,provider,job,task.id,signal);
          await api.commit(()=>({status:'terminal',outcome:{status:'completed',result:{generationId:result.generation.id}}}),context);
        } catch(error) {
          // Abort is a native protocol: the abort handler, not a second runner,
          // settles the request. A crash before this commit replays the receipt.
          context.abortSignal?.throwIfAborted();
          if(callerSignal?.aborted) {
            // The host signal fences publication immediately, even before the
            // native abort mark reaches the running invocation.
            reject(input,task.id,'CANCELLED','index task cancelled');
            await api.commit(()=>({status:'terminal',outcome:{status:'aborted'}}),context);
            return;
          }
          const failure=failureDetail(error);
          reject(input,task.id,failure.code,failure.message,failure.code==='SOURCE_CHANGED');
          await api.commit(()=>({status:'terminal',outcome:{status:'failed',error:{
            message:failure.message,detail:{code:failure.code},
          }}}),context);
        }
      },
    },
    abort:async(task,api,context)=>{
      const input=requestInput(task.input);
      reject(input,task.id,'CANCELLED','index task cancelled');
      await api.commit(()=>({status:'terminal',outcome:{status:'aborted'}}),context);
    },
  });
}

/** The 1.8.0 waitForTask contract can return a pending record on reopen.
 * Observe actual durable terminal state; never treat a premature wait as a
 * successful completion. No work is scheduled by this observer. */
async function terminal(harness:Harness,id:TaskId,signal?:AbortSignal) {
  let abortWork:Promise<unknown>|undefined;
  let abortError:unknown;
  const onAbort=()=>{abortWork??=harness.abortTask(id,ctx).catch(error=>{abortError=error;});};
  signal?.addEventListener('abort',onAbort,{once:true});
  try {
    if(signal?.aborted) {onAbort();await abortWork;if(abortError)throw abortError;}
    let record=await harness.waitForTask(id,ctx);
    for(let observation=0;record.state.status!=='terminal' && observation<20;observation++) {
      await harness.waitForIdle(ctx);
      await delay(10);
      const current=await harness.getTask(id,ctx);
      if(!current)throw new AtlasError('DATA_INTEGRITY','native index task disappeared');
      record=current as typeof record;
    }
    if(record.state.status!=='terminal')throw new AtlasError('CONFLICT','native task did not settle; resume with index run');
    await abortWork;
    if(abortError)throw abortError;
    return record;
  } finally {signal?.removeEventListener('abort',onAbort);}
}

function settleReceipt(store:AtlasStore,input:RequestInput,id:number,record:Awaited<ReturnType<typeof terminal>>):JobRunResult {
  const job=store.getJob(input.requestId);
  if(!job || job.attempt!==input.attempt)throw new AtlasError('INDEX_REQUEST_SUPERSEDED','native index attempt superseded');
  if(job.status==='succeeded'){
    const published=fromReceipt(store,job);
    const outcome=record.state.outcome;
    if(outcome?.status==='completed' &&
       (outcome.result as NativeResult)?.generationId!==published.generation.id) {
      throw new AtlasError('DATA_INTEGRITY','native result disagrees with published generation');
    }
    return {...published,nativeTask:taskView(record)};
  }
  if(job.status==='dispatched') {
    // Runtime faults are native outcomes. Do not leave an un-retryable
    // business intent if the runtime could not invoke our phase/abort handler.
    const outcome=record.state.outcome;
    const code=outcome?.status==='aborted'?'CANCELLED':'NATIVE_TASK_FAILED';
    store.write(()=>store.rejectRequest(job.id,job.attempt,id,code,'native index task settled without publication'));
  }
  const final=store.getJob(job.id)!;
  const code=(final.failureCode??'NATIVE_TASK_FAILED') as AtlasErrorCode;
  throw new AtlasError(code,final.failureReason??'native index task failed',{jobId:job.id,nativeTaskId:id});
}

/** Explicit one-job driver. Asset writers only commit outbox intents; they
 * never open or resume a Harness. Every invocation owns one native scheduler
 * and closes it before releasing the process mutex. */
export async function runNativeIndex(store:AtlasStore,provider:EmbeddingProvider,options:{signal?:AbortSignal}={}):Promise<JobRunResult|null> {
  if(options.signal?.aborted)throw new AtlasError('CANCELLED','index driver cancelled');
  const lock=openDriverLock(store.dbPath);
  try {
    const target=store.getIndexTarget();
    if(!target)return null;
    if(target.descriptor.fingerprint!==provider.descriptor.fingerprint)throw new AtlasError('INDEX_FINGERPRINT_MISMATCH','index driver provider differs from requested target');
    const task=indexTask(store,provider,options.signal);
    const registry=createRegistry();
    registry.install(defineExtension({name:'atlas.index',tasks:[task]}));
    const storage=await openNodeSqliteStorage(store.dbPath,{prefix:'atlas_pi_'});
    const harness=await Harness.open(storage,{models:createModels(),registry},ctx);
    try {
      // A task may have been admitted before the outbox linked its ID, or
      // published before its final checkpoint. Drain the one prior task first.
      const live=[];
      for(const status of ['pending','running','waiting','sleeping','completing'] as const) {
        const page=await storage.scanTasks({status},2,undefined,ctx);
        live.push(...page.items);
        if(page.next)throw new AtlasError('DATA_INTEGRITY','multiple outstanding native index tasks');
      }
      if(live.length>1)throw new AtlasError('DATA_INTEGRITY','multiple outstanding native index tasks');
      const prior=live[0];
      if(prior) {
        if(prior.kind!=='atlas.index')throw new AtlasError('DATA_INTEGRITY','unexpected native task in Atlas');
        const input=requestInput(prior.input);
        const job=store.getJob(input.requestId);
        const current=job?.attempt===input.attempt && job.status!=='failed';
        const settled=await terminal(harness,prior.id,options.signal);
        if(current)return settleReceipt(store,input,prior.id,settled);
        // Superseded or already-rejected native work has now settled without
        // publication. It cannot consume the current target's queued intent.
      }
      if(options.signal?.aborted)throw new AtlasError('CANCELLED','index driver cancelled');
      const job=store.nextDispatch(provider.descriptor.fingerprint);
      if(!job)return null;
      const input={requestId:job.id,attempt:job.attempt};
      const root=await harness.root(ctx);
      const taskId=await root.commit(async tx=>{
        const admission=await tx.doc(ADMISSION,`${input.requestId}:${input.attempt}`,null);
        if(admission.taskId!==null)return admission.taskId as TaskId<NativeResult>;
        const id=await tx.createTask(task,input,{ownership:{kind:'conversation'}});
        admission.taskId=id;
        return id;
      },ctx);
      const settled=await terminal(harness,taskId,options.signal);
      return settleReceipt(store,input,taskId,settled);
    } finally {await harness.close(ctx);}
  } finally {lock.close();}
}


function taskView(record:{id:number;state:{status:string;outcome?:{status:string}};abortRequested:boolean;restarts?:number}):NativeTaskView {
  return {id:record.id,status:record.state.status,outcome:record.state.outcome?.status??null,
    abortRequested:record.abortRequested,restarts:record.restarts??0};
}

/** Management observation only; this uses the public native storage API
 * without opening a Harness or starting scheduling. Durable 1.8.0 performs
 * idempotent metadata writes on open, so its read-only mode cannot be used. */
export async function inspectNativeTasks(store:AtlasStore,jobs:IndexJob[]):Promise<Array<IndexJob & {nativeTask:NativeTaskView|null}>> {
  const storage=await openNodeSqliteStorage(store.dbPath,{prefix:'atlas_pi_'});
  try{
    return await Promise.all(jobs.map(async job=>{
      if(job.nativeTaskId===null)return {...job,nativeTask:null};
      const task=await storage.task(job.nativeTaskId as TaskId,ctx);
      if(!task || task.kind!=='atlas.index')throw new AtlasError('DATA_INTEGRITY','native index task link is invalid');
      const input=requestInput(task.input);
      if(input.requestId!==job.id || input.attempt!==job.attempt)throw new AtlasError('DATA_INTEGRITY','native index task identity mismatch');
      return {...job,nativeTask:taskView(task)};
    }));
  }finally{await storage.close(ctx);}
}
