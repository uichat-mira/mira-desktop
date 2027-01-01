import { sharedOfficeTool } from "@/integrations/feishu-office/bot-identity";
import { officePrefix as feishuOfficePrefix } from "@/integrations/feishu-office/operations";
import { channelTool } from "@/integrations/pi-channel/delivery";
import { isSharedAudience } from "@/integrations/pi-channel/bindings";
import { executeHarnessInvocation, getHarnessInvocationModelContent } from "@/harness/invocations";
import { getHarnessLlmContentImages, getHarnessLlmContentText, type HarnessLlmImageBlock } from "@/harness/llm-content";
import { createHarnessEnvironmentSnapshot } from "@/harness/environment";
import { cloudTool, cloudApproval, isCloudTool } from "./cloud-turn";
import { getToolImplementation } from "@/harness/registry";
import { fitsToolPage, toolPageBudget } from "@/tools/core/model-page";
import { readTool } from "@/tools/native/read.tool";
import { assertScheduleAuthority, withScheduleRead } from "@/schedules/authority";
import { evaluateInvocationApproval } from "@/tools/core/permissions";
import { normalizeWorkspaceBoundaryArgs } from "@/tools/workspace-path-args";
import { validateInvocationArgs } from "@/tools/core/schema";
import { runWithWorkspaceRootOverride } from "@/tools/workspace";
import { createInvocationInputHash } from "../approval-fingerprint";
import { getAgentRunSignal, isAgentRunCancellationRequested } from "../run-control";
import type { StructuredInvocationErrorDetail, ToolEvidence, ToolInvocationFailureCode } from "@/tools/core/definitions";
import type { AgentPolicyDecision } from "../types";
import type { DurableHostContext } from "./host-context";

/** The native source discriminator is part of the frozen approval identity. */
export type FrozenNativeCall = {
  id: string; toolId: string; args: Record<string,unknown>; inputHash: string;
  source: "native"; createdAt: string;
};
/** Facts from this one native invocation. Pi Entry/ToolResult and UsageDoc
 * remain the committed ledger; this is the narrow handoff to the native
 * receipt projected for the current call. */
export type NativeInvocationResult = {
  status: "completed" | "failed" | "blocked";
  text: string; frozenCallId?: string; inputHash?: string;
  invocationId?: string; failureCode?: ToolInvocationFailureCode;
  invocationError?: StructuredInvocationErrorDetail; evidence?: ToolEvidence;
  reconciliation?: {toolId:string;argsHash:string};
  images?: HarnessLlmImageBlock[];
};
export function freezeNativeCall(toolId:string, raw:Record<string,unknown>, state?:DurableHostContext):FrozenNativeCall {
  const definition = isCloudTool(toolId) ? state && cloudTool(state, toolId)?.definition : getToolImplementation(toolId)?.definition;
  if(!definition)throw Error("Tool revoked.");
  const normalized=normalizeWorkspaceBoundaryArgs(definition,raw);
  if("rejectReason" in normalized)throw Error(normalized.rejectReason);
  const args=structuredClone(normalized.args);
  validateInvocationArgs(args,definition.inputSchemaByExposure?.agent_intent??definition.inputSchema);
  validateInvocationArgs(args,definition.inputSchema);
  return {id:crypto.randomUUID(),toolId,args,source:"native",inputHash:createInvocationInputHash({toolId,args,source:"native"}),createdAt:new Date().toISOString()};
}
const environmentFor=(state:DurableHostContext)=>state.workspaceRoot?createHarnessEnvironmentSnapshot({workspace:{rootPath:state.workspaceRoot,source:"selected"}}):undefined;
/** Project the tool execution contract into the native approval hook.
 * No separate Agent-domain approval policy. */
export function nativeInvocationPolicy(state:DurableHostContext,call:FrozenNativeCall):AgentPolicyDecision {
  const cloud = cloudTool(state, call.toolId);
  const definition = isCloudTool(call.toolId) ? cloud?.definition : getToolImplementation(call.toolId)?.definition;
  const identity={toolId:call.toolId,inputHash:call.inputHash};
  if(!definition)return {...identity,type:"deny",reason:"Tool revoked."};
  const decision=evaluateInvocationApproval({definition,args:call.args,userId:state.userId,agentThreadId:state.threadId,environment:environmentFor(state),inputHash:createInvocationInputHash(call.args)});
  // A risk threshold cannot consent to sending private data to a model.
  if (cloud && decision.type !== "deny") return { ...identity, type: "require_approval", reason: cloudApproval(state, cloud) };
  if (isSharedAudience(state.channelAccess) && decision.scope === "workspace") {
    return { ...identity, type: "deny", reason: "This file is outside the conversation workspace." };
  }
  return {...identity,type:decision.type,reason:decision.reason??"Allowed by the tool invocation contract."};
}

// The name and a matching schema alone cannot grant a replacement tool access.
export function isScheduleRead(name: string) {
  const d = readTool.definition;
  return name === "read" && getToolImplementation(name) === readTool && d.source === "internal" &&
    d.behavior?.readOnly === true && d.behavior.openWorld === false && d.capabilities.sideEffect === "none";
}

