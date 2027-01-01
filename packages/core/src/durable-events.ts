// Shared wire contract. No SDK, Node, transport or renderer dependencies.
export type PublicRunOwner=Readonly<{userId:number;runId:string;threadId:string}>;
export type PublicActivityIdentity={id:string;conversationId:number;parentConversationId?:number;parentTaskId?:number};
export type PublicToolStatus="requested"|"running"|"approval_wait"|"approval_resumed"|"waiting"|"completed"|"failed"|"cancelled"|"uncertain";
export type DocumentSource = { documentId: string; version: number; startOffset: number; endOffset: number };
export type PublicActivity=PublicActivityIdentity & (
  | {kind:"model_thinking";entryId?:number;taskId?:number;attempt?:number;text:string;committed:boolean}
  | {kind:"text";entryId?:number;taskId?:number;attempt?:number;block:number;text:string;committed:boolean;interrupted?:boolean}
  | {kind:"generation";taskId:number;attempt:number;status:"generating"|"retrying"|"deferred"}
  | {kind:"child";taskId:number;status:"started"|"completed"|"failed"|"cancelled"}
  | {kind:"tool";taskId:number;assistantEntryId?:number;callId:string;toolId:string;status:PublicToolStatus;entryId?:number;sources?:DocumentSource[]}
  | {kind:"native_settlement";submissionId:number;status:"done"|"unanswered";answerEntryId?:number;reason?:"aborted"|"turn_limit"|"model_error"|"interrupted"|"other"}
  | {kind:"run_outcome";status:"answered"|"unanswered"|"blocked"|"cancelled"|"budget_exhausted";answerEntryId?:number;effectsUncertain:boolean;reason?:"output_limit"|"turn_limit";elapsedMs?:number;outputTokens?:number;outputLimit?:number;contextReceipt?:ContextReceipt}
);
export type PublicOperation={op:"upsert";item:PublicActivity}|{op:"remove";id:string};
/** A new stream always begins with a replacement snapshot. Only commit frames
 * have Pi's persistent sequence; gaps between commits are normal. No history of
 * transient revisions is promised. Terminal is the host's governed outcome. */
export type DurablePublicFrame=PublicRunOwner & {version:1;streamId:string} & (
  | {kind:"snapshot";items:PublicActivity[]}
  | {kind:"commit";seq:number;operations:PublicOperation[]}
  | {kind:"live";operations:PublicOperation[]}
  | {kind:"terminal";item:Extract<PublicActivity,{kind:"run_outcome"}>}
  | {kind:"disconnected"}
);
export type DurablePublicSink=(frame:DurablePublicFrame)=>void;

export type PublicMessagePart =
  | {type:"text";id:string;text:string}
  | {type:"data";name:"durable-activity";value:Exclude<PublicActivity,{kind:"text"}>};

export type PublicMessageProjection = {
  owner:PublicRunOwner;
  streamId:string|null;
  seq:number;
  items:PublicActivity[];
  connection:"awaiting_snapshot"|"live"|"disconnected"|"terminal";
  retiredStreams:string[];
};

export const createPublicMessageProjection=(owner:PublicRunOwner):PublicMessageProjection=>({
  owner:{...owner},streamId:null,seq:-1,items:[],connection:"awaiting_snapshot",retiredStreams:[],
});

/** Only a new snapshot on a fresh connection replaces the view. A commit
 * may skip native sequence numbers because unrelated commits are omitted.
 * Late frames from detached streams cannot overwrite a newer snapshot.
 * This reducer is a presentation projection, not an execution ledger. */
export function reducePublicFrame(state:PublicMessageProjection,frame:DurablePublicFrame):PublicMessageProjection{
  if(frame.version!==1||frame.runId!==state.owner.runId||
    frame.threadId!==state.owner.threadId||frame.userId!==state.owner.userId)return state;
  if(state.connection==="terminal"||state.retiredStreams.includes(frame.streamId))return state;
  if(frame.kind==="snapshot"){
    if(state.connection==="live"||frame.streamId===state.streamId)return state;
    const items=[...new Map(frame.items.map(item=>[item.id,item])).values()];
    return {...state,streamId:frame.streamId,seq:-1,items,connection:"live",
      retiredStreams:state.streamId?[...state.retiredStreams,state.streamId]:state.retiredStreams};
  }
  if(state.connection!=="live"||state.streamId!==frame.streamId)return state;
  if(frame.kind==="disconnected")return detachPublicMessageProjection(state);
  if(frame.kind==="terminal")return {...state,items:[...state.items.filter(item=>item.kind!=="run_outcome"&&!isTransientActivity(item)),frame.item],connection:"terminal"};
  if(frame.kind==="commit"&&(!Number.isSafeInteger(frame.seq)||frame.seq<=state.seq))return state;
  if(frame.kind==="live"&&!frame.operations.every(isLiveOperation))return state;
  const items=new Map(state.items.map(item=>[item.id,item]));
  for(const operation of frame.operations){
    if(operation.op==="remove"){
      const existing=items.get(operation.id);
      if(frame.kind==="commit"||(existing&&isTransientActivity(existing)))items.delete(operation.id);
    }
    else {
      const existing=items.get(operation.item.id);
      if(frame.kind==="commit"||!existing||isTransientActivity(existing))items.set(operation.item.id,operation.item);
    }
  }
  return {...state,seq:frame.kind==="commit"?frame.seq:state.seq,items:[...items.values()]};
}

