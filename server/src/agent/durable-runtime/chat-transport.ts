import { resolveModelEffort, type ModelEffort } from "@ui-chat-mira/core/agent-effort";
import { deliverReturn } from "@/integrations/pi-channel/delivery";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  createPublicMessageProjection, parseDurablePublicFrame, publicMessageParts, reducePublicFrame,
  type DurablePublicFrame, type PublicActivity,
} from "@ui-chat-mira/core/durable-events";
import { assistantDurablePublicChunk, assistantDoneChunk, assistantTextDeltaChunk, assistantFinishChunk, toAssistantSseChunk } from "@/services/chat-stream-events";
import type { LearningTicket } from "@/memory/learning/admission";
import { getSqlite } from "@/db";
import { isCloudTool, localCloudReader } from "./cloud-turn";
import { localScheduleAuthor } from "@/schedules/proposal-authority";
import { scheduleRunChanged } from "@/schedules/session";
import { messageRepository } from "@/db/repositories";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { generateFirstTurnTitle, shouldGenerateTitle } from "@/services/thread-title.service.js";
import { resolveAppDataStorageRoot } from "@/utils/app-data-storage-root";
import { agentRunStore } from "../run-store";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../run-control";
import { frozenNativeExecution } from "../execution-settings";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { threadRepository } from "@/db/repositories/thread.repository";
import { createAgentGoal } from "../run-goal";
import type { ApprovalCheck } from "./approval-gate";
import type { AgentRun, AgentRunRuntimeInput } from "../types";
import type { openConfiguredDurableApprovalMain } from "./candidate";
import { withLocalChujieAuthority, type RefreshLocalChujieAuthority } from "@/services/chujie-observation.service";
import { assertDurableHostRuntime } from "../runtime-selection";
import { DurableNotAdmittedError } from "./admission";
import { badRequest, notFound, createRouteError } from "@/utils/route-errors";

export const isDurableChatRun=(run:AgentRun)=>run.runtimeInput?.durableCandidate===true;
type NativeHandle=Awaited<ReturnType<typeof openConfiguredDurableApprovalMain>>;
type PublicRunInput=Pick<AgentRunRuntimeInput,"desktopOrigin"|"roleBinding"|"persona"|"memoryScope"|"channelAccess"|"messages"|"requestContextMessages"|"params"|"workspaceRoot"|"requestedToolGroupIds"|"durableChildEnabled"|"nativeModelProvider"|"contextPreferences">;
// Visibility belongs to the authenticated reader, including when a different
// device reattaches to a run that started locally.
function readerFrame(frame:DurablePublicFrame,local:boolean):DurablePublicFrame {
  if(local)return frame;
  if(frame.kind==="snapshot")return {...frame,items:frame.items.filter(i=>i.kind!=="model_thinking")};
  if(frame.kind==="commit"||frame.kind==="live")return {...frame,operations:frame.operations.filter(op=>
    op.op==="remove"?!op.id.startsWith("thinking:"):op.item.kind!=="model_thinking")};
  return frame;
}
type Attachment={local:boolean;privateReader:boolean;stream:Readable;streamId:string;committed:Set<string>};
type Terminal=Extract<PublicActivity,{kind:"run_outcome"}>;

// This object owns only the presentation subscription and canonical message
// projection. Native Durable is the sole execution driver/approval authority.
const imageChunk = (mediaId: string) => toAssistantSseChunk({type:"data-chat-image", data:{mediaId}});

function personaDisplay(run: AgentRun) {
  const binding = run.runtimeInput?.persona && run.runtimeInput.roleBinding;
  return binding && {
    name: binding.name, avatarId: binding.avatarId, revisionId: binding.revisionId, roleId: binding.roleId,
  };
}

function bindingChunk(run: AgentRun, local: boolean) {
  const persona = local && personaDisplay(run);
  return toAssistantSseChunk({
    type: "data-durable-binding",
    data: { runId: run.id, threadId: run.threadId, userId: run.userId, messageId: run.assistantMessageId,
      ...(persona && { persona }) },
  });
}

