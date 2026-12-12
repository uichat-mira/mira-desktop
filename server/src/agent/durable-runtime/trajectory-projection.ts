import { AssistantEntry, ToolResultEntry, type EntryRecord, type TaskRecord, type Tx, type ConversationRecord, type EntryId, type TaskId, type ToolTaskInput } from "@earendil-works/pi-durable";
import type { ToolCall } from "pi-ai-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import type { TrajectoryRow, TrajectoryContent } from "@ui-chat-mira/core/trajectory";
import { publicText, publicTool, safeCall, toolStatus } from "./public-events";
import { redactSensitiveValue } from "@/tools/core/redaction";

type NativeTask=TaskRecord<JsonValue,JsonValue,JsonValue>;
type NativeRecord={kind:"entry";value:EntryRecord}|{kind:"task";value:NativeTask}|{kind:"conversation";value:ConversationRecord};
export type {NativeRecord};
const safeNumber=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)&&value>=0?value:undefined;
const code=(value:unknown)=>typeof value==="string"&&/^[a-zA-Z0-9_.:/-]{1,160}$/.test(value)&&!/(?:sk-|gh[pousr]_)/i.test(value)?value:undefined;
const sensitivePath=/(?:^|[\\/])(?:\.env(?:\.|$)|\.ssh(?:[\\/]|$)|\.aws(?:[\\/]|$)|credentials?(?:[.\\/]|$)|secrets?(?:[.\\/]|$)|\.netrc|id_rsa|id_ed25519)|\.(?:pem|key|p12|pfx)$/i;
const previewTools=new Set(["read","list","glob","grep"]);
const inputKeys=new Set(["path","offset","limit","pattern","query","recursive","maxResults","maxDepth","caseSensitive","glob","count"]);
// A labelled credential may contain whitespace, quotes or multiple cookie
// values. Remove its entire line before truncation rather than guessing where
// the secret ends. This is conservative display redaction, not DLP.
const sensitiveLine=/^.*(?:authorization|bearer|cookie|api[-_ ]?key|password|passwd|secret|(?:access|refresh|auth)[-_ ]?token|credential)["']?\s*(?::|=|\s+Bearer\s+).*$/gimu;
function cleanText(value:string) {
  return String(redactSensitiveValue(value
    .replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gu,"[REDACTED]")
    .replace(sensitiveLine,"[REDACTED]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s,;]+/giu,"[REDACTED]")
    .replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/gu,"[REDACTED]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/giu,"$1[REDACTED]@")
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/giu,"[REDACTED]")
  ));
}
function bounded(value:string,limit=4096):TrajectoryContent {
  // Never expose a clipped prefix of a potentially split credential.
  if(value.length>128*1024)return {state:"withheld",truncated:true};
  const cleaned=cleanText(value);
  return {state:cleaned!==value?"redacted":"available",preview:cleaned.slice(0,limit),...(cleaned.length>limit?{truncated:true}:{})};
}
const absent=():TrajectoryContent=>({state:"not_recorded"});
const withheld=():TrajectoryContent=>({state:"withheld"});
function allowedPath(args:Record<string,unknown>) {
  return !Object.values(args).some(v=>typeof v==="string"&&(sensitivePath.test(v)||/^skill:/i.test(v)));
}
export function trajectoryArguments(tool:string,args:unknown):TrajectoryContent {
  if(!args||typeof args!=="object"||Array.isArray(args))return absent();
  const record=args as Record<string,unknown>;
  if(!allowedPath(record))return withheld();
  // Only named display-safe fields of known native tools. Arbitrary MCP,
  // terminal commands, write payloads, child instructions and headers are
  // not a public data contract.
  if(!previewTools.has(tool)&&!["write","edit","delete","move","apply_patch"].includes(tool))return withheld();
  const values:Record<string,string|number|boolean>={};
  let omitted=false;
  for(const [key,value] of Object.entries(record)){
    if(!inputKeys.has(key)||!(typeof value==="string"||typeof value==="boolean"||typeof value==="number")||
      (typeof value==="string"&&value.length>2048)){omitted=true;continue;}
    values[key]=typeof value==="string"?cleanText(value):value;
    if(typeof value==="string"&&values[key]!==value)omitted=true;
  }
  const result=bounded(JSON.stringify(values,null,2));
  return {...result,state:result.state==="withheld"?"withheld":omitted?"redacted":result.state};
}
export function trajectoryResult(tool:string,args:unknown,entry:EntryRecord|undefined):TrajectoryContent {
  if(!entry||!ToolResultEntry.is(entry))return absent();
  const m=entry.model?.find(m=>m.role==="toolResult");
  if(!m)return absent();
  if(!previewTools.has(tool)||!args||typeof args!=="object"||Array.isArray(args)||!allowedPath(args as Record<string,unknown>))return withheld();
  // Pi appends rendered private diagnostics as the final text block. Only
  // actual model-facing tool output is eligible; never details or image bytes.
  const content=entry.data.diagnostics.length?m.content.slice(0,-1):m.content;
  const text=content.flatMap(b=>b.type==="text"?[b.text]:[]);
  if(!text.length)return content.length?withheld():absent();
  const result=bounded(text.join("\n"));
  return {...result,state:result.state==="withheld"?"withheld":content.some(b=>b.type!=="text")?"redacted":result.state};
}
function identity(conversation:ConversationRecord){
  return {conversationId:conversation.id,...(conversation.owner?{parentConversationId:conversation.owner.conversationId,parentTaskId:conversation.owner.taskId}:{})};
}
const times=(t:NativeTask)=>{
  const startedAt=safeNumber(t.startedAt),endedAt=safeNumber(t.endedAt);
  return {startedAt,endedAt,taskWallMs:startedAt!==undefined&&endedAt!==undefined&&endedAt>=startedAt?endedAt-startedAt:undefined};
};
export async function findToolCall(tx:Tx,t:NativeTask){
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
export async function projectTrajectory(tx:Tx,conversation:ConversationRecord,record:NativeRecord):Promise<TrajectoryRow|undefined>{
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
    const call=await findToolCall(tx,t),r=await taskResult(tx,t);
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
    const text=cleanText(blocks.map(b=>b.text).join("\n"));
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
  const row=await projectTrajectory(tx,conversation,record);
  if(!row)return undefined;
  let args:TrajectoryContent=absent(),result:TrajectoryContent=absent();
  if(record.kind==="task"&&record.value.kind==="pi.tool"){
    const call=await findToolCall(tx,record.value);
    if(call){args=trajectoryArguments(call.name,call.arguments);result=trajectoryResult(call.name,call.arguments,await taskResult(tx,record.value));}
  }else if(record.kind==="entry"&&ToolResultEntry.is(record.value)){
    const t=record.value.byTaskId?await tx.task(record.value.byTaskId as TaskId):undefined;
    if(t?.conversationId===conversation.id&&t.kind==="pi.tool"){
      const call=await findToolCall(tx,t);
      if(call){args=trajectoryArguments(call.name,call.arguments);result=trajectoryResult(call.name,call.arguments,record.value);}
    }
  }
  return {row,arguments:args,result};
}
