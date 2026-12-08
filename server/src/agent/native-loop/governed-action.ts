import { getHarnessInvocation, getHarnessInvocationModelContent } from "@/harness/invocations";
import { getHarnessLlmContentImages, type HarnessLlmImageBlock, getHarnessLlmContentText } from "@/harness/llm-content";
import { getAgentRunSignal, isAgentRunCancellationRequested } from "../run-control";
import { getEvidencePayload } from "../evidence";
import type { PendingToolCall } from "../types";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";
import {
  appendPendingEvidence,
  normalizeAndFreezeToolCall,
  policyNode,
  toolNode,
  toolSchemaDisclosureNode,
  pauseForApproval,
} from "../nodes/index";

export type GovernedNativeActionResult = {
  status: "disclosed" | "completed" | "failed" | "waiting_approval" | "blocked";
  text: string;
  stop: boolean;
  frozenCallId?: string;
  inputHash?: string;
  /** Private, invocation-local transport only; never copied into application evidence. */
  images?: HarnessLlmImageBlock[];
};

/**
 * Adapt one model-requested native call into the existing Main Agent governance
 * contract. The legacy source discriminator is owned by normalize/freeze, not
 * minted by the model or this adapter. State is the run's existing state; no
 * second authority ledger or direct MCP execution is introduced here.
 * This boundary is intentionally serial. The native loop must reject a batch
 * before invoking it, and must stop on approval instead of scheduling another call.
 */
export const executeGovernedNativeAction = async (
  state: AgentNodeState,
  request: { toolId: string; args: Record<string, unknown> },
  emit?: EmitAgentExecutionNode,
  approvalMode: "pause" | "reject" = "pause",
  nativeSignal?: AbortSignal,
): Promise<GovernedNativeActionResult> => {
  const blocked = (text: string): GovernedNativeActionResult => ({ status: "blocked", text, stop: true });
  const failed = (text: string, stop = false): GovernedNativeActionResult => ({ status: "failed", text, stop });
  const cancelled = () => Boolean(nativeSignal?.aborted) || isAgentRunCancellationRequested(state.runId, state.runControlLeaseId) || Boolean(getAgentRunSignal(state.runId, state.runControlLeaseId)?.aborted);
  if (cancelled()) return blocked("Run cancelled.");
  if (state.pendingApproval || state.pendingToolCall || state.errorMessage) {
    return blocked("Existing governed boundary must be resolved by its owner before another action.");
  }
  const exposure = state.toolExposure;
  const meta = exposure?.toolMeta.find(t => t.toolId === request.toolId);
  // Only the existing visible metadata or schema is eligible. In particular,
  // eligibleTools by itself is not a model-facing capability grant.
  if (!meta || !exposure) return failed("Tool is not disclosed in the current capability view.");
  const schemaDisclosed = exposure.exposedTools.includes(request.toolId) && Boolean(meta.inputSchema);
  if (!schemaDisclosed && Object.keys(request.args).length !== 0) {
    return failed("Metadata-only tool requires an empty disclosure request; no invocation was performed.");
  }
  state.nextAction = { type: "use_tool", toolId: request.toolId, args: request.args, reason: "Native model requested this action." };
  const apply = (patch: Partial<AgentNodeState>) => Object.assign(state, patch);
  if (!schemaDisclosed) {
    apply(await toolSchemaDisclosureNode(state, emit));
    if (state.errorMessage) return failed(state.errorMessage, true);
    if (state.toolSchemaDisclosure?.status !== "disclosed") return blocked("Schema disclosure did not complete.");
    return { status: "disclosed", text: `Schema for ${request.toolId} disclosed. Make a fresh call with the disclosed arguments. No tool executed.`, stop: false };
  }
  const normalized = await normalizeAndFreezeToolCall(state, emit);
  apply(normalized);
  if (state.errorMessage) return failed(state.errorMessage, true);
  if (state.schemaReplanDiagnostics) return failed(state.schemaReplanDiagnostics.schemaError);
  const frozen = normalized.pendingToolCall;
  if (!frozen || !('id' in frozen) || frozen.source !== 'planner' || frozen.status !== 'frozen') return blocked("No canonical frozen invocation was produced.");
  return executeFrozenNativeAction(state,frozen,emit,approvalMode,nativeSignal);
};