class ChatProjection {
  private view;
  private listeners=new Set<Attachment>();
  private finished=false;
  private failure:unknown;
  private terminal:Terminal|undefined;
  private approval:Pick<NonNullable<AgentRun["pendingApproval"]>,"id"|"toolId"|"reason">|undefined;
  private blockedReason?: string;
  private failedStatus:"failed"|"cancelled"|undefined;
  private imageId?: string;
  private persisted=false;
  private lastPersisted="";
  constructor(private readonly run:AgentRun,restoring=false){
    this.persisted=restoring;
    this.view=createPublicMessageProjection({userId:run.userId,runId:run.id,threadId:run.threadId});
  }
  persist(){
    const parts=publicMessageParts(this.view,true);
    const text=parts.flatMap(p=>p.type==="text"?[p.text]:[]).join("\n");
    const status=this.terminal?.status;
    const publicStatus=this.failedStatus??(this.approval?"waiting_approval":status==="answered"?"completed":status==="cancelled"?"cancelled":status==="blocked"||status==="budget_exhausted"?"blocked":status?"failed":"running");
    const safeParts=parts.length?parts:[{type:"data" as const,name:"durable-binding",value:{runId:this.run.id}}];
    const previous = this.persisted ? threadService.getMessageById(this.run.assistantMessageId!,this.run.userId) : null;
    if (this.persisted && !previous) throw Error("Durable assistant message was removed");
    const media = previous?.metadata?.media as {image?:{mediaId?:string}} | undefined;
    this.imageId = media?.image?.mediaId;
    const persona = personaDisplay(this.run);
    const metadata = {
      ...(media ? { media } : {}), lineage: { parentId: this.run.assistantParentId },
      agent: {
        runId: this.run.id, traceId: this.run.traceId, runtime: "durable", status: publicStatus,
        ...(persona && { persona }),
        ...(this.blockedReason && { blockedReason: this.blockedReason }),
        ...(this.approval && { pendingApproval: this.approval }),
      },
    };
    const fingerprint=JSON.stringify([safeParts,metadata]);
    if(fingerprint===this.lastPersisted)return;
    threadService.createMessage(this.run.threadId,this.run.userId,{
      id:this.run.assistantMessageId!,parentId:this.run.assistantParentId,role:"assistant",content:text,parts:safeParts,
      metadata,preserveDescendants:true,preserveAttachedMedia:!!media,
    });
    this.persisted=true;this.lastPersisted=fingerprint;
  }
  private write(a:Attachment,chunk:string){
    if(a.stream.destroyed)return;
    // Slow presentation clients may reconnect to a fresh snapshot. Never
    // accumulate an unbounded queue or block native work on an SSE reader.
    if(a.stream.readableLength>1024*1024){a.stream.destroy();return;}
    a.stream.push(chunk);
  }
  // Remote Host V1 consumers observe the same committed public text and
  // truthful terminal finish; no fabricated legacy Planner/tool events.
  private publishCommitted(a:Attachment){
    for(const part of publicMessageParts(this.view,true)){
      if(part.type!=="text"||!part.id||a.committed.has(part.id))continue;
      const separator=a.committed.size?"\n":"";
      a.committed.add(part.id);
      this.write(a,assistantTextDeltaChunk(separator+part.text,part.id));
    }
  }
  private finishAttachment(a:Attachment){
    this.publishCommitted(a);
    this.write(a,assistantFinishChunk({finishReason:this.terminal?.status==="answered"?"stop":"error"}));
    this.write(a,assistantDoneChunk());a.stream.push(null);
  }
  accept=(frame:DurablePublicFrame)=>{
    if(this.failure||this.finished)return;
    const next=reducePublicFrame(this.view,frame);
    if(next===this.view)return;
    this.view=next;
    if(frame.kind==="terminal"){this.terminal=frame.item;this.approval=undefined;}
    // Memory-only LiveDoc updates have no committed history to persist or replay.
    if(frame.kind!=="live")try{this.persist();}catch(error){this.failure=error;this.disconnect();return;}
    for(const a of this.listeners){
      if (this.imageId && frame.kind === "terminal") this.write(a, imageChunk(this.imageId));
      this.write(a,assistantDurablePublicChunk(readerFrame({...frame,streamId:a.streamId},a.local)));
      if(frame.kind!=="live")this.publishCommitted(a);
    }
  };
  setApproval(approval:ChatProjection["approval"]){
    if(this.finished||this.terminal||this.failure||JSON.stringify(approval)===JSON.stringify(this.approval))return;
    this.approval=approval;
    try{this.persist();}catch(error){this.failure=error;this.disconnect();return;}
    if(approval && this.run.runtimeInput?.scheduleSource) scheduleRunChanged(getSqlite(),this.run.id,approval.id);
  }
  explainBlock(reason: string) {
    this.blockedReason = reason;
    this.persist();
  }
  fail(status:"failed"|"cancelled"){
    this.failedStatus=status;this.approval=undefined;
    if(!this.failure)try{this.persist();}catch(error){this.failure=error;}
    this.disconnect();
    return !this.failure;
  }
  private localDraft = "";
  onLocalAnswer = (delta: string | null) => {
    if (this.failure || this.finished || this.terminal) return;
    this.localDraft = delta === null ? "" : this.localDraft + delta;
    for (const a of this.listeners) {
      if (a.privateReader) this.write(a, toAssistantSseChunk({ type: "data-local-answer", data: { delta } }));
    }
  };
  attach(local:boolean, token?:string){
    if(this.failure)throw Error("Durable message projection unavailable.");
    const stream=new Readable({read(){}});
    const a={local,privateReader:local && localCloudReader(this.run,token),stream,streamId:randomUUID(),committed:new Set<string>()};
    this.listeners.add(a);
    stream.once("close",()=>this.listeners.delete(a));
    this.write(a,bindingChunk(this.run, local));
    if (a.privateReader && this.localDraft)
      this.write(a, toAssistantSseChunk({ type: "data-local-answer", data: { delta: this.localDraft } }));
    if(this.view.streamId){
      this.write(a,assistantDurablePublicChunk({
        version:1,userId:this.run.userId,threadId:this.run.threadId,runId:this.run.id,streamId:a.streamId,
        kind:"snapshot",items:this.view.items.filter(i=>i.kind!=="run_outcome"&&(local||i.kind!=="model_thinking")),
      }));
      if (this.imageId) this.write(a, imageChunk(this.imageId));
      if(this.terminal)this.write(a,assistantDurablePublicChunk({version:1,userId:this.run.userId,threadId:this.run.threadId,runId:this.run.id,streamId:a.streamId,kind:"terminal",item:this.terminal}));
    }
    this.publishCommitted(a);
    if(this.finished)this.finishAttachment(a);
    return stream;
  }
  assertTerminal(){
    if(this.failure)throw this.failure;
    if(!this.terminal)throw Error("Durable terminal projection missing.");
  }
  finish(){
    this.assertTerminal();
    this.finished=true;
    for(const a of this.listeners)this.finishAttachment(a);
  }
  disconnect(){for(const a of this.listeners)a.stream.push(null);}
  // Native snapshot is the authority. No client input can write this view.
  get outcome(){return this.terminal;}
}

