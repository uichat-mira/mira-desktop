import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { createPendingToolInputHash } from "../nodes/tool-call-normalize";
import type { AgentNodeState } from "../node-runtime";
import type { AgentRun, PendingToolCall } from "../types";
import type { NativeEventCursor } from "./events";
import { ThinkTagFilter } from "@/services/provider-proxy.service/stream-normalizer";

/** Internal engine continuation only. The canonical AgentRun owns the actual
 * approval, frozen parameters and evidence. Never expose this transcript in UI. */
export interface NativeMainCheckpoint {
  version: 1;
  engine: "native-main";
  runId: string;
  agentId: string;
  modelId: string;
  bindingIdentity?: string;
  approvalId: string;
  nativeCallId: string;
  frozenCallId: string;
  toolId: string;
  inputHash: string;
  requests: number;
  maxRequests: number;
  cursor: NativeEventCursor;
  messages: AgentMessage[];
}

const frozen = (state: Pick<AgentNodeState,"pendingToolCall">): PendingToolCall | undefined => {
 const call=state.pendingToolCall;
 return call?.source==="planner" && call.status==="frozen" ? call:undefined;
};
const exactHash=(args:Record<string,unknown>,call:PendingToolCall)=>createPendingToolInputHash({toolId:call.toolId,args,source:call.source})===call.inputHash;
const safeCount=(n:number)=>Number.isSafeInteger(n)&&n>=0;

// Pi must resume from the exact assistant call + placeholder pair, not from a
// new prompt that could propose or execute the approved operation again.
const matchingPair=(checkpoint:NativeMainCheckpoint,call:PendingToolCall)=>{
 const last=checkpoint.messages.at(-1), assistant=checkpoint.messages.at(-2);
 if(last?.role!=="toolResult" || last.toolCallId!==checkpoint.nativeCallId || last.toolName!==call.toolId || !last.isError || assistant?.role!=="assistant")return false;
 const calls=assistant.content.filter(c=>c.type==="toolCall");
 return calls.length===1&&calls[0].id===checkpoint.nativeCallId&&calls[0].name===call.toolId&&exactHash(calls[0].arguments,call);
};

export const createNativeMainCheckpoint=(input:{state:AgentNodeState;agentId:string;modelId:string;bindingIdentity?:string;nativeCallId:string;messages:AgentMessage[];requests:number;maxRequests:number;cursor:NativeEventCursor}):NativeMainCheckpoint=>{
 const {state}=input,call=frozen(state),approval=state.pendingApproval;
 if(!call || !approval || approval.toolCallId!==call.id || approval.toolId!==call.toolId || approval.inputHash!==call.inputHash || !approval.input || !exactHash(approval.input,call) || !exactHash(call.args,call))throw Error("Missing exact direct approval checkpoint boundary.");
 const messages=structuredClone(input.messages);
 // Ordinary text remains usable; provider-private thinking is not persisted by
 // this candidate. Frozen args replace the provider's pre-normalization args.
 for(const message of messages)if(message.role==="assistant"){
  const filter=new ThinkTagFilter();
  message.content=message.content.filter(c=>c.type!=="thinking").map(c=>{
   if(c.type==="text"){return {type:"text" as const,text:filter.push(c.text).join("")};}
   return c;
  });
 }
 const assistant=messages.at(-2);
 if(assistant?.role==="assistant")for(const block of assistant.content)if(block.type==="toolCall"&&block.id===input.nativeCallId&&block.name===call.toolId)block.arguments=JSON.parse(JSON.stringify(call.args)) as typeof block.arguments;
 const checkpoint:NativeMainCheckpoint={version:1,engine:"native-main",runId:state.runId,agentId:input.agentId,modelId:input.modelId,bindingIdentity:input.bindingIdentity,approvalId:approval.id,nativeCallId:input.nativeCallId,frozenCallId:call.id,toolId:call.toolId,inputHash:call.inputHash,requests:input.requests,maxRequests:input.maxRequests,cursor:input.cursor,messages};
 if(!matchingPair(checkpoint,call))throw Error("Native approval transcript does not contain its exact placeholder.");
 return checkpoint;
};

export const validateNativeWaitingApproval=(run:AgentRun,checkpoint:NativeMainCheckpoint)=>{
 const call=frozen(run),approval=run.pendingApproval;
 if(run.status!=="waiting_approval"||!call||!approval||approval.runId!==run.id||approval.id!==checkpoint.approvalId||approval.toolId!==call.toolId||approval.toolCallId!==call.id||approval.inputHash!==call.inputHash||!approval.input||!exactHash(approval.input,call))throw Error("Native approval does not match the persisted waiting boundary.");
 validateNativeCall(run.id,call,checkpoint);
};
const validateNativeCall=(runId:string,call:PendingToolCall,checkpoint:NativeMainCheckpoint)=>{
 if(checkpoint.version!==1||checkpoint.engine!=="native-main"||checkpoint.runId!==runId||checkpoint.frozenCallId!==call.id||checkpoint.toolId!==call.toolId||checkpoint.inputHash!==call.inputHash||!exactHash(call.args,call)||!Array.isArray(checkpoint.messages)||!matchingPair(checkpoint,call)||!safeCount(checkpoint.requests)||!safeCount(checkpoint.maxRequests)||checkpoint.requests>checkpoint.maxRequests||!safeCount(checkpoint.cursor?.sequence)||!safeCount(checkpoint.cursor?.turn)||!safeCount(checkpoint.cursor?.message))throw Error("Native checkpoint identity or transcript mismatch.");
};
export const validateNativeResume=(state:AgentNodeState,checkpoint:NativeMainCheckpoint,input:{agentId:string;modelId:string;bindingIdentity?:string;maxRequests:number})=>{
 const call=frozen(state),approvals=state.approvedInvocations??[];
 if(!call||state.pendingApproval||approvals.length!==1||checkpoint.agentId!==input.agentId||checkpoint.modelId!==input.modelId||checkpoint.bindingIdentity!==input.bindingIdentity||checkpoint.maxRequests!==input.maxRequests||state.evidence?.toolExecutions.some(e=>e.toolCallId===call.id))throw Error("Native continuation has no unique approved pending call.");
 validateNativeCall(state.runId,call,checkpoint);
 const approval=approvals[0];
 if(approval.approvalId!==checkpoint.approvalId||approval.toolId!==call.toolId||approval.inputHash!==call.inputHash||!exactHash(approval.input,call))throw Error("Native continuation approval fingerprint mismatch.");
 return call;
};
export const replaceNativeApprovalPlaceholder=(checkpoint:NativeMainCheckpoint,content:string,isError:boolean):AgentMessage[]=>{
 const messages=structuredClone(checkpoint.messages),last=messages.at(-1);
 if(last?.role!=="toolResult"||last.toolCallId!==checkpoint.nativeCallId||last.toolName!==checkpoint.toolId)throw Error("Native approval placeholder missing.");
 messages[messages.length-1]={...last,content:[{type:"text",text:content}],isError,timestamp:Date.now()};
 return messages;
};
