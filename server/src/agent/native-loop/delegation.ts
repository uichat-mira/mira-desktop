import { executePreparedForkedSkillAgentNode } from "../nodes/prepare-context-with-forked-skill";
import { isSuccessfulChildObservation } from "./completion";
import type { SkillContext } from "@/skills/context/types";
import { GENERIC_TASK_DELEGATE_TOOL_ID } from "../delegation/contract";
import { getEvidencePayload } from "../evidence";
import { validateAndFreezeFinalizationPacket } from "../finalization";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";
import { activateSkillNode, appendPendingEvidence, genericTaskSubAgentNode, pauseForApproval } from "../nodes/index";
import { getAgentRunSignal } from "../run-control";
import type { AgentObservation, AgentEvidenceReference } from "../types";

export const ACTIVATE_SKILL = "mira_activate_skill";
const skillContextOf = (state:AgentNodeState) => (state.currentTaskFrame as (NonNullable<AgentNodeState["currentTaskFrame"]> & {skillContext?: SkillContext})|undefined)?.skillContext;
export const preparedSkillId = (state:AgentNodeState)=>skillContextOf(state)?.primary?.id;
export const visibleSummarySkills = (state: AgentNodeState) =>
  (skillContextOf(state)?.skillVisibility?.skills ?? []).filter(s => s.discoverable && s.disclosure === "summary");
export const isDelegationVisible = (state: AgentNodeState) => Boolean(state.toolExposure?.exposedTools.includes(GENERIC_TASK_DELEGATE_TOOL_ID) && state.toolExposure.toolMeta.some(m=>m.toolId===GENERIC_TASK_DELEGATE_TOOL_ID && m.inputSchema));

const asRecord = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const previewOf = (observation: AgentObservation) => asRecord(asRecord(observation.summary?.data)?.preview);

export type NativeDelegationOutcome = {
  status: "completed" | "incomplete" | "waiting_approval" | "waiting_user" | "failed" | "cancelled";
  text: string;
  childRunId?: string;
  evidenceRef?: AgentEvidenceReference;
};

/** The Child nodes remain the owners of scope, local task criteria, execution
 * and approvals. This adapter commits the returned observation before Parent
 * interprets a boundary; no Child transcript or raw reasoning is projected. */
export async function dispatchNativeDelegation(state: AgentNodeState, name: string, args: unknown, emit?: EmitAgentExecutionNode): Promise<NativeDelegationOutcome> {
  const failed = (text:string):NativeDelegationOutcome=>({status:"failed",text});
  if (getAgentRunSignal(state.runId,state.runControlLeaseId)?.aborted) return {status:"cancelled",text:"Run cancelled."};
  if(state.pendingApproval || state.pendingToolCall || state.errorMessage || state.finalizationPacket) return failed("Resolve the existing governed boundary first.");
  const input = asRecord(args);
  if (!input) return {status:"incomplete",text:"Expected a structured delegation request."};
  const skill = name === ACTIVATE_SKILL;
  if(skill) {
    if(typeof input.skillId!=="string" || !visibleSummarySkills(state).some(s=>s.skillId===input.skillId)) return {status:"incomplete",text:"Skill is not discoverable at summary stage."};
    state.nextAction={type:"activate_skill",skillId:input.skillId,reason:"Native Skill activation request."};
  } else {
    if(name!==GENERIC_TASK_DELEGATE_TOOL_ID || !isDelegationVisible(state)) return {status:"incomplete",text:"Delegation is not visible in this scope."};
    state.nextAction={type:"use_tool",toolId:name,args:input,reason:"Native bounded delegation request."};
  }
  const patch = await (skill?activateSkillNode:genericTaskSubAgentNode)(state,emit);
  Object.assign(state,patch);
  const observation = patch.pendingEvidenceObservation;
  if(state.pendingEvidenceObservation || state.pendingToolExecution || state.pendingRetrievalEvidence) Object.assign(state,await appendPendingEvidence(state,emit));
  return interpretNativeDelegation(state,patch,observation,skill,emit);
}

/** Reuse the existing automatic Skill/Flow owner. No new Skill selection,
 * no repeated prepareContext, and no generic delegation beyond its scope. */
export async function dispatchPreparedNativeSkill(state:AgentNodeState,emit?:EmitAgentExecutionNode):Promise<NativeDelegationOutcome>{
  const skillId=preparedSkillId(state);
  if(!skillId || state.pendingApproval || state.pendingToolCall || state.errorMessage || state.finalizationPacket)return {status:"failed",text:"Prepared Skill boundary is unavailable."};
  const before=getEvidencePayload(state).observations.length;
  const patch=await executePreparedForkedSkillAgentNode(state,emit);
  Object.assign(state,patch);
  const observation=getEvidencePayload(state).observations.slice(before).find(item=>item.stepId===`subagent:${skillId}` || item.stepId===`skill_agent:${skillId}`);
  return interpretNativeDelegation(state,patch,observation,true,emit);
}

async function interpretNativeDelegation(state:AgentNodeState,patch:Partial<AgentNodeState>,observation:AgentObservation|undefined,skill:boolean,emit?:EmitAgentExecutionNode):Promise<NativeDelegationOutcome>{
  const evidence = getEvidencePayload(state);
  const index = observation?evidence.observations.findIndex(o=>o.id===observation.id):-1;
  const evidenceRef = index>=0?`observation:${index}` as const:undefined;
  const preview = observation?previewOf(observation):undefined;
  const trace = asRecord(preview?.trace);
  const childRunId = typeof trace?.runId==="string"?trace.runId:undefined;
  const outcome = (status:NativeDelegationOutcome["status"],text:string):NativeDelegationOutcome=>({status,text,childRunId,evidenceRef});
  if (getAgentRunSignal(state.runId,state.runControlLeaseId)?.aborted) return outcome("cancelled","Run cancelled.");
  if(state.pendingApproval) {
    Object.assign(state,await pauseForApproval(state,emit));
    return outcome("waiting_approval","Child is awaiting approval of its frozen invocation.");
  }
  if(state.errorMessage) return outcome("failed",state.errorMessage);
  if(patch.schemaReplanDiagnostics) return outcome("incomplete",patch.schemaReplanDiagnostics.schemaError);
  if(patch.nextAction?.type==="ask_user") return outcome("waiting_user",patch.nextAction.question);
  if(!observation || !evidenceRef) return outcome("failed","Child returned without committed observation.");
  const complete = isSuccessfulChildObservation(observation);
  if(skill && patch.finalizationPacket) {
    // Preserve the specialist's canonical terminal handoff rather than running
    // more construction or asking the model to fabricate a new Parent proof.
    const packet=patch.finalizationPacket;
    const valid=validateAndFreezeFinalizationPacket({action:packet,evidence});
    if(!complete || !valid.packet || packet.completionProof.some(p=>!p.evidenceRefs.length || p.evidenceRefs.some(r=>r!==evidenceRef))) {
      state.finalizationPacket=undefined;state.nextAction=undefined;
      return outcome("failed","Specialist completion handoff is not supported by its committed Child evidence.");
    }
    state.finalizationPacket=valid.packet;state.nextAction=valid.packet;
  }
  // Facts are already the Child node's bounded evidence projection. Never
  // serialize preview.trace or its working-state/decision payload to the model.
  return outcome(complete?"completed":"incomplete",`Child ${complete?"completed its bounded task":"did not complete its bounded task"}. Evidence ref: ${evidenceRef}\n${observation.facts.join("\n")}`);
}
