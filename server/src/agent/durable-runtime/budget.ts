import { defineDoc, type Harness, type Conversation, type ConversationId, type HookApi, type Cursor, type EntryRecord, AssistantEntry, ToolResultEntry, UsageDoc } from "@earendil-works/pi-durable";
import type { Models } from "pi-ai-durable";
import type { Context } from "@earendil-works/chord/context";

export type DurableBudgetLimits = Readonly<{maxRequests:number; maxWallMs?:number}>;
type StopReason = "request_limit" | "deadline" | "cancelled";
type Admission = {conversationId:number; taskId:number; attempt:number; at:number};
type BudgetState = {
  limits: {maxRequests:number;maxWallMs:number|null}|null;
  startedAt:number|null;
  deadlineAt:number|null;
  stop:StopReason|null;
  admissions:Admission[];
};

// Native Session document: policy admissions, not a task scheduler or a
// usage ledger. Native UsageDoc and Assistant/ToolResult entries own spend.
export const DurableBudgetDoc = defineDoc<BudgetState>({
  kind:"mira.run-budget.v1",version:1,scope:"session",
  initial:()=>({limits:null,startedAt:null,deadlineAt:null,stop:null,admissions:[]}),
  checkpointWhen:()=>true,
});

export function validateDurableBudget(limits:DurableBudgetLimits) {
  if(!Number.isSafeInteger(limits.maxRequests)||limits.maxRequests<1||
    (limits.maxWallMs!==undefined&&(!Number.isSafeInteger(limits.maxWallMs)||limits.maxWallMs<1||limits.maxWallMs>2_147_483_647)))
    throw Error("Invalid Durable run budget.");
}
export function createDurableBudget(limits:DurableBudgetLimits, requestId:string, now=Date.now) {
  validateDurableBudget(limits);
  const expected={maxRequests:limits.maxRequests,maxWallMs:limits.maxWallMs??null};
  let harness:Harness|undefined, root:Conversation|undefined, ctx:Context|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let termination:Promise<void>|undefined;
  let stopOperation:Promise<void>|undefined;
  let closed=false;
  // The native generation hook and its Pi AI stream share the invocation's
  // AbortSignal. Consume exactly one transient permit at dispatch; advisory
  // hook errors must never authorize a provider call.
  const permits=new WeakSet<AbortSignal>();
  function wrapModels(models:Models):Models{
    const streamSimple:Models["streamSimple"]=(model,context,options)=>{
      const signal=options?.signal;
      if(!signal||signal.aborted||!permits.delete(signal)||closed){
        abortNative();
        throw Error("Durable model request has no live budget admission.");
      }
      return models.streamSimple(model,context,options);
    };
    return new Proxy(models,{get(target,key){
      if(key==="streamSimple")return streamSimple;
      // The candidate uses native generation only and disables compaction.
      // Never accidentally introduce a second model path without admission.
      if(["stream","complete","completeSimple","streamDeferred","fetchDeferred","generateImages","classify"].includes(String(key)))
        return ()=>{throw Error("Model operation is outside the governed native generation path.");};
      const value=Reflect.get(target,key,target);
      return typeof value==="function"?value.bind(target):value;
    }});
  }
  function session(){
    if(!harness||!root||!ctx)throw Error("Durable budget not attached.");
    return {harness,root,ctx};
  }
  function reason(state:Readonly<BudgetState>, checkCount:boolean):StopReason|null{
    return state.stop??(state.deadlineAt!==null&&now()>=state.deadlineAt?"deadline":
      checkCount&&state.admissions.length>=expected.maxRequests?"request_limit":null);
  }
  function abortNative(){
    if(!termination&&!closed){
      const s=session();
      // Do not await abort from within a task hook. Native abort waits for
      // that very task. The host awaits this operation during finalization.
      termination=s.root.abort(s.ctx,{background:true});
      void termination.catch(()=>{ /* awaited by settle/close; no unhandled rejection */ });
    }
  }
  function stop(why:StopReason){
    if(stopOperation)return stopOperation;
    const s=session();
    stopOperation=(async()=>{
      const shouldAbort=await s.harness.commit(async tx=>{
        // A deadline after the original input has already settled is not
        // allowed to relabel a successful run while reporting its usage.
        const submission=await tx.submissionByRequest(s.root.id,requestId);
        const active=submission?.status==="placed"||submission?.status==="queued";
        const doc=await tx.doc(DurableBudgetDoc);
        if(!doc.limits)throw Error("Durable budget missing.");
        if(!active&&!doc.stop)return false;
        doc.stop??=why;
        return true;
      },s.ctx);
      if(shouldAbort)abortNative();
    })().catch(error=>{abortNative();throw error;});
    return stopOperation;
  }
  async function attach(h:Harness,r:Conversation,c:Context,resume:boolean){
    harness=h;root=r;ctx=c;
    const existing=await h.snapshot(DurableBudgetDoc,c);
    if(resume){
      if(!existing?.limits||existing.limits.maxRequests!==expected.maxRequests||existing.limits.maxWallMs!==expected.maxWallMs)
        throw Error("Durable budget binding mismatch.");
    }else{
      if(existing?.limits)throw Error("Durable budget already initialized.");
      await h.commit(async tx=>{
        const doc=await tx.doc(DurableBudgetDoc);
        const start=now();doc.limits=expected;doc.startedAt=start;
        doc.deadlineAt=expected.maxWallMs===null?null:start+expected.maxWallMs;
      },c);
    }
  }
  async function arm(){
    const s=session();const doc=await s.harness.snapshot(DurableBudgetDoc,s.ctx);
    if(!doc?.limits)throw Error("Durable budget missing.");
    const why=reason(doc,false);
    if(why){await stop(why);return;}
    if(doc.deadlineAt!==null){
      timer=setTimeout(()=>{void stop("deadline").catch(error=>{
        // Cannot keep executing when the policy cannot be persisted.
        // Finalization surfaces the storage/abort error.
        abortNative();
        // stopOperation retains the persistence failure; settle propagates it.
        void error;
      });},Math.max(0,doc.deadlineAt-now()));
      timer.unref?.();
    }
  }
  async function admit(api:HookApi, context:Context){
    const s=session();
    const result=await s.harness.commit(async tx=>{
      const task=await tx.task(api.taskId);
      const doc=await tx.doc(DurableBudgetDoc);
      if(!doc.limits||!task||task.conversationId!==api.conversationId||task.kind!=="pi.generation"||task.abortRequested||context.abortSignal?.aborted)
        return "cancelled" as const;
      const checkpoint=task.state.checkpoint as {phase?:string;attempt?:number};
      if(checkpoint.phase!=="request"||!Number.isSafeInteger(checkpoint.attempt))throw Error("Native request checkpoint unavailable.");
      const why=reason(doc,true);
      if(why){doc.stop??=why;return why;}
      if(doc.admissions.some(a=>a.taskId===api.taskId&&a.attempt===checkpoint.attempt))
        throw Error("Native request admission already consumed.");
      doc.admissions.push({conversationId:api.conversationId,taskId:api.taskId,attempt:checkpoint.attempt!,at:now()});
      return null;
    },s.ctx);
    if(result){abortNative();throw Error("Durable run stopped: "+result);}
    if(!context.abortSignal||context.abortSignal.aborted||closed)throw Error("Native generation invocation ended before dispatch.");
    permits.add(context.abortSignal);
  }
  async function toolAllowed(){
    const s=session();
    const why=await s.harness.commit(async tx=>{
      const doc=await tx.doc(DurableBudgetDoc);
      if(!doc.limits)throw Error("Durable budget missing.");
      const why=reason(doc,true);
      if(why)doc.stop??=why;
      return why;
    },s.ctx);
    if(why){abortNative();return false;}
    return true;
  }
  async function permitsApproval(){
    const doc=await state();return Boolean(doc?.limits&&!reason(doc,true));
  }
  async function state(){
    const s=session();return s.harness.snapshot(DurableBudgetDoc,s.ctx);
  }
  async function settle(){try{await stopOperation;}finally{if(termination)await termination;}}
  function clearTimer(){if(timer)clearTimeout(timer);timer=undefined;}
  function disarm(){closed=true;clearTimer();}
  return {attach,arm,admit,toolAllowed,stop,state,settle,disarm,clearTimer,wrapModels,permitsApproval};
}
export type DurableBudget=ReturnType<typeof createDurableBudget>;

