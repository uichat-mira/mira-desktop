import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { and, eq, desc, lt, or } from "drizzle-orm";
import { ROOT_CONVERSATION_ID, UsageDoc, type Tx, type ConversationId, type EntryId, type TaskId, type Cursor, type Harness, type CommitObservation } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { TrajectoryBinding, TrajectoryRunPage, TrajectoryPage, TrajectoryDetail, TrajectorySignal } from "@ui-chat-mira/core/trajectory";
import { getDb } from "@/db";
import { agentRuns, messages } from "@/db/schema";
import { threadRepository } from "@/db/repositories/thread.repository";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { notFound, badRequest, createRouteError } from "@/utils/route-errors";
import type { AgentRun } from "../types";
import { activeTrajectorySource, durableChatStorageRoot } from "./chat-transport";
import { openTrajectoryReader } from "./trajectory-reader";
import { projectTrajectory, trajectoryDetail, type NativeRecord } from "./trajectory-projection";

type Source={harness:Pick<Harness,"commit"|"snapshot">;context:Context};
type Scope={userId:number;threadId:string;runId:string};
const unavailable=()=>createRouteError({statusCode:409,code:"TRAJECTORY_UNAVAILABLE",message:"Native trajectory is unavailable"});
const ownedThread=(userId:number,threadId:string)=>{
  const thread=threadRepository.findById(threadId,userId);
  if(!thread||thread.status==="deleted")throw notFound("Thread not found");
};
function messageMatches(threadId:string,runId:string,assistantMessageId:string){
  const m=getDb().select({role:messages.role,threadId:messages.threadId,metadata:messages.metadata})
    .from(messages).where(eq(messages.id,assistantMessageId)).get();
  if(!m||m.threadId!==threadId||m.role!=="assistant")return false;
  try{
    const agent=JSON.parse(m.metadata??"{}")?.agent;
    return agent?.runtime==="durable"&&agent.runId===runId;
  }catch{return false;}
}
function ownedRun(scope:Scope){
  ownedThread(scope.userId,scope.threadId);
  const run=agentRunRepository.get(scope.runId);
  if(!run||run.userId!==scope.userId||run.threadId!==scope.threadId||!run.runtimeInput?.durableCandidate||!run.assistantMessageId||
    !messageMatches(scope.threadId,scope.runId,run.assistantMessageId))throw notFound("Agent run not found");
  return run;
}
function binding(run:AgentRun):TrajectoryBinding {
  return {threadId:run.threadId,runId:run.id,assistantMessageId:run.assistantMessageId!};
}
function checkBinding(scope:Scope,run:AgentRun){
  const current=ownedRun(scope);
  if(current.assistantMessageId!==run.assistantMessageId)throw notFound("Agent run not found");
}
const boundedLimit=(limit:number)=> {
  if(!Number.isSafeInteger(limit)||limit<1||limit>40)throw badRequest("Invalid trajectory limit");
  return limit;
};
function cursorFromString(value:string|undefined,threadId:string) {
  if(value===undefined)return undefined;
  try{
    const c=JSON.parse(Buffer.from(value,"base64url").toString("utf8"));
    if(c.threadId!==threadId||typeof c.createdAt!=="string"||c.createdAt.length>40||typeof c.id!=="string"||c.id.length>128)throw Error();
    return c as {threadId:string;createdAt:string;id:string};
  }catch{throw badRequest("Invalid run cursor");}
}
export function listTrajectoryRuns(userId:number,threadId:string,limit=20,next?:string):TrajectoryRunPage {
  ownedThread(userId,threadId);
  const n=boundedLimit(limit),c=cursorFromString(next,threadId);
  // Query only display metadata, never entire runtimeInput or goal JSON.
  const rows=getDb().select({id:agentRuns.id,threadId:agentRuns.threadId,assistantMessageId:agentRuns.assistantMessageId,
    status:agentRuns.status,createdAt:agentRuns.createdAt,updatedAt:agentRuns.updatedAt}).from(agentRuns)
    .where(and(eq(agentRuns.userId,userId),eq(agentRuns.threadId,threadId),c?or(lt(agentRuns.createdAt,c.createdAt),
      and(eq(agentRuns.createdAt,c.createdAt),lt(agentRuns.id,c.id))):undefined))
    .orderBy(desc(agentRuns.createdAt),desc(agentRuns.id)).limit(n+1).all();
  const page=rows.slice(0,n),last=page.at(-1);
  return {threadId,runs:page.flatMap(r=>r.assistantMessageId&&messageMatches(threadId,r.id,r.assistantMessageId)?
    [{threadId,runId:r.id,assistantMessageId:r.assistantMessageId,status:r.status,createdAt:r.createdAt,updatedAt:r.updatedAt}]:[]),
    next:rows.length>n&&last?Buffer.from(JSON.stringify({threadId,createdAt:last.createdAt,id:last.id})).toString("base64url"):undefined};
}