/** Local transport detach is not a native task cancellation. Retain the
 * last projection until a new owned snapshot replaces it. */
export function detachPublicMessageProjection(state:PublicMessageProjection):PublicMessageProjection{
  return state.connection==="live"?{...state,connection:"disconnected"}:state;
}

/** Existing canonical text/data parts, in native presentation order.
 * The durable-only variant omits temporary text from persisted history.
 * The backend still owns the actual message and its terminal status. */
export function publicMessageParts(state:PublicMessageProjection,committedOnly=false):PublicMessagePart[]{
  return state.items.flatMap<PublicMessagePart>(item=>committedOnly&&isTransientActivity(item)?[]:item.kind==="text"
    ? [{type:"text",id:item.id,text:item.text}]
    : [{type:"data",name:"durable-activity",value:item}]);
}

/** LiveDoc memory updates are ephemeral. They carry no stored sequence
 * and must never change committed history, tool receipts or run outcomes. */
function isTransientActivity(item:PublicActivity){
  return item.kind==="generation"||((item.kind==="text"||item.kind==="model_thinking")&&!item.committed);
}
function isLiveOperation(operation:unknown):operation is PublicOperation{
  if(!record(operation))return false;
  if(operation.op==="remove")return exact(operation,["op","id"])&&string(operation.id)&&
    /^(?:thinking:\d+:\d+:\d+|partial:\d+:\d+:\d+:\d+|generation:\d+:\d+:\d+)$/.test(operation.id);
  if(operation.op!=="upsert"||!exact(operation,["op","item"])||!isPublicActivity(operation.item))return false;
  const item=operation.item;
  if(item.parentConversationId!==undefined||item.parentTaskId!==undefined)return false;
  if(item.kind==="generation")return item.id===`generation:${item.conversationId}:${item.taskId}:${item.attempt}`;
  if(item.kind==="model_thinking")return !item.committed && item.entryId===undefined && item.id===`thinking:${item.conversationId}:${item.taskId}:${item.attempt}`;
  return item.kind==="text"&&!item.committed&&item.entryId===undefined&&item.interrupted===undefined&&
    item.id===`partial:${item.conversationId}:${item.taskId}:${item.attempt}:${item.block}`;
}

const record = (value:unknown):value is Record<string,unknown> =>
  Boolean(value && typeof value==="object" && !Array.isArray(value));
const string = (value:unknown):value is string => typeof value==="string";
const identifier = (value:unknown):value is string => string(value)&&value.length>0;
const integer = (value:unknown):value is number => typeof value==="number"&&Number.isSafeInteger(value)&&value>=0;
const optional=(value:unknown,check:(x:unknown)=>boolean)=>value===undefined||check(value);
const oneOf=(value:unknown,values:readonly string[])=>string(value)&&values.includes(value);
const exact=(obj:Record<string,unknown>,keys:readonly string[])=>Object.keys(obj).every(k=>keys.includes(k));

const counts = ["window","input","current","history","persona","memory","background","flexible","omitted","answer","tools","schemas","thinking"] as const;
const optionalCounts = ["modelMax","requested","wire","toolLimit","usedInput","usedOutput","deficit"] as const;
const sources = ["manual","template","discovered","catalog","unknown"] as const;
const reductions = ["window","limit","unit","protocol","tools"] as const;

export type ContextReceipt = Record<typeof counts[number], number> &
  Partial<Record<typeof optionalCounts[number], number>> & {
    windowSource: typeof sources[number]; outputSource: typeof sources[number];
    reduction?: typeof reductions[number];
  };

export function isContextReceipt(value: unknown): value is ContextReceipt {
  return record(value) && exact(value,[...counts,...optionalCounts,"windowSource","outputSource","reduction"]) &&
    counts.every(k=>integer(value[k])) && optionalCounts.every(k=>optional(value[k],integer)) &&
    oneOf(value.windowSource,sources) && oneOf(value.outputSource,sources) &&
    optional(value.reduction, x=>oneOf(x,reductions));
}

/** Reject malformed or private extra fields at the transport boundary. The
 * backend still owns authentication and filtering of ordinary model text. */
export function isDocumentSource(value: unknown): value is DocumentSource {
  return record(value) && exact(value, ["documentId","version","startOffset","endOffset"]) &&
    identifier(value.documentId) && value.documentId.length <= 200 &&
    integer(value.version) && value.version > 0 && integer(value.startOffset) &&
    integer(value.endOffset) && value.endOffset >= value.startOffset;
}

