import { executeHarnessInvocation, getHarnessInvocation, getHarnessInvocationModelContent } from "@/harness/invocations";
import { getHarnessLlmContentImages, getHarnessLlmContentText, type HarnessLlmImageBlock } from "@/harness/llm-content";
import { createHarnessEnvironmentSnapshot } from "@/harness/environment";
import { getToolImplementation } from "@/harness/registry";
import { evaluateInvocationApproval } from "@/tools/core/permissions";
import { normalizeWorkspaceBoundaryArgs } from "@/tools/workspace-path-args";
import { validateInvocationArgs } from "@/tools/core/schema";
import { redactSensitiveValue } from "@/tools/core/redaction";
import { runWithWorkspaceRootOverride } from "@/tools/workspace";
import { createInvocationInputHash } from "../approval-fingerprint";
import { getAgentRunSignal, isAgentRunCancellationRequested } from "../run-control";
import { evaluateAgentToolPolicy } from "../policy";
import { appendObservationEvidence, appendToolExecutionEvidence, getEvidencePayload } from "../evidence";
import type { AgentToolExecutionResult, AgentPolicyDecision } from "../types";
import type { DurableHostContext } from "./host-context";

/** The source discriminator participates in the persisted approval identity.
 * Old native memos used planner; read that encoding without executing Planner. */
export type FrozenNativeCall = {
  id: string; toolId: string; args: Record<string,unknown>; inputHash: string;
  source: "native" | "planner"; createdAt: string;
};
export type NativeInvocationResult = {
  status: "completed" | "failed" | "blocked";
  text: string; stop: boolean; frozenCallId?: string; inputHash?: string;
  images?: HarnessLlmImageBlock[]; policyDecision?: AgentPolicyDecision;
};
export function freezeNativeCall(toolId:string, raw:Record<string,unknown>):FrozenNativeCall {
  const definition=getToolImplementation(toolId)?.definition;
  if(!definition)throw Error("Tool revoked.");
  const normalized=normalizeWorkspaceBoundaryArgs(definition,raw);
  if("rejectReason" in normalized)throw Error(normalized.rejectReason);
  const args=structuredClone(normalized.args);
  validateInvocationArgs(args,definition.inputSchemaByExposure?.agent_intent??definition.inputSchema);
  validateInvocationArgs(args,definition.inputSchema);
  return {id:crypto.randomUUID(),toolId,args,source:"native",inputHash:createInvocationInputHash({toolId,args,source:"native"}),createdAt:new Date().toISOString()};
}
const environmentFor=(state:DurableHostContext)=>state.workspaceRoot?createHarnessEnvironmentSnapshot({workspace:{rootPath:state.workspaceRoot,source:"selected"}}):undefined;
/** Keep the existing account/Agent approval policy and Harness exact-input
 * policy. Removing or changing either is a separate governance decision. */
export function nativeInvocationPolicy(state:DurableHostContext,call:FrozenNativeCall):AgentPolicyDecision {
  const definition=getToolImplementation(call.toolId)?.definition;
  const identity={toolId:call.toolId,inputHash:call.inputHash};
  if(!definition)return {...identity,type:"deny",reason:"Tool revoked."};
  const agent=evaluateAgentToolPolicy(definition,state.userId);
  const actual=evaluateInvocationApproval({definition,args:call.args,userId:state.userId,environment:environmentFor(state),inputHash:createInvocationInputHash(call.args)});
  if(actual.type==="deny")return {...identity,type:"deny",reason:actual.reason??"Tool denied."};
  if(agent.type!=="allow")return {...identity,...agent};
  return {...identity,type:actual.type,reason:actual.reason??agent.reason};
}

