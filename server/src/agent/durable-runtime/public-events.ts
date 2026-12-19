import { isDocumentSource } from "@ui-chat-mira/core/durable-events";
import { createHash, randomUUID } from "node:crypto";
import {
  AssistantEntry, ToolResultEntry, LiveDoc, type LiveState, type Harness,
  type ConversationId, type ConversationRecord, type TaskRecord, type EntryRecord,
  type CommitPublication, type Cursor, type SubmissionRecord,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage } from "pi-ai-durable";
import { ThinkTagFilter } from "@/services/provider-proxy.service/stream-normalizer";
import { redactSensitiveValue } from "@/tools/core/redaction";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import { listToolDefinitions, getToolImplementation } from "@/harness/registry";

type NativeTask=TaskRecord<JsonValue,JsonValue,JsonValue>;
import type { PublicRunOwner, PublicActivityIdentity as Identity, PublicToolStatus as ToolStatus, PublicActivity, PublicOperation, DurablePublicFrame, DurablePublicSink } from "@ui-chat-mira/core/durable-events";
export type { PublicRunOwner, PublicActivity, PublicOperation, DurablePublicFrame, DurablePublicSink } from "@ui-chat-mira/core/durable-events";
export const toolStatus=(task:NativeTask):ToolStatus=>{
  const s=task.state;
  if(s.status==="terminal"||s.status==="completing"){
    return s.outcome.status==="completed"?"completed":s.outcome.status==="aborted"?"cancelled":"failed";
  }
  if(task.abortRequested)return "cancelled";
  if(s.status==="sleeping"&&s.signals?.some(k=>k.signal==="mira.main.approval"))return "approval_wait";
  if("wake" in s&&s.wake?.reason==="signal"&&s.wake.signal==="mira.main.approval"&&
    (s.checkpoint as {phase?:string}).phase==="call")return "approval_resumed";
  if(s.status==="sleeping"||s.status==="waiting")return "waiting";
  return (s.checkpoint as {phase?:string}).phase==="execute"?"running":"requested";
};
export const safeCall=(call:string)=>createHash("sha256").update(call).digest("hex");
export const publicTool=(name:string)=>{
  if(name==="delegate_task"||name==="tool_search"||getToolImplementation(name))return name;
  const matches=listToolDefinitions().filter(d=>d.source==="external"&&d.id.startsWith("mcp:")&&externalMcpModelName(d.id)===name);
  return matches.length===1?matches[0]!.id:"unavailable_tool";
};
export function publicText(message:Pick<AssistantMessage,"content">,committed:boolean){
  // Treat only ordinary provider text as public. Never forward thinking,
  // signatures, tool args, tool output, diagnostics, or arbitrary summary.
  const filter=new ThinkTagFilter();
  const blocks:{block:number;text:string}[]=[];
  for(const [block,c] of message.content.entries()){
    if(c.type!=="text")continue;
    const text=filter.push(c.text).join("");
    if(text)blocks.push({block,text});
  }
  // Do not flush incomplete tags. Redact over the combined text so split
  // credential labels/values cannot evade the existing MCP redactor.
  // Collapse adjacent ordinary text into one stable public block; native
  // content indices are retained for single-block messages.
  const joined=blocks.map(b=>b.text).join("");
  // A trailing fragment can become a credential prefix in the next native
  // revision. Hold the unfinished lexical fragment BEFORE sanitizing. The
  // committed Entry will release ordinary trailing prose. Never rely on
  // retroactive redaction of text already sent to a client.
  let end = joined.length;
  if (!committed) {
    while (end > 0) {
      const code = joined.charCodeAt(end - 1);
      if (code < 0x21 || code > 0x7e) break;
      end--;
    }
  }
  const publishable = joined.slice(0, end);
  const text=String(redactSensitiveValue(publishable
    .replace(/(["']?(?:api[-_]?key|authorization|password|secret|access[-_]?token|refresh[-_]?token)["']?\s*:\s*)["'][^"']*(?:["']|$)/giu,"$1[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/giu,"Bearer [REDACTED]")
    .replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+)\b/gu,"[REDACTED]")));
  // Redaction can cross content-block boundaries. Coalesce only in that
  // case rather than expose one half of a secret in a different block.
  if(text!==publishable)return text?[{block:blocks[0].block,text}]:[];
  let remaining=publishable.length;
  return blocks.flatMap(b=>{
    const safe=b.text.slice(0,remaining);
    remaining=Math.max(0,remaining-b.text.length);
    return safe?[{block:b.block,text:safe}]:[];
  });
}

/** Pure, run-local projection. Only indexes needed for identity correlation
 * are retained; native records remain the authority. No persistence here. */
export function createPublicProjection(root:ConversationId,requestId:string){
  const conversations=new Map<number,ConversationRecord>();
  const entries=new Map<number,EntryRecord>();
  const tasks=new Map<number,NativeTask>();
  const toolResults=new Map<number,EntryRecord>();
  const partials=new Map<number,string[]>();
  const visible=new Map<string,PublicActivity>();
  let lastSeq=-1;
  const owns=(id:number,seen=new Set<number>()):boolean=>{
    if(id===root)return true;
    if(seen.has(id))return false;seen.add(id);
    const c=conversations.get(id);const owner=c?.owner;
    return Boolean(c&&!c.parent&&owner&&tasks.get(owner.taskId)?.conversationId===owner.conversationId&&owns(owner.conversationId,seen));
  };
  const identity=(id:string,conversationId:number):Identity=>{
    const owner=conversations.get(conversationId)?.owner;
    return {id,conversationId,...(owner?{parentConversationId:owner.conversationId,parentTaskId:owner.taskId}:{})};
  };
  const upsert=(item:PublicActivity,ops:PublicOperation[])=>{
    if(JSON.stringify(visible.get(item.id))===JSON.stringify(item))return;
    visible.set(item.id,item);ops.push({op:"upsert",item});
  };
  const removePartials=(id:number,ops:PublicOperation[],except:string[]=[])=>{
    for(const old of partials.get(id)??[])if(!except.includes(old)&&visible.delete(old))ops.push({op:"remove",id:old});
    partials.set(id,except);
  };
  function emitEntry(e:EntryRecord,ops:PublicOperation[]){
    if(!owns(e.conversationId))return;
    if(AssistantEntry.is(e)&&e.conversationId===root){
      removePartials(e.conversationId,ops);
      const m=e.model?.find(m=>m.role==="assistant");
      if(!m)return;
      for(const b of publicText(m,true))upsert({...identity("entry:"+e.id+":"+b.block,e.conversationId),
        kind:"text",entryId:e.id,taskId:e.byTaskId,block:b.block,text:b.text,committed:true,
        ...(m.stopReason==="aborted"||m.stopReason==="error"||m.stopReason==="length"?{interrupted:true}:{})},ops);
    }
    if(ToolResultEntry.is(e)&&e.byTaskId)emitTask(tasks.get(e.byTaskId),ops);
  }
  function emitTask(t:NativeTask|undefined,ops:PublicOperation[]){
    if(!t||t.kind!=="pi.tool"||!owns(t.conversationId))return;
    const input=t.input as {kind?:string;assistant?:number;callId?:string;call?:{id:string;name:string}};
    const e=input.assistant!==undefined?entries.get(input.assistant):undefined;
    if(e&&e.conversationId!==t.conversationId)return;
    const call=input.kind==="model"?e?.model?.flatMap(m=>m.role==="assistant"?m.content:[]).find(c=>c.type==="toolCall"&&c.id===input.callId):input.kind==="nested"?input.call:undefined;
    if(!call||!("name" in call))return;
    const result=toolResults.get(t.id);
    const m=result?.model?.find(m=>m.role==="toolResult");
    let status=toolStatus(t);
    if(result&&ToolResultEntry.is(result)&&m){
      const codes=result.data.diagnostics.map(d=>d.code);
      status=codes.some(c=>c==="interrupted"||c==="restart_limit"||c==="aborted")||(m.details as {status?:string}|undefined)?.status==="uncertain"?"uncertain":m.isError?"failed":"completed";
    }
    const locations = (m?.details as {sources?:unknown} | undefined)?.sources;
    const sources = status === "completed" && Array.isArray(locations) &&
      locations.length <= 20 && locations.every(isDocumentSource) ? locations : undefined;
    upsert({...identity("tool:"+t.id,t.conversationId),kind:"tool",taskId:t.id,
      ...(sources?.length ? {sources} : {}),
      assistantEntryId:input.assistant,callId:safeCall(call.id),toolId:publicTool(call.name),status,entryId:result?.id},ops);
  }
  function emitChild(c:ConversationRecord,ops:PublicOperation[]){
    if(c.id===root||!c.owner||!owns(c.id))return;
    const owner=tasks.get(c.owner.taskId);
    const status=owner?.state.status==="terminal"||owner?.state.status==="completing"
      ? owner.state.outcome.status==="completed"?(toolResults.get(owner.id)?.model?.some(m=>m.role==="toolResult"&&m.isError)?"failed":"completed")
        : owner.state.outcome.status==="aborted"?"cancelled":"failed":"started";
    upsert({...identity("child:"+c.id,c.id),kind:"child",taskId:c.owner.taskId,status},ops);
  }
  function emitLive(id:number,live:Readonly<LiveState>,ops:PublicOperation[]){
    if(id!==root)return;
    const m=live.generation?.message;
    const taskId=live.run?.taskId,attempt=live.generation?.attempt;
    const items:PublicActivity[]=m&&taskId&&attempt?publicText(m as AssistantMessage,false).map(b=>({
      ...identity("partial:"+id+":"+taskId+":"+attempt+":"+b.block,id),kind:"text",taskId,attempt,block:b.block,text:b.text,committed:false
    })):[];
    if(live.generation&&taskId&&attempt)items.unshift({
      ...identity("generation:"+id+":"+taskId+":"+attempt,id),kind:"generation",taskId,attempt,
      status:live.generation.retry?"retrying":live.generation.deferred?"deferred":"generating",
    });
    removePartials(id,ops,items.map(i=>i.id));
    for(const item of items)upsert(item,ops);
  }
  function emitSubmission(s:SubmissionRecord,ops:PublicOperation[]){
    if(s.conversationId!==root||s.requestId!==requestId||s.type!=="input"||(s.status!=="done"&&s.status!=="unanswered"))return;
    const reason=s.status==="unanswered"?s.reason:undefined;
    upsert({...identity("settlement:"+s.id,root),kind:"native_settlement",submissionId:s.id,status:s.status,
      ...(s.status==="done"?{answerEntryId:s.answer}:{reason:reason==="aborted"||reason==="turn_limit"||reason==="model_error"||reason==="interrupted"?reason:"other"})},ops);
  }
  function index(c:ConversationRecord[],t:NativeTask[],e:EntryRecord[]){
    for(const v of c)conversations.set(v.id,v);
    for(const v of t)tasks.set(v.id,v);
    for(const v of e){
      if(AssistantEntry.is(v))entries.set(v.id,v);
      if(ToolResultEntry.is(v)&&v.byTaskId)toolResults.set(v.byTaskId,v);
    }
  }
  function snapshot(c:ConversationRecord[],t:NativeTask[],e:EntryRecord[],live:Readonly<LiveState>|undefined,s:SubmissionRecord|undefined){
    index(c,t,e);
    const ops:PublicOperation[]=[];
    // Native IDs give creation order, not historical timing of each update.
    const ordered=[...c.map(v=>({id:v.id,emit:()=>emitChild(v,ops)})),
      ...t.map(v=>({id:v.id,emit:()=>emitTask(v,ops)})),
      ...e.map(v=>({id:v.id,emit:()=>emitEntry(v,ops)}))].sort((a,b)=>a.id-b.id);
    for(const row of ordered)row.emit();
    if(live)emitLive(root,live,ops);
    if(s)emitSubmission(s,ops);
    return [...visible.values()];
  }
  function advance(p:CommitPublication){
    if(p.seq<=lastSeq)return undefined;
    lastSeq=p.seq;
    const c=p.changes.flatMap(x=>x.type==="conversation"?[x.value]:[]);
    const t=p.changes.flatMap(x=>x.type==="task"?[x.value]:[]);
    const e=p.changes.flatMap(x=>x.type==="entry"?[x.value]:[]).sort((a,b)=>a.id-b.id);
    index(c,t,e);
    const ops:PublicOperation[]=[];
    // Pi does not order mutations *within* a transaction. Public text is
    // presented before calls it requested; ownership and receipts follow.
    for(const v of e)emitEntry(v,ops);
    for(const v of t.sort((a,b)=>a.id-b.id))emitTask(v,ops);
    for(const v of c)emitChild(v,ops);
    for(const v of conversations.values())if(v.owner&&t.some(x=>x.id===v.owner!.taskId))emitChild(v,ops);
    for(const x of p.changes)if(x.type==="submission")emitSubmission(x.value,ops);
    return ops.length?ops:undefined;
  }
  function advanceLive(live:Readonly<LiveState>){
    const ops:PublicOperation[]=[];
    emitLive(root,live,ops);
    return ops.length?ops:undefined;
  }
  // One isolated native session owns this run. Generation tasks are
  // conversation-owned and can hand over to a successor. Use their wall
  // span, never sum overlapping Child/tool spans or estimate from text.
  function elapsedMs(){
    const generations=[...tasks.values()].filter(t=>t.conversationId===root&&t.kind==="pi.generation"&&!t.owner&&!t.background);
    if(!generations.length)return undefined;
    let start=Infinity,end=0;
    for(const t of generations){
      const a=t.startedAt,b=t.endedAt;
      if(t.state.status!=="terminal"||a===undefined||b===undefined||!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b<a)return undefined;
      start=Math.min(start,a);end=Math.max(end,b);
    }
    return end-start;
  }
  return {snapshot,advance,advanceLive,elapsedMs};
}

async function scan<T>(fetch:(cursor?:Cursor)=>Promise<{items:readonly T[];next?:Cursor}>){
  const rows:T[]=[];let cursor:Cursor|undefined;
  do{const page=await fetch(cursor);rows.push(...page.items);cursor=page.next;}while(cursor!==undefined);
  return rows;
}
/** Called only on a verified, single-driver Session before enabling scheduling.
 * The consumer never receives raw commits or any credential-bearing objects.
 * A sink exception detaches presentation only; it cannot stop execution. */
export async function openPublicEvents(harness:Harness,root:ConversationId,ctx:Context,owner:PublicRunOwner,sink:DurablePublicSink){
  const projector=createPublicProjection(root,owner.runId);
  const streamId=randomUUID();
  const identity={...owner,version:1 as const,streamId};
  let broken=false,finished=false;
  const send=(frame:Omit<Extract<DurablePublicFrame,{kind:"snapshot"}>,keyof typeof identity>|Omit<Extract<DurablePublicFrame,{kind:"commit"}>,keyof typeof identity>|Omit<Extract<DurablePublicFrame,{kind:"live"}>,keyof typeof identity>|Omit<Extract<DurablePublicFrame,{kind:"terminal"}>,keyof typeof identity>|{kind:"disconnected"})=>{
    if(broken)return;
    try{sink({...identity,...frame} as DurablePublicFrame);}catch{broken=true;}
  };
  const initial=await harness.commit(async tx=>{
    const c=await scan(cursor=>tx.scanConversations({},128,cursor));
    const t=await scan(cursor=>tx.scanTasks({},128,cursor));
    const e:EntryRecord[]=[];
    for(const v of c)e.push(...await scan(cursor=>tx.scanEntries({conversationId:v.id,order:"ascending"},128,cursor)));
    return {c,t,e,s:await tx.submissionByRequest(root,owner.runId)};
  },ctx);
  const live=await harness.snapshot(LiveDoc,root,ctx);
  send({kind:"snapshot",items:projector.snapshot(initial.c,initial.t,initial.e,live,initial.s)});
  const observation=harness.observeCommits({
    advance(p){if(broken||finished)return;try{const operations=projector.advance(p);if(operations)send({kind:"commit",seq:p.seq,operations});}
      catch{send({kind:"disconnected"});broken=true;}},
    end(){if(!finished&&!broken){send({kind:"disconnected"});broken=true;}},
  });
  // Pi's native document observer sees deferred memory commits immediately.
  // Stored observers still own Entry/tool ordering and native sequence numbers.
  // Queue behind the stored callback of the same commit (Pi publishes that
  // callback first); never replay persisted versions of LiveDoc.
  const publishLive=(value:Readonly<LiveState>)=>{
    if(broken||finished)return;
    try{const operations=projector.advanceLive(value);if(operations)send({kind:"live",operations});}
    catch{send({kind:"disconnected"});broken=true;}
  };
  let advanced=false;
  const liveObservation=await harness.observeDoc(LiveDoc,root,{
    advance(call){
      if(call.kind!=="value")return;
      advanced=true;
      queueMicrotask(()=>publishLive(call.value));
    },
    end(){if(!finished&&!broken){send({kind:"disconnected"});broken=true;}},
  },ctx).catch(error=>{observation.detach();throw error;});
  if(!liveObservation){observation.detach();throw Error("Native LiveDoc unavailable");}
  if(!advanced)publishLive(liveObservation.value);
  return {
    terminal(item:Omit<Extract<PublicActivity,{kind:"run_outcome"}>,keyof Identity>){
      if(finished)return;
      finished=true;
      const elapsedMs=projector.elapsedMs();
      send({kind:"terminal",item:{id:"outcome:"+owner.runId,conversationId:root,...item,...(elapsedMs!==undefined?{elapsedMs}:{})}});
      liveObservation.detach();observation.detach();
    },
    close(){liveObservation.detach();observation.detach();if(!finished&&!broken){send({kind:"disconnected"});finished=true;}},
  };
}