type Active={run:AgentRun;projection:ChatProjection;handle?:NativeHandle;cancelled:boolean;ready:Promise<void>;settled:Promise<void>;refreshBrowserAuthority?:RefreshLocalChujieAuthority};
const active=new Map<string,Active>();
/** Borrow observation access only; the caller must never close the native driver. */
export function activeTrajectorySource(run:Pick<AgentRun,"id"|"userId"|"threadId">) {
  const current=active.get(run.id);
  if(!current)return undefined;
  if(current.run.userId!==run.userId||current.run.threadId!==run.threadId)
    throw notFound("Agent run not found");
  return current.handle?.trajectorySource??null;
}
export function hasActiveDurableChat(threadId:string,userId:number){
  return [...active.values()].some(x=>x.run.threadId===threadId&&x.run.userId===userId) ||
    Boolean(agentRunRepository.findUnsettledDurableRun(threadId,userId));
}
const owner=(run:AgentRun,userId:number)=>{
  if(run.userId!==userId||!isDurableChatRun(run))throw notFound("Agent run not found");
};
export function durableChatStorageRoot(){return path.join(resolveAppDataStorageRoot(),"durable-chat-candidate");}
function nativeOptions(run:AgentRun) {
  const policy=frozenNativeExecution(run.runtimeInput?.nativeExecution);
  return {storageRoot:durableChatStorageRoot(),maxTurns:policy.maxTurns,autoCompaction:policy.autoCompaction,child:run.runtimeInput?.durableChildEnabled !== false,skills:true};
}
type ChatAdmission = {
  threadId:string;userId:number;assistantMessageId:string;parentId:string;
  goalText:string;runtimeInput:PublicRunInput;
  effortModels?:{main:ModelEffort;child?:ModelEffort};
  preferenceGrant?:LearningTicket;
  localReader?:boolean;
  persistParent?:()=>void;
  onAdmitted?:(runId:string)=>void;
};