/** Report only native committed usage, retaining unknown/partial coverage.
 * A zero counter or missing receipt is not proof of zero billed tokens. */
export async function nativeRunAccounting(harness:Harness,context:Context,admitted?:number) {
  const conversations=await harness.commit(async tx=>{
    const ids:ConversationId[]=[];let cursor:Cursor|undefined;
    do{const page=await tx.scanConversations({},128,cursor);ids.push(...page.items.map(c=>c.id));cursor=page.next;}while(cursor!==undefined);
    return ids;
  },context);
  const perConversation=[];
  for(const id of conversations){
    const entries:EntryRecord[]=[];let cursor:Cursor|undefined;
    do{const page=await harness.commit(tx=>tx.scanEntries({conversationId:id,order:"ascending"},128,cursor),context);entries.push(...page.items);cursor=page.next;}while(cursor!==undefined);
    const responses=entries.filter(AssistantEntry.is).flatMap(e=>(e.model??[]).flatMap(m=>m.role==="assistant"?[{
      entryId:e.id,taskId:e.byTaskId??null,provider:m.provider,model:m.model,stopReason:m.stopReason,
      reportedTokens:m.usage.totalTokens>0?m.usage.totalTokens:null,
    }]:[]));
    const calls=entries.filter(ToolResultEntry.is).flatMap(e=>(e.model??[]).flatMap(m=>m.role==="toolResult"?[{
      entryId:e.id,taskId:e.byTaskId??null,callId:m.toolCallId,toolId:m.toolName,isError:m.isError,
      invocationId:(m.details as {invocationId?:string}|undefined)?.invocationId??null,
      status:(m.details as {status?:string}|undefined)?.status??null,
      attempted:typeof (m.details as {invocationId?:string}|undefined)?.invocationId==="string",
      executed:(m.details as {status?:string}|undefined)?.status==="completed",
      // Aborted native result does not prove the external operation never ran.
      effectsUncertain:m.toolName!=="delegate_task"&&e.data.diagnostics.some(d=>d.code==="aborted"||d.code==="interrupted"||d.code==="restart_limit"),
      diagnostics:e.data.diagnostics.map(d=>d.code??"unknown"),
    }]:[]));
    perConversation.push({conversationId:id,responses,calls,usage:await harness.snapshot(UsageDoc,id,context)??{models:{},tools:{}}});
  }
  const committedResponses=perConversation.reduce((n,c)=>n+c.responses.length,0);
  const unknownResponses=perConversation.reduce((n,c)=>n+c.responses.filter(r=>r.reportedTokens===null||r.stopReason==="aborted"||r.stopReason==="error").length,0);
  return {perConversation,committedResponses,unknownResponses,effectsUncertain:perConversation.some(c=>c.calls.some(x=>x.effectsUncertain)),unsettledAdmissions:admitted===undefined?null:Math.max(0,admitted-committedResponses),
    scope:"native-runtime-only" as const,preparationUsage:"not-in-native-ledger" as const};
}