export function isPublicActivity(value:unknown):value is PublicActivity{
  if(!record(value)||!identifier(value.id)||!integer(value.conversationId)||
    !optional(value.parentConversationId,integer)||!optional(value.parentTaskId,integer))return false;
  const base=["id","kind","conversationId","parentConversationId","parentTaskId"];
  switch(value.kind){
    case "model_thinking": return exact(value,[...base,"entryId","taskId","attempt","text","committed"])&&
      value.parentConversationId===undefined&&value.parentTaskId===undefined&&string(value.text)&&
      (value.committed===true ? integer(value.entryId)&&value.taskId===undefined&&value.attempt===undefined&&value.id===`thinking:${value.entryId}`
        : value.committed===false&&value.entryId===undefined&&integer(value.taskId)&&integer(value.attempt)&&value.id===`thinking:${value.conversationId}:${value.taskId}:${value.attempt}`);
    case "text": return exact(value,[...base,"entryId","taskId","attempt","block","text","committed","interrupted"])&&
      optional(value.entryId,integer)&&optional(value.taskId,integer)&&optional(value.attempt,integer)&&
      integer(value.block)&&string(value.text)&&typeof value.committed==="boolean"&&
      optional(value.interrupted,x=>typeof x==="boolean")&&
      (value.committed?integer(value.entryId):integer(value.taskId)&&integer(value.attempt));
    case "generation": return exact(value,[...base,"taskId","attempt","status"])&&
      integer(value.taskId)&&integer(value.attempt)&&oneOf(value.status,["generating","retrying","deferred"]);
    case "child": return exact(value,[...base,"taskId","status"])&&integer(value.taskId)&&oneOf(value.status,["started","completed","failed","cancelled"]);
    case "tool": return exact(value,[...base,"taskId","assistantEntryId","callId","toolId","status","entryId","sources"])&&
      optional(value.sources, sources => value.status === "completed" && Array.isArray(sources) &&
        sources.length <= 20 && sources.every(isDocumentSource))&&
      integer(value.taskId)&&optional(value.assistantEntryId,integer)&&identifier(value.callId)&&identifier(value.toolId)&&
      optional(value.entryId,integer)&&oneOf(value.status,["requested","running","approval_wait","approval_resumed","waiting","completed","failed","cancelled","uncertain"]);
    case "native_settlement": return exact(value,[...base,"submissionId","status","answerEntryId","reason"])&&
      integer(value.submissionId)&&oneOf(value.status,["done","unanswered"])&&optional(value.answerEntryId,integer)&&
      optional(value.reason,x=>oneOf(x,["aborted","turn_limit","model_error","interrupted","other"]));
    case "run_outcome": return exact(value,[...base,"status","answerEntryId","effectsUncertain","reason","elapsedMs","outputTokens","outputLimit","contextReceipt"])&&optional(value.elapsedMs,integer)&&
      optional(value.contextReceipt,isContextReceipt)&&
      optional(value.outputTokens,x=>value.reason==="output_limit"&&integer(x))&&
      optional(value.outputLimit,x=>value.reason==="output_limit"&&integer(x))&&
      optional(value.reason,x=>(x==="output_limit"||x==="turn_limit")&&value.status==="unanswered")&&
      oneOf(value.status,["answered","unanswered","blocked","cancelled","budget_exhausted"])&&
      optional(value.answerEntryId,integer)&&typeof value.effectsUncertain==="boolean";
    default: return false;
  }
}

export function parseDurablePublicFrame(value:unknown):DurablePublicFrame|null{
  if(!record(value)||value.version!==1||!integer(value.userId)||!identifier(value.runId)||
    !identifier(value.threadId)||!identifier(value.streamId))return null;
  const base=["version","userId","runId","threadId","streamId","kind"];
  switch(value.kind){
    case "snapshot":
      if(!exact(value,[...base,"items"])||!Array.isArray(value.items)||!value.items.every(x=>isPublicActivity(x)&&x.kind!=="run_outcome"))return null;
      break;
    case "commit":
      if(!exact(value,[...base,"seq","operations"])||!integer(value.seq)||!Array.isArray(value.operations)||
        !value.operations.every(o=>record(o)&&(o.op==="remove"?exact(o,["op","id"])&&identifier(o.id):
          o.op==="upsert"&&exact(o,["op","item"])&&isPublicActivity(o.item)&&o.item.kind!=="run_outcome")))return null;
      break;
    case "live":
      if(!exact(value,[...base,"operations"])||!Array.isArray(value.operations)||!value.operations.every(isLiveOperation))return null;
      break;
    case "terminal":
      if(!exact(value,[...base,"item"])||!isPublicActivity(value.item)||value.item.kind!=="run_outcome")return null;
      break;
    case "disconnected":
      if(!exact(value,base))return null;
      break;
    default:return null;
  }
  return value as DurablePublicFrame;
}