// Only the internal Host can request a fresh scheduled thread. Its scope is
// kept out of PublicRunInput, HTTP chat bodies and ordinary thread settings.
type ScheduledAdmission = Omit<ChatAdmission, "threadId" | "persistParent" | "onAdmitted" | "localReader"> & {
  title: string;
  scheduleSource: NonNullable<AgentRunRuntimeInput["scheduleSource"]>;
  persistParent: (threadId: string) => void;
  onAdmitted: (runId: string, threadId: string) => void;
};

export function startDurableChat(request:ChatAdmission | ScheduledAdmission,open?:typeof openConfiguredDurableApprovalMain,localBrowserToken?:string){
  assertDurableHostRuntime();
  const db = getSqlite();
  const scheduled = !("threadId" in request);
  if ("scheduleSource" in request.runtimeInput ||
      (scheduled && (!request.scheduleSource || db.inTransaction || localBrowserToken || request.runtimeInput.channelAccess)))
    throw badRequest("Invalid scheduled chat admission");
  // The application binding is one SQLite transaction, not a second
  // execution ledger. No native driver can start before it commits.
  const {run,projection,titleEligible,input}=db.transaction(()=>{
    // A schedule needs no new filesystem working copy. A later manual turn
    // will lazily ensure its own private directory via ensureConversationRoot.
    const threadId = scheduled
      ? threadRepository.create({ userId: request.userId, title: request.title }).id
      : request.threadId;
    const input: ChatAdmission = scheduled ? {
      ...request, threadId,
      persistParent: () => request.persistParent(threadId),
      onAdmitted: runId => request.onAdmitted(runId, threadId),
    } : request;
    if(hasActiveDurableChat(input.threadId,input.userId))
      throw badRequest("An unsettled Agent run already owns this thread");
    if(agentRunRepository.findRunByAssistantMessage(input.threadId,input.userId,input.assistantMessageId))
      throw createRouteError({statusCode:409,code:"AGENT_REQUEST_DUPLICATE",message:"This Agent request was already admitted; reload its original run"});

    if(input.assistantMessageId===input.parentId||messageRepository.findById(input.assistantMessageId))
      throw createRouteError({statusCode:409,code:"AGENT_REQUEST_DUPLICATE",message:"Assistant message identity is already in use"});
    const titleThread = threadRepository.findById(input.threadId,input.userId);
    const titleEligible = !scheduled && !titleThread?.temporary && !!titleThread && shouldGenerateTitle(titleThread.title) &&
      (!input.persistParent || !threadService.getMessages(input.threadId,input.userId).some(message => message.role === "user"));
    if(input.persistParent)input.persistParent();
    const parent=threadService.getMessageById(input.parentId,input.userId);
    if(!parent||parent.threadId!==input.threadId||parent.role!=="user")throw badRequest("Durable chat requires its original user message");
    const thread=threadRepository.findById(input.threadId,input.userId);
    if(!thread)throw notFound("Thread not found");
    const account=agentExecutionSettingsRepository.get(input.userId);
    const preference=thread.agentExecutionStrength;
    const effort=input.effortModels;
    const nativeEffort=effort?{
      main:resolveModelEffort(effort.main,preference,account),
      ...(effort.child?{child:resolveModelEffort(effort.child,preference,account)}:{})
    }:undefined;
    const runtimeInput:AgentRunRuntimeInput={...input.runtimeInput,durableCandidate:true,
      localScheduleAuthor: !scheduled && !titleThread?.temporary && !input.runtimeInput.memoryScope?.temporary && input.localReader && !input.runtimeInput.channelAccess && localBrowserToken
        ? localScheduleAuthor(input.userId, localBrowserToken) : undefined,
      ...(scheduled ? {scheduleSource:request.scheduleSource,durableChildEnabled:false} : {}),
      nativeExecution:agentExecutionSettingsRepository.getNativeExecution(input.userId),...(nativeEffort?{nativeEffort}:{})};
    const created=agentRunRepository.create({threadId:input.threadId,userId:input.userId,assistantMessageId:input.assistantMessageId,
      assistantParentId:input.parentId,goal:createAgentGoal(input.goalText),runtimeInput});
    const run=agentRunRepository.update(created.id,{status:"running"});
    if (!scheduled && input.preferenceGrant) {
      const ticket = input.preferenceGrant;
      const single = typeof ticket === "string";
      db.prepare("UPDATE agent_runs SET preference_grant=?,observation_binding=? WHERE id=?")
        .run(single ? ticket : JSON.stringify(ticket), single ? null : ticket.binding, run.id);
    }
    const projection=new ChatProjection(run);
    projection.persist();
    try {
      input.onAdmitted?.(run.id);
    } finally {
      // A receipt check may have read this Run through the in-memory store.
      // Never retain a transaction-local snapshot after rollback or commit.
      if (scheduled) agentRunStore.evictCachedRun(run.id);
    }
    return {run,projection,titleEligible,input};
  }).immediate();
  // Start auxiliary naming only after the original user/Run binding commits.
  // The service reads the persisted parent turn itself, so a later approval
  // notice or synthetic turn can never supply the title seed.
  // Resume/reattach never start another title request.
  if(titleEligible)void generateFirstTurnTitle({
    threadId: input.threadId, userId: input.userId, userMessageId: input.parentId,
  });
  const state=driveDurableChat(run,"start",open,projection,localBrowserToken,!!input.preferenceGrant);
  return {run,stream:state.projection.attach(input.localReader===true, localBrowserToken),settled:state.settled};
}

