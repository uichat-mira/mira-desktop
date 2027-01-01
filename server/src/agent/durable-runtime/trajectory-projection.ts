import { AssistantEntry, ToolResultEntry, type EntryRecord, type TaskRecord, type Tx, type ConversationRecord, type EntryId, type TaskId, type ToolTaskInput } from "@earendil-works/pi-durable";
import type { ToolCall } from "pi-ai-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import type { TrajectoryRow, TrajectoryContent } from "@ui-chat-mira/core/trajectory";
import { publicText, publicTool, safeCall, toolStatus } from "./public-events";

type NativeTask=TaskRecord<JsonValue,JsonValue,JsonValue>;
type NativeRecord={kind:"entry";value:EntryRecord}|{kind:"task";value:NativeTask}|{kind:"conversation";value:ConversationRecord};
export type {NativeRecord};
const safeNumber=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)&&value>=0?value:undefined;
const code=(value:unknown)=>typeof value==="string"&&/^[a-zA-Z0-9_.:/-]{1,160}$/.test(value)&&!/(?:sk-|gh[pousr]_)/i.test(value)?value:undefined;
const PREVIEW_LIMIT=4096;
function bounded(value:string):TrajectoryContent {
  return {state:"available",preview:value.slice(0,PREVIEW_LIMIT),...(value.length>PREVIEW_LIMIT?{truncated:true}:{})};
}
const absent=():TrajectoryContent=>({state:"not_recorded"});
/** The local owner is inspecting their own recorded tool call. Preserve its
 * content, independently of tool origin/name. Do not infer sensitivity or
 * rewrite arguments. Only the response size is bounded. */
export function trajectoryArguments(args:unknown):TrajectoryContent {
  if(args===undefined)return absent();
  const json=JSON.stringify(args,null,2);
  return json===undefined?absent():bounded(json);
}
export function trajectoryResult(entry:EntryRecord|undefined):TrajectoryContent {
  if(!entry||!ToolResultEntry.is(entry))return absent();
  const m=entry.model?.find(m=>m.role==="toolResult");
  if(!m)return absent();
  // The recorded model-facing result includes any rendered error text.
  // Do not expose separate private runtime metadata or inline binary bytes.
  let preview="",truncated=false,omittedNonTextBlocks=0,textBlocks=0;
  for(const block of m.content){
    if(block.type!=="text"){omittedNonTextBlocks++;continue;}
    const separator=textBlocks++?"\n":"";
    const remaining=PREVIEW_LIMIT-preview.length;
    if(separator.length+block.text.length>remaining)truncated=true;
    preview+=(separator+block.text.slice(0,remaining)).slice(0,remaining);
  }
  return {state:textBlocks||!omittedNonTextBlocks?"available":"non_text",...(textBlocks||!omittedNonTextBlocks?{preview}:{}),
    ...(truncated?{truncated:true}:{}),...(omittedNonTextBlocks?{omittedNonTextBlocks}:{})};
}
function identity(conversation:ConversationRecord){
  return {conversationId:conversation.id,...(conversation.owner?{parentConversationId:conversation.owner.conversationId,parentTaskId:conversation.owner.taskId}:{})};
}
const times=(t:NativeTask)=>{
  const startedAt=safeNumber(t.startedAt),endedAt=safeNumber(t.endedAt);
  return {startedAt,endedAt,taskWallMs:startedAt!==undefined&&endedAt!==undefined&&endedAt>=startedAt?endedAt-startedAt:undefined};
};
async function findToolCall(tx:Tx,t:NativeTask){
  const input=t.input as unknown as ToolTaskInput;
  if(input?.kind==="nested")return input.call;
  if(input?.kind!=="model")return undefined;
  const entry=await tx.entry(input.assistant);
  if(!entry||entry.conversationId!==t.conversationId||!AssistantEntry.is(entry))return undefined;
  return entry.model?.flatMap(m=>m.role==="assistant"?m.content:[]).find((c):c is ToolCall=>c.type==="toolCall"&&c.id===input.callId);
}
async function taskResult(tx:Tx,t:NativeTask) {
  const result=t.state.outcome?.result as {entryId?:EntryId}|undefined;
  if(result?.entryId===undefined)return undefined;
  const e=await tx.entry(result.entryId);
  return e&&e.conversationId===t.conversationId&&e.byTaskId===t.id&&ToolResultEntry.is(e)?e:undefined;
}
const allowedDiagnosticCodes=new Set(["aborted","interrupted","restart_limit","blocked","invalid_arguments","invalid_park","tool_unavailable","tool_error","invalid_structured_output","truncated","output_truncated","timeout"]);
function diagnosticCodes(e:EntryRecord|undefined) {
  return e&&ToolResultEntry.is(e)?e.data.diagnostics.slice(0,12).map(d=>d.code&&allowedDiagnosticCodes.has(d.code)?d.code:"other"):undefined;
}
function receiptStatus(e:EntryRecord) {
  if(!ToolResultEntry.is(e))return "unknown";
  const m=e.model?.find(m=>m.role==="toolResult");
  if(!m)return "unknown";
  if(e.data.diagnostics.some(d=>d.code==="interrupted"||d.code==="restart_limit"||d.code==="aborted")||
    (m.details as {status?:string}|undefined)?.status==="uncertain")return "uncertain";
  return m.isError?"failed":"completed";
}
async function toolFacts(tx: Tx, task: NativeTask) {
  return { call: await findToolCall(tx, task), result: await taskResult(tx, task) };
}