/** No read may start or recover a Run. Live queries borrow the actual Session.
 * During driver admission return explicit unavailable; never race a second open. */
async function withSource<T>(scope:Scope,fn:(source:Source,run:AgentRun,kind:"live"|"history")=>Promise<T>):Promise<T>{
  const run=ownedRun(scope);
  const live=activeTrajectorySource(run);
  if(live===null)throw unavailable();
  let result:T;
  if(live){
    result=await fn(live,run,"live");
  }else{
    let reader:Awaited<ReturnType<typeof openTrajectoryReader>>;
    try{reader=await openTrajectoryReader(durableChatStorageRoot(),{userId:run.userId,runId:run.id});}catch{throw unavailable();}
    try{checkBinding(scope,run);result=await fn(reader,run,"history");}
    finally{await reader.close();}
  }
  checkBinding(scope,run);
  return result;
}
async function ownedConversation(tx:Tx,runId:string,id:number){
  if(!Number.isSafeInteger(id)||id<1)throw badRequest("Invalid conversation identity");
  if(!await tx.submissionByRequest(ROOT_CONVERSATION_ID,runId))throw unavailable();
  const conversation=await tx.conversation(id as ConversationId);
  if(!conversation)throw notFound("Conversation not found");
  // A child's owner must be in the same native Run tree. No forked history
  // or unrelated root; cap depth instead of following corrupt cycles forever.
  let c=conversation;
  const seen=new Set<number>();
  while(c.id!==ROOT_CONVERSATION_ID){
    if(seen.size>=16||seen.has(c.id)||c.parent||!c.owner)throw notFound("Conversation not found");
    seen.add(c.id);
    const t=await tx.task(c.owner.taskId);
    if(!t||t.conversationId!==c.owner.conversationId)throw notFound("Conversation not found");
    const parent=await tx.conversation(c.owner.conversationId);
    if(!parent)throw notFound("Conversation not found");
    c=parent;
  }
  if(c.parent||c.owner)throw notFound("Conversation not found");
  return conversation;
}

export async function trajectoryPage(scope:Scope,conversationId:number=ROOT_CONVERSATION_ID,limit=20,after?:number):Promise<TrajectoryPage>{
  const n=boundedLimit(limit);
  if(after!==undefined&&(!Number.isSafeInteger(after)||after<0))throw badRequest("Invalid trajectory cursor");
  return withSource(scope,async({harness,context},run,source)=>{
    const data=await harness.commit(async tx=>{
      const conversation=await ownedConversation(tx,run.id,conversationId);
      // Native IDs share an allocator. Use the SDK's ascending cursor in each
      // lane; merge bounded windows before filtering internal bookkeeping.
      const cursor:Cursor|undefined=after===undefined?undefined:{after,order:"ascending"};
      const [entries,tasks,children]=await Promise.all([
        tx.scanEntries({conversationId:conversation.id,order:"ascending"},n+1,cursor),
        tx.scanTasks({conversationId:conversation.id,order:"ascending"},n+1,cursor),
        tx.scanConversations({ownerConversationId:conversation.id,order:"ascending"},n+1,cursor)
      ]);
      const records:NativeRecord[]=[...entries.items.map(value=>({kind:"entry" as const,value})),
        ...tasks.items.map(value=>({kind:"task" as const,value})),...children.items.map(value=>({kind:"conversation" as const,value}))];
      records.sort((a,b)=>a.value.id-b.value.id);
      const selected=records.slice(0,n);
      const rows=[];
      for(const record of selected){const row=await projectTrajectory(tx,conversation,record);if(row)rows.push(row);}
      return {rows,nextAfter:records.length>n?selected.at(-1)?.value.id:undefined};
    },context);
    const usage=await harness.snapshot(UsageDoc,conversationId as ConversationId,context);
    // Cumulative reported usage only; do not interpret absent/zero as free.
    let reported=0;
    if(usage)for(const v of [...Object.values(usage.models),...Object.values(usage.tools)]){
      if(typeof v.totalTokens==="number"&&Number.isFinite(v.totalTokens)&&v.totalTokens>0)reported+=v.totalTokens;
    }
    return {...binding(run),source,conversationId,...data,reportedUsageTokens:reported>0&&Number.isFinite(reported)?reported:null,usageCoverage:"reported_only"};
  });
}