function driveDurableChat(run:AgentRun,phase:"start"|"resume",open?:typeof openConfiguredDurableApprovalMain,projection=new ChatProjection(run,true),localBrowserToken?:string,learn=phase==="resume"):Active{
  const lease=startAgentRunControlLease(run.id);
  const state:Active={run,projection,cancelled:false,ready:Promise.resolve(),settled:Promise.resolve()};
  active.set(run.id,state);
  // The ready promise reports admission; the scope is owned by the driver
  // until native wait/close settles, independently of SSE readers.
  let admitted!:()=>void;
  let admissionFailed!:(error:unknown)=>void;
  state.ready=new Promise<void>((resolve,reject)=>{admitted=resolve;admissionFailed=reject;});
  void state.ready.catch(()=>{});
  state.settled=withLocalChujieAuthority({token:localBrowserToken,userId:run.userId,threadId:run.threadId},async refresh=>{
    state.refreshBrowserAuthority=refresh;
    try{

    const openNative=open??(await import("./candidate")).openConfiguredDurableApprovalMain;
    const onPublicEvent=(frame:DurablePublicFrame)=>{
      projection.accept(frame);
      if(frame.kind==="commit"&&frame.operations.some(o=>o.op==="upsert"&&o.item.kind==="tool")){
        // Inspect the exact native frozen memo, never reconstruct approval
        // identity from public activity. Keep raw args off the SSE/history.
        void state.ready.then(()=>refreshApproval(state)).catch(()=>{ /* read endpoint retries on demand */ });
      }
    };
    state.handle=await openNative({...run.runtimeInput!,runId:run.id,goal:run.goal,userId:run.userId,threadId:run.threadId,runControlLeaseId:lease.leaseId},
      {...nativeOptions(run),approval:phase,onPublicEvent,onLocalAnswer:projection.onLocalAnswer});
    if(state.cancelled)await state.handle.cancel();
    admitted();
      const result=await state.handle!.wait();
      projection.assertTerminal();
      const status=result.status==="answered"?"completed":result.status==="cancelled"?"cancelled":result.status==="blocked"?"blocked":"failed";
      if (result.blockedReason) projection.explainBlock(result.blockedReason);
      agentRunStore.complete(run.id,{status,...(result.blockedReason && {blockedReason:result.blockedReason}),...(projection.outcome?.reason?{terminalReason:projection.outcome.reason}:{})});
      projection.finish();
      // Give the original live reply frame first use. After an approval or
      // reconnect there may be no reader left. Only an admitted return can send.
      if (run.runtimeInput?.channelAccess) setImmediate(() => {
        void deliverReturn(run.id)
          .catch(() => console.warn("Could not settle channel delivery"));
      });
    }catch(error){
      admissionFailed(error);
      // A rejected reopen or interrupted driver is not a native terminal
      // outcome. Preserve ownership and committed history until explicit
      // recovery can establish what the native store actually committed.
      if(!state.handle){
        const message=run.assistantMessageId&&threadService.getMessageById(run.assistantMessageId,run.userId);
        // Never erase observed native activity if storage is missing or
        // inconsistent. Only the original empty application placeholder can
        // be settled as an unadmitted request. No invented native outcome.
        const emptyBinding=message&&message.content===""&&message.parts.length===1&&
          message.parts[0].type==="data"&&message.parts[0].name==="durable-binding"&&
          (message.parts[0].value as {runId?:string})?.runId===run.id;
        if(error instanceof DurableNotAdmittedError&&emptyBinding){
          // Keep the admission fence if the message projection cannot be
          // persisted; a later explicit recovery can retry this settlement.
          const status=state.cancelled?"cancelled":"failed";
          if(projection.fail(status))
            agentRunStore.complete(run.id,{status,terminalReason:"durable_not_admitted"});
        }else projection.disconnect();
      }
      else projection.disconnect();
    }finally{
      try{await state.handle?.close();}finally{
        // A persistence exception must not leave the cached Run terminal
        // while the canonical database still owns an unsettled Run.
        agentRunStore.evictCachedRun(run.id);
        state.refreshBrowserAuthority=undefined;
        finishAgentRunControl(run.id,lease.leaseId);active.delete(run.id);
        if (learn && !run.runtimeInput?.scheduleSource) setImmediate(() => {
          void import("./preference-task").then(m=>m.finishPreference(run.id,durableChatStorageRoot()))
            .catch(()=>console.warn("Preference settlement deferred"));
        });
        if(run.runtimeInput?.scheduleSource) scheduleRunChanged(getSqlite(),run.id);
      }
    }
  });
  // An unexpected close failure is surfaced through the route caller's
  // awaited cancel and does not become an unhandled rejection.
  void state.settled.catch(()=>{});
  return state;
}