export async function invokeFrozenNativeCall(state:DurableHostContext,call:FrozenNativeCall,approved:boolean,nativeSignal?:AbortSignal):Promise<NativeInvocationResult>{
  const identity={frozenCallId:call.id,inputHash:call.inputHash};
  const policyDecision=nativeInvocationPolicy(state,call);
  const blocked=(text:string):NativeInvocationResult=>({...identity,status:"blocked",text});
  if(policyDecision.type==="deny"||(policyDecision.type==="require_approval"&&!approved))return blocked(policyDecision.reason);
  const runSignal=getAgentRunSignal(state.runId,state.runControlLeaseId);
  const signal=runSignal&&nativeSignal?AbortSignal.any([runSignal,nativeSignal]):runSignal??nativeSignal;
  if(signal?.aborted||isAgentRunCancellationRequested(state.runId,state.runControlLeaseId))return blocked("Run cancelled before execution.");
  const environment=environmentFor(state);
  // One exact approval grant, scoped to this native invocation only.
  const execute = () => runWithWorkspaceRootOverride(state.workspaceRoot,()=>executeHarnessInvocation({
    ...(call.toolId === "generate_image" || channelTool(call.toolId) || call.toolId === "channel_history" || sharedOfficeTool(call.toolId) || call.toolId.startsWith(feishuOfficePrefix) ? { turnId: state.runId } : {}),
    toolId:call.toolId,args:structuredClone(call.args),userId:state.userId,threadId:state.threadId,agentThreadId:state.threadId,
    ...(environment?{environment}:{}),...(signal?{signal}:{}),
    ...(approved?{approvedInvocations:[{toolId:call.toolId,inputHash:createInvocationInputHash(call.args)}]}:{}),
  }));
  const source = state.scheduleSource;
  if (source) {
    await assertScheduleAuthority(source, state.runId, { id: call.toolId, args: call.args }, state.workspaceRoot);
    if (!isScheduleRead(call.toolId) || signal?.aborted) return blocked("Scheduled read is no longer available.");
  }
  const invoke = () => source ? withScheduleRead(source, state.runId, execute) : execute();
  const definition = getToolImplementation(call.toolId)?.definition;
  const room = state.toolResultRoom?.();
  const invocation = await toolPageBudget.run({ tokens: room }, invoke);
  if (source) {
    await assertScheduleAuthority(source, state.runId, { id: call.toolId, args: call.args }, state.workspaceRoot);
    if (invocation.status !== "completed" || invocation.toolIsError)
      return { ...identity, status: "failed", text: "The authorized file could not be read." };
  }
  const settled=invocation.status==="completed";
  const completed=settled&&!invocation.toolIsError;
  const awaiting=invocation.status==="awaiting_approval";
  const failureCode=invocation.error?.failureCode;
  const error=invocation.error;
  const invocationError=error&&typeof error.code==="string"&&typeof error.retryable==="boolean"
    ? {code:error.code,message:error.message,retryable:error.retryable,...(error.suggestedAction===undefined?{}:{suggestedAction:error.suggestedAction})}:undefined;
  // An uncertain external effect may offer one exact read-only check. Only
  // the owned invocation supplies it; governance still verifies live scope.
  const check=error?.reconciliation;
  const reconciliation=!completed&&!awaiting&&!signal?.aborted&&
    getToolImplementation(call.toolId)?.definition.source==="internal"&&
    (failureCode==="external_mcp_outcome_uncertain"||failureCode==="chujie_outcome_uncertain")&&
    invocation.userId===state.userId&&invocation.threadId===state.threadId&&invocation.toolId===call.toolId&&
    check
    ? {toolId:check.toolId,argsHash:createInvocationInputHash(check.args)} : undefined;
  const receipt={
    invocationId:invocation.id,
    ...(failureCode?{failureCode}:{}),
    ...(invocationError?{invocationError}:{}),
    ...(invocation.evidence?{evidence:invocation.evidence}:{}),
    ...(reconciliation?{reconciliation}:{}),
  };
  if(!completed){
    const errorMessage=invocation.toolIsError
      ? getHarnessLlmContentText(invocation.llmContent)||"Tool returned an error outcome."
      : invocation.error?.message??invocation.approval?.reason??"Tool execution did not complete.";
    return {...identity,status:awaiting?"blocked":"failed",text:errorMessage,...receipt};
  }
  // The returned record already carries this call's status/owner/evidence;
  // only the full content (including pixels) lives beside the public text.
  const images=invocation.status==="completed"&&invocation.userId===state.userId&&invocation.threadId===state.threadId&&invocation.toolId===call.toolId&&invocation.evidence?.status!=="failed"&&!signal?.aborted
    ?getHarnessLlmContentImages(getHarnessInvocationModelContent(invocation.id)):[];
  const text=getHarnessLlmContentText(invocation.llmContent)||(images.length?"Image returned by the tool.":"Tool completed without returning content.");
  // A generic MCP has no guaranteed continuation contract. Do not synthesize
  // a cursor, return a JSON fragment or reclassify an already executed action.
  if (definition?.source === "external" && definition.domain === "external_mcp" &&
      (invocation.llmContent?.truncated || !fitsToolPage(text, room))) {
    const notice = "Output withheld for size. Do not repeat actions. Use supported pagination only for read-only results.";
    const body = JSON.stringify({ status: "completed", truncated: true, notice });
    const compact = JSON.stringify({ status: "completed", truncated: true, notice: "Do not repeat." });
    return { ...identity, status: "completed", text: fitsToolPage(body, room) ? body : compact, ...receipt };
  }
  return {...identity,status:"completed",text,...receipt,...(images.length?{images}:{})};
}