export async function readTrajectoryDetail(scope:Scope,conversationId:number,rowId:string):Promise<TrajectoryDetail>{
  const match=/^(model|generation|tool|receipt|child):([1-9][0-9]*)$/.exec(rowId);
  if(!match||!Number.isSafeInteger(Number(match[2])))throw badRequest("Invalid trajectory row");
  const id=Number(match[2]);
  return withSource(scope,async({harness,context},run)=>{
    const detail=await harness.commit(async tx=>{
      const conversation=await ownedConversation(tx,run.id,conversationId);
      let record:NativeRecord|undefined;
      if(match[1]==="child"){
        const value=await tx.conversation(id as ConversationId);
        if(value)record={kind:"conversation",value};
      }else if(match[1]==="tool"||match[1]==="generation"){
        const value=await tx.task(id as TaskId);
        if(value)record={kind:"task",value};
      }else{
        const value=await tx.entry(id as EntryId);
        if(value)record={kind:"entry",value};
      }
      if(!record)throw notFound("Trajectory row not found");
      const result=await trajectoryDetail(tx,conversation,record);
      if(!result||result.row.id!==rowId)throw notFound("Trajectory row not found");
      return result;
    },context);
    return {...binding(run),...detail};
  });
}

/** Signals invalidate bounded queries; they are not an extra event ledger.
 * Attach before ready, coalesce commits outside the native callback. Every
 * signal carries immutable Run/message/thread identity plus stream identity. */
export function observeTrajectory(scope:Scope):Readable{
  const run=ownedRun(scope),live=activeTrajectorySource(run);
  const stream=new Readable({read(){}});
  const streamId=randomUUID(),base={...binding(run),streamId};
  let observer:CommitObservation|undefined,scheduled:ReturnType<typeof setImmediate>|undefined;
  let latest:number|undefined,closed=false;
  const detach=()=>{
    observer?.detach();observer=undefined;
    if(scheduled!==undefined)clearImmediate(scheduled);
    scheduled=undefined;
  };
  const send=(kind:TrajectorySignal["kind"],seq?:number)=>{
    if(stream.destroyed||closed)return;
    try{checkBinding(scope,run);}catch{stream.destroy();detach();return;}
    if(stream.readableLength>16384){stream.destroy();detach();return;}
    const signal:TrajectorySignal={...base,kind,...(seq===undefined?{}:{seq})};
    stream.push("data: "+JSON.stringify(signal)+"\n\n");
  };
  const finish=()=>{
    if(closed||stream.destroyed)return;
    send("closed",latest);closed=true;detach();stream.push(null);
  };
  stream.once("close",()=>{closed=true;detach();});
  if(!live){send("ready");finish();return stream;}
  observer=live.harness.observeCommits({
    advance(p){
      latest=p.seq;
      if(scheduled===undefined)scheduled=setImmediate(()=>{scheduled=undefined;send("changed",latest);});
    },
    end(){if(scheduled!==undefined)clearImmediate(scheduled);scheduled=setImmediate(finish);}
  });
  send("ready");
  return stream;
}