/** Explicit authenticated recovery of an admitted Run, not a retry of POST
 * chat. GET events remains read-only. Native resume verifies persisted request,
 * scope, model and the original Submission under its driver lock. */
export async function recoverDurableChat(run:AgentRun,userId:number,open?:typeof openConfiguredDurableApprovalMain,localBrowserToken?:string,local=false){
  owner(run,userId);
  const current=agentRunStore.get(run.id);
  if(!current)throw notFound("Agent run not found");
  owner(current,userId);
  const live=active.get(run.id);
  if(live){await live.ready;return attachDurableChat(agentRunStore.get(run.id)!,userId,local,localBrowserToken);}
  if(current.status!=="running")return attachDurableChat(current,userId,local);
  try{frozenNativeExecution(current.runtimeInput?.nativeExecution);}catch{
    throw createRouteError({statusCode:409,code:"AGENT_EXECUTION_CONTRACT_RETIRED",message:"Original Agent Run has no supported native execution policy; it cannot be resumed under a new contract."});
  }
  const message=current.assistantMessageId?threadService.getMessageById(current.assistantMessageId,userId):null;
  const meta=message?.metadata?.agent as {runtime?:string;runId?:string}|undefined;
  const lineage=message?.metadata?.lineage as {parentId?:string|null}|undefined;
  const parent=current.assistantParentId?threadService.getMessageById(current.assistantParentId,userId):null;
  if(!message||message.threadId!==current.threadId||message.role!=="assistant"||
      !parent||parent.threadId!==current.threadId||parent.role!=="user"||
      lineage?.parentId!==current.assistantParentId||meta?.runtime!=="durable"||meta.runId!==current.id)
    throw badRequest("Durable recovery requires the original assistant message binding");
  const state=driveDurableChat(current,"resume",open,undefined,localBrowserToken);
  try{await state.ready;}catch{
    await state.settled.catch(()=>{});
    if(agentRunStore.get(run.id)?.terminalReason==="durable_not_admitted")
      throw badRequest("Original Durable submission was never admitted; the run was settled without execution");
    throw badRequest("Original Durable submission could not be recovered; no new task was submitted");
  }
  return active.has(run.id)?state.projection.attach(local,localBrowserToken):attachDurableChat(agentRunStore.get(run.id)!,userId,local,localBrowserToken);
}