// Both new calls and explicit approval continuation enter the same existing
// policy/execution/evidence chain. Never re-normalize into a new invocation ID.
export const executeFrozenNativeAction = async (state:AgentNodeState,frozen:PendingToolCall,emit?:EmitAgentExecutionNode,approvalMode: "pause" | "reject" = "pause",nativeSignal?:AbortSignal):Promise<GovernedNativeActionResult>=>{
  const blocked = (text:string):GovernedNativeActionResult=>({status:"blocked",text,stop:true});
  const failed = (text:string,stop=false):GovernedNativeActionResult=>({status:"failed",text,stop});
  const cancelled=()=>Boolean(nativeSignal?.aborted)||isAgentRunCancellationRequested(state.runId,state.runControlLeaseId)||Boolean(getAgentRunSignal(state.runId,state.runControlLeaseId)?.aborted);
  const apply=(patch:Partial<AgentNodeState>)=>Object.assign(state,patch);
  if(state.pendingApproval||state.errorMessage||state.pendingToolCall!==frozen)return blocked("Frozen invocation boundary is unavailable.");
  if (cancelled()) return blocked("Run cancelled before policy evaluation.");
  apply(await policyNode(state, emit));
  if (state.pendingApproval) {
    if (approvalMode === "reject") {
      state.pendingApproval = undefined;
      state.pendingToolCall = undefined;
      return { status: "blocked", text: "Approval required; this candidate cannot approve or resume this invocation.", stop: true, frozenCallId: frozen.id, inputHash: frozen.inputHash };
    }
    apply(await pauseForApproval(state, emit));
    return { status: "waiting_approval", text: "Waiting for approval of the frozen invocation.", stop: true, frozenCallId: frozen.id, inputHash: frozen.inputHash };
  }
  if (state.errorMessage || state.policyDecision?.type !== "allow") return { ...failed(state.errorMessage ?? "Policy did not allow the invocation.", true), frozenCallId: frozen.id, inputHash: frozen.inputHash };
  if (cancelled()) return { ...blocked("Run cancelled before execution."), frozenCallId: frozen.id, inputHash: frozen.inputHash };
  apply(await toolNode(state, emit, nativeSignal));
  if (state.pendingApproval) {
    if (approvalMode === "reject") {
      state.pendingApproval = undefined;
      state.pendingToolCall = undefined;
      return { status: "blocked", text: "Approval required; this candidate cannot approve or resume this invocation.", stop: true, frozenCallId: frozen.id, inputHash: frozen.inputHash };
    }
    apply(await pauseForApproval(state, emit));
    return { status: "waiting_approval", text: "Waiting for approval of the frozen invocation.", stop: true, frozenCallId: frozen.id, inputHash: frozen.inputHash };
  }
  const execution = state.pendingToolExecution;
  if (state.pendingEvidenceObservation || state.pendingToolExecution || state.pendingRetrievalEvidence) {
    apply(await appendPendingEvidence(state, emit));
  }
  if (state.errorMessage) return { ...failed(state.errorMessage, true), frozenCallId: frozen.id, inputHash: frozen.inputHash };
  if (!execution || execution.toolCallId !== frozen.id) return { ...blocked("No evidence-producing invocation result was recorded."), frozenCallId: frozen.id, inputHash: frozen.inputHash };
  if (execution.status !== "completed") return { ...failed(execution.errorMessage ?? "Tool execution did not complete.", execution.failureKind === "terminal"), frozenCallId: frozen.id, inputHash: frozen.inputHash };
  const evidence = getEvidencePayload(state);
  const index = evidence.toolExecutions.findIndex(item => item.toolCallId === frozen.id);
  if (index < 0) return { ...blocked("Tool completed without committed evidence."), frozenCallId: frozen.id, inputHash: frozen.inputHash };
  const projected = execution as typeof execution & { llmContent?: Parameters<typeof getHarnessLlmContentText>[0] };
  // Harness deliberately keeps image blocks out of serializable invocation
  // records. Retrieve only the just-completed, owned invocation's private
  // model content. Do not read images from public evidence or user paths.
  const invocation=execution.invocationId?getHarnessInvocation(execution.invocationId):undefined;
  const images=invocation?.status==="completed"&&invocation.userId===state.userId&&
    invocation.threadId===state.threadId&&invocation.toolId===frozen.toolId&&
    invocation.evidence?.status!=="failed"&&!cancelled()
    ?getHarnessLlmContentImages(getHarnessInvocationModelContent(invocation.id)):[];
  return { status: "completed", text: `Evidence ref: tool:${index}\n${getHarnessLlmContentText(projected.llmContent) || (images.length?"Image returned by the governed tool.":JSON.stringify(execution.summary ?? {status: execution.status}))}`, stop: false, frozenCallId: frozen.id, inputHash: frozen.inputHash,...(images.length?{images}:{}) };
};
