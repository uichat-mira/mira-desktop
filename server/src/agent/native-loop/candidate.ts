import type { AgentGraphInput, AgentGraphOutput } from "../types";
import type { AgentNodeState } from "../node-runtime";
import { createInitialAgentGraphState } from "../graph/state";
import { mapGraphStateToOutput } from "../graph/output";
import { basePrepareContextNode } from "../nodes/index";
import { withGenericTaskDelegationTool } from "../delegation/contract";
import { isAgentRunCancellationRequested } from "../run-control";
import { normalizeInvocationInput } from "../approval-fingerprint";
import { agentRunStore } from "../run-store";
import { applyAgentRuntimeCheckpoint, getAgentRuntimeCheckpoint, persistAgentRuntimeCheckpoint } from "../runtime-checkpoint";
import { runNativeLoop } from "./engine";
import { createSkillAgentStreamFn, resolvePiModel } from "@/skills/agent/pi-core";
import { preparedSkillId } from "./delegation";
import { projectConfiguredNativeContext } from "./configured-context";
import type { NativeMainCheckpoint } from "./checkpoint";

type EngineInput=Parameters<typeof runNativeLoop>[0];
/** Explicit server-side research/verification entry. No HTTP or environment
 * selection. An isolated fixture may supply an already prepared scoped view;
 * ordinary preparation uses the existing canonical context owner. */
type CandidateControl=Pick<EngineInput,"maxRequests"|"completionBasis"|"onEvent">;
export type NativeCandidateOptions=CandidateControl & Pick<EngineInput,"connection"> & (
  | {contextSource:"configured";prepareContext?:never;systemPrompt?:never;prompt?:never}
  | {contextSource?:"fixture";prepareContext?: (state:AgentNodeState)=>Promise<Partial<AgentNodeState>>;systemPrompt:string;prompt:string}
);

/** Explicit server-only entry for the approved model roles. No fallback to a
 * task model or an unrelated provider, and no configuration mutation. */
export const createConfiguredNativeCandidateOptions=(input:CandidateControl&{runId:string}):NativeCandidateOptions=>{
 const {model,apiKey,bindingIdentity,temperature}=resolvePiModel("llm");
 const stream=createSkillAgentStreamFn(input.runId);
 return {contextSource:"configured",maxRequests:input.maxRequests,completionBasis:input.completionBasis,onEvent:input.onEvent,connection:{model,bindingIdentity,getApiKey:()=>apiKey,streamFn:(m,c,o)=>stream(m,c,{...o,...(temperature!==undefined?{temperature}:{})})}};
};

export async function runNativeCandidate(input:AgentGraphInput,options:NativeCandidateOptions):Promise<AgentGraphOutput>{
 const run=agentRunStore.get(input.runId);
 if(!run?.runtimeInput||run.status!=="running"||run.threadId!==input.threadId||run.userId!==input.userId)throw Error("Candidate requires an existing running AgentRun.");
 const checkpoint=getAgentRuntimeCheckpoint(run.runtimeInput);
 const native=checkpoint?.nativeMain;
 if(Boolean(input.pendingToolCall)!==Boolean(native))throw Error("Native candidate cannot adopt a foreign or missing approval checkpoint.");
 if(!input.runControlLeaseId||isAgentRunCancellationRequested(input.runId,input.runControlLeaseId))throw Error("Native candidate requires an active run-control lease.");
 if(native&&(run.pendingApproval||normalizeInvocationInput({call:run.pendingToolCall,approvals:run.approvedInvocations})!==normalizeInvocationInput({call:input.pendingToolCall,approvals:input.approvedInvocations})))throw Error("Native candidate must continue the canonical approved AgentRun.");

 const state:ReturnType<typeof createInitialAgentGraphState>&Pick<AgentNodeState,"childModelRole"|"mainModelHint">=createInitialAgentGraphState(applyAgentRuntimeCheckpoint(input,checkpoint));
 if(options.contextSource==="configured"){state.childModelRole="agentTask";state.mainModelHint=options.connection.model.id;}
 const context=options.contextSource==="configured"?projectConfiguredNativeContext(state,options.connection.model):{systemPrompt:options.systemPrompt,prompt:options.prompt};
 const prepared=await (options.prepareContext?options.prepareContext(state):basePrepareContextNode(state,input.onExecutionNode));
 Object.assign(state,prepared);
 const matchedSkill=options.contextSource==="configured"&&!native&&Boolean(preparedSkillId(state));
 if(state.toolExposure&&!matchedSkill)state.toolExposure=withGenericTaskDelegationTool(state.toolExposure);
 if(agentRunStore.get(input.runId)?.status!=="running"||isAgentRunCancellationRequested(input.runId,input.runControlLeaseId))throw Error("Native candidate lost its execution lease.");
 const result=await runNativeLoop({...options,...context,state,autoMatchedSkill:matchedSkill,requireDurableApproval:true,agentId:`${input.runId}:main`,checkpoint:native,onExecutionNode:input.onExecutionNode});
 if(result.status==="waiting_approval"&&!result.checkpoint){
  state.pendingApproval=undefined;state.pendingToolCall=undefined;state.approvedInvocations=[];
  state.blockedReason="Child approval continuation is not yet supported by the native candidate facade.";
  state.terminalReason="blocked_native_child_resume_unavailable";
 }
 if(result.status!=="waiting_approval"&&result.status!=="completed"&&result.status!=="waiting_user"){
  state.pendingApproval=undefined;state.pendingToolCall=undefined;state.approvedInvocations=[];
  state.blockedReason=state.blockedReason??`Native candidate ended at ${result.status}.`;
  state.terminalReason=result.status;
 }
 const output:AgentGraphOutput & {nativeMain?:NativeMainCheckpoint}={...mapGraphStateToOutput(state),...(result.checkpoint?{nativeMain:result.checkpoint}:{})};
 // Existing checkpoint JSON remains the only persisted continuation owner.
 // A waiting boundary is written atomically together with its frozen identity.
 const current=agentRunStore.get(input.runId);
 if(current?.status!=="running")throw Error("Native candidate run no longer owns execution.");
 agentRunStore.update(input.runId,{runtimeInput:persistAgentRuntimeCheckpoint(run.runtimeInput,output),...(output.pendingApproval?{status:"waiting_approval" as const,pendingApproval:output.pendingApproval,pendingToolCall:output.pendingToolCall,approvedInvocations:output.approvedInvocations??[]}:{} )});
 return output;
}