export function attachDurableChat(run:AgentRun,userId:number,local=false,localBrowserToken?:string){
  owner(run,userId);
  const live=active.get(run.id);
  if(live)return live.projection.attach(local,localBrowserToken);
  // A reconnect can race native completion. Replay only the persisted safe
  // terminal message, never restart a native submission to serve a reader.
  const message=run.assistantMessageId&&threadService.getMessageById(run.assistantMessageId,userId);
  if(!message||message.threadId!==run.threadId||message.role!=="assistant")throw notFound("Durable subscription unavailable");
  const meta=message.metadata?.agent as {runtime?:string;runId?:string}|undefined;
  if(meta?.runtime!=="durable"||meta.runId!==run.id)throw notFound("Durable message binding mismatch");
  const final=message.parts.find(p=>p.type==="data"&&p.name==="durable-activity"&&(p.value as PublicActivity)?.kind==="run_outcome");
  if(!final||final.type!=="data")throw notFound("Durable terminal snapshot unavailable");
  const outcome=final.value as Terminal;
  const expected=outcome.status==="answered"?"completed":outcome.status==="cancelled"?"cancelled":outcome.status==="blocked"||outcome.status==="budget_exhausted"?"blocked":"failed";
  if(run.status!==expected||outcome.id!=="outcome:"+run.id)throw notFound("Durable settlement binding mismatch");
  const identity={version:1 as const,userId,threadId:run.threadId,runId:run.id,streamId:randomUUID()};
  const items=message.parts.flatMap<PublicActivity>(p=>{
    if(p.type==="data"&&p.name==="durable-activity"){
      const item=p.value as PublicActivity;return item?.kind==="run_outcome"?[]:[item];
    }
    if(p.type==="text"&&p.id){
      const match=/^entry:(\d+):(\d+)$/.exec(p.id);
      if(match)return [{id:p.id,kind:"text",entryId:Number(match[1]),block:Number(match[2]),conversationId:outcome.conversationId,text:p.text,committed:true}];
    }
    return [];
  });
  const snapshot=parseDurablePublicFrame({...identity,kind:"snapshot",items});
  const terminal=parseDurablePublicFrame({...identity,kind:"terminal",item:outcome});
  if(!snapshot||!terminal)throw Error("Persisted Durable projection is invalid");
  const imageId = (message.metadata?.media as {image?:{mediaId?:string}} | undefined)?.image?.mediaId;
  return Readable.from([bindingChunk(run, local),assistantDurablePublicChunk(readerFrame(snapshot,local)),...message.parts.filter(p=>p.type==="text").map((p,i)=>assistantTextDeltaChunk((i?"\n":"")+p.text,p.id)),...(imageId ? [imageChunk(imageId)] : []),assistantDurablePublicChunk(terminal),assistantFinishChunk({finishReason:outcome.status==="answered"?"stop":"error"}),assistantDoneChunk()]);
}
async function refreshApproval(live:Active){
  if(!live.handle||agentRunStore.get(live.run.id)?.status!=="running")return [];
  const pending=await live.handle.pending();
  if(pending.length>1)throw Error("Multiple simultaneous approvals are outside this candidate's sequential contract.");
  const approval=pending[0]?.approval;
  live.projection.setApproval(approval?{id:approval.id,toolId:approval.toolId,reason:"The tool requires your approval."}:undefined);
  return pending;
}
export async function readDurableChatRun(run:AgentRun,userId:number){
  owner(run,userId);
  const live=active.get(run.id);
  if(!live?.handle)return run;
  if(agentRunStore.get(run.id)?.status!=="running")return agentRunStore.get(run.id)!;
  const pending=await refreshApproval(live);
  if(!pending.length)return {...run,status:"running" as const,pendingApproval:undefined};
  // The existing authenticated approval UI, not the public event stream,
  // is the authorized surface for the exact frozen approval request.
  return {...run,status:"waiting_approval" as const,pendingApproval:pending[0].approval};
}
export async function decideDurableChat(run:AgentRun,userId:number,approvalId:string|undefined,allow:boolean,localBrowserToken?:string,
  current?: ApprovalCheck){
  owner(run,userId);
  const live=active.get(run.id);
  if(!live?.handle||!approvalId)throw badRequest("Durable approval is no longer attached");
  const pending=(await live.handle.pending()).find(p=>p.identity.approvalId===approvalId);
  if (pending && isCloudTool(pending.identity.toolId) && (current || !localCloudReader(run, localBrowserToken)))
    throw badRequest("请在发起对话的本机账号中确认云服务操作。");
  if(pending&&allow&&pending.identity.toolId==="chujie_act"&&
     (!localBrowserToken||!live.refreshBrowserAuthority||!await live.refreshBrowserAuthority(localBrowserToken)))
    throw badRequest("Native browser approval requires the original live local profile and thread");
  if (!pending || await live.handle.decide(userId,pending.identity,allow,current) !== "delivered")
    throw badRequest("Approval request changed; refresh before approving.");
  return readDurableChatRun(agentRunStore.get(run.id)!,userId);
}
/** The existing driver retains exclusive ownership. Never recover or submit
 * an ordinary turn on behalf of a late steering request. */