type ToolFacts = Awaited<ReturnType<typeof toolFacts>>;

export async function projectTrajectory(tx:Tx,conversation:ConversationRecord,record:NativeRecord, facts?:ToolFacts):Promise<TrajectoryRow|undefined>{
  const v=record.value;
  const base={...identity(conversation),order:v.id};
  if(record.kind==="conversation"){
    const c=record.value;
    if(!c.owner||c.parent||c.owner.conversationId!==conversation.id)return;
    const t=await tx.task(c.owner.taskId);
    if(!t||t.conversationId!==conversation.id)return;
    const r=await taskResult(tx,t);
    return {...identity(c),id:"child:"+c.id,order:c.id,kind:"child",taskId:t.id,status:r?receiptStatus(r):toolStatus(t),...times(t)};
  }
  if(record.kind==="task"){
    const t=record.value;
    if(t.conversationId!==conversation.id)return;
    if(t.kind==="pi.generation")return {...base,id:"generation:"+t.id,kind:"generation",taskId:t.id,status:t.state.outcome?.status??t.state.status,...times(t)};
    if(t.kind!=="pi.tool")return;
    const {call,result:r}=facts??await toolFacts(tx,t);
    const input=t.input as unknown as ToolTaskInput;
    return {...base,id:"tool:"+t.id,kind:"tool",taskId:t.id,assistantEntryId:input.kind==="model"?input.assistant:undefined,
      callId:call?safeCall(call.id):undefined,toolId:call?publicTool(call.name):"unavailable_tool",nativeTool:call?code(call.name):undefined,status:r?receiptStatus(r):toolStatus(t),
      resultEntryId:r?.id,diagnosticCodes:diagnosticCodes(r),...times(t)};
  }
  const e=record.value;
  if(e.conversationId!==conversation.id)return;
  if(AssistantEntry.is(e)){
    const m=e.model?.find(m=>m.role==="assistant");
    if(!m)return;
    // Only the root's already-public ordinary assistant text is visible.
    // Child prompts/reports, private system/history entries and thinking are not.
    const tooLarge=m.content.some(b=>b.type==="text"&&b.text.length>128*1024)||
      m.content.reduce((sum,b)=>sum+(b.type==="text"?b.text.length:0),0)>128*1024;
    const blocks=conversation.owner||tooLarge?[]:publicText(m,true);
    const text=blocks.map(b=>b.text).join("\n");
    const tokens=safeNumber(m.usage?.totalTokens);
    return {...base,id:"model:"+e.id,kind:"model",entryId:e.id,taskId:e.byTaskId,
      provider:code(m.provider),model:code(m.model),status:code(m.stopReason)??"unknown",
      reportedTokens:tokens&&tokens>0&&m.stopReason!=="aborted"&&m.stopReason!=="error"?tokens:null,
      ...(text?{textPreview:text.slice(0,512),textTruncated:text.length>512,chatTextIds:blocks.slice(0,32).map(b=>"entry:"+e.id+":"+b.block)}:tooLarge&&!conversation.owner?{textTruncated:true}:{})};
  }
  if(ToolResultEntry.is(e)){
    const m=e.model?.find(m=>m.role==="toolResult");
    if(!m)return;
    return {...base,id:"receipt:"+e.id,kind:"receipt",entryId:e.id,taskId:e.byTaskId,toolId:publicTool(m.toolName),nativeTool:code(m.toolName),
      callId:safeCall(m.toolCallId),status:receiptStatus(e),diagnosticCodes:diagnosticCodes(e)};
  }
}
export async function trajectoryDetail(tx:Tx,conversation:ConversationRecord,record:NativeRecord){
  // Share the exact records within this transaction; never cache across reads.
  const facts = record.kind==="task" && record.value.kind==="pi.tool" &&
    record.value.conversationId===conversation.id ? await toolFacts(tx,record.value) : undefined;
  const row=await projectTrajectory(tx,conversation,record,facts);
  if(!row)return undefined;
  let args:TrajectoryContent=absent(),result:TrajectoryContent=absent();
  if(record.kind==="task"&&record.value.kind==="pi.tool"){
    if(facts?.call)args=trajectoryArguments(facts.call.arguments);
    result=trajectoryResult(facts?.result);
  }else if(record.kind==="entry"&&ToolResultEntry.is(record.value)){
    const t=record.value.byTaskId?await tx.task(record.value.byTaskId as TaskId):undefined;
    result=trajectoryResult(record.value);
    if(t?.conversationId===conversation.id&&t.kind==="pi.tool"){
      const call=await findToolCall(tx,t);
      if(call)args=trajectoryArguments(call.arguments);
    }
  }
  return {row,arguments:args,result};
}