export async function invokeFrozenNativeCall(state:DurableHostContext,call:FrozenNativeCall,approved:boolean,nativeSignal?:AbortSignal):Promise<NativeInvocationResult>{
  const identity={frozenCallId:call.id,inputHash:call.inputHash};
  const policyDecision=nativeInvocationPolicy(state,call);
  const blocked=(text:string):NativeInvocationResult=>({...identity,status:"blocked",text,stop:true,policyDecision});
  if(policyDecision.type==="deny"||(policyDecision.type==="require_approval"&&!approved))return blocked(policyDecision.reason);
  const runSignal=getAgentRunSignal(state.runId,state.runControlLeaseId);
  const signal=runSignal&&nativeSignal?AbortSignal.any([runSignal,nativeSignal]):runSignal??nativeSignal;
  if(signal?.aborted||isAgentRunCancellationRequested(state.runId,state.runControlLeaseId))return blocked("Run cancelled before execution.");
  const environment=environmentFor(state);
  // One exact approval grant, scoped to this native invocation only.
  const invocation=await runWithWorkspaceRootOverride(state.workspaceRoot,()=>executeHarnessInvocation({
    toolId:call.toolId,args:structuredClone(call.args),userId:state.userId,threadId:state.threadId,
    ...(environment?{environment}:{}),...(signal?{signal}:{}),
    ...(approved?{approvedInvocations:[{toolId:call.toolId,inputHash:createInvocationInputHash(call.args)}]}:{}),
  }));
  const settled=invocation.status==="completed";
  const completed=settled&&!invocation.toolIsError;
  const awaiting=invocation.status==="awaiting_approval";
  const failureCode=invocation.error?.failureCode;
  const errorMessage=completed?undefined:invocation.toolIsError
    ? getHarnessLlmContentText(invocation.llmContent)||"Tool returned an error outcome."
    : invocation.error?.message??invocation.approval?.reason??"Tool execution did not complete.";
  const finishedAt=invocation.finishedAt??new Date().toISOString();
  const error=invocation.error;
  const invocationError=error&&typeof error.code==="string"&&typeof error.retryable==="boolean"
    ? {code:error.code,message:error.message,retryable:error.retryable,...(error.suggestedAction===undefined?{}:{suggestedAction:error.suggestedAction})}:undefined;
  const execution:AgentToolExecutionResult={
    toolCallId:call.id,toolId:call.toolId,inputHash:call.inputHash,invocationId:invocation.id,
    args:getToolImplementation(call.toolId)?.definition.source==="external"||call.toolId.startsWith("mcp:")?redactSensitiveValue(call.args) as Record<string,unknown>:call.args,
    status:completed?"completed":awaiting?"awaiting_approval":"failed",
    ...(failureCode?{failureCode}:{}),...(errorMessage?{errorMessage}:{}),...(invocationError?{invocationError}:{}),
    ...(settled?{result:invocation.result,evidence:invocation.evidence}:{}),
    startedAt:invocation.startedAt??call.createdAt,finishedAt,
  };
  state.evidence=appendObservationEvidence(state,{id:crypto.randomUUID(),runId:state.runId,stepId:"tool",status:completed?"ok":awaiting?"blocked":"failed",facts:[completed?`${call.toolId} completed through Harness.`:`${call.toolId} did not complete.`],...(errorMessage?{errorMessage}:{}),createdAt:finishedAt});
  state.evidence=appendToolExecutionEvidence(state,execution);
  if(!completed){
    // Ordinary tool errors are facts for the model, not a Planner verdict.
    // Keep only existing cancellation, authority and uncertain-effect fences.
    const stop=awaiting||invocation.status==="cancelled"||failureCode==="cancelled"||failureCode==="approval_mismatch"||failureCode==="policy_denied"||failureCode==="chujie_outcome_uncertain"||failureCode==="external_mcp_outcome_uncertain";
    return {...identity,status:awaiting?"blocked":"failed",text:errorMessage!,stop,policyDecision};
  }
  const receipt=getHarnessInvocation(invocation.id);
  const images=receipt?.status==="completed"&&receipt.userId===state.userId&&receipt.threadId===state.threadId&&receipt.toolId===call.toolId&&receipt.evidence?.status!=="failed"&&!signal?.aborted
    ?getHarnessLlmContentImages(getHarnessInvocationModelContent(receipt.id)):[];
  const evidence=getEvidencePayload(state).toolExecutions;
  const index=evidence.length-1;
  const text=getHarnessLlmContentText(invocation.llmContent)||(images.length?"Image returned by the governed tool.":JSON.stringify(evidence[index].summary??{status:"completed"}));
  return {...identity,status:"completed",text:`Evidence ref: tool:${index}\n${text}`,stop:false,policyDecision:{...policyDecision,type:"allow"},...(images.length?{images}:{})};
}