export async function steerDurableChat(run: AgentRun, userId: number, requestId: string,
  content: string, current: () => boolean) {
  owner(run,userId);
  const live = active.get(run.id);
  if (!live) return "interrupted";
  await live.ready;
  const valid = () => !live.cancelled && active.get(run.id) === live &&
    live.run.threadId === run.threadId && live.run.userId === userId && current();
  if (!valid() || !live.handle) return "stale";
  if ((await refreshApproval(live)).length) return "desktop_approval";
  return await live.handle.steer(requestId, content, valid) ? "steered" : "stale";
}

export async function cancelDurableChat(run:AgentRun,userId:number){
  owner(run,userId);
  const live=active.get(run.id);
  if(!live){if(["completed","blocked","failed","cancelled"].includes(run.status))return run;throw badRequest("Durable driver unavailable; no cancellation was confirmed");}
  live.cancelled=true;
  if(live.handle)await live.handle.cancel();else cancelAgentRunExecution(run.id);
  try{await live.ready;}catch{/* settled handles a stopped preparation */}
  await live.settled;
  const settled=agentRunStore.get(run.id)!;
  if(!["completed","blocked","failed","cancelled"].includes(settled.status))
    throw badRequest("Durable driver unavailable; no cancellation was confirmed");
  return settled;
}
