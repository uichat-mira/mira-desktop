import { beforeEach, expect, test, vi } from "vitest";
import { createInitialAgentGraphState } from "../graph/state";
import { createAgentGoal } from "../nodes/goal-plan";
import { withGenericTaskDelegationTool } from "../delegation/contract";
import { forkedSkillAgentNode } from "../nodes/forked-skill-agent";
import { prepareSkillContext } from "@/skills/context/index";
import type { AgentObservation } from "../types";
import type { SkillContext } from "@/skills/context/types";
import { dispatchNativeDelegation, dispatchPreparedNativeSkill, ACTIVATE_SKILL, visibleSummarySkills } from "./delegation";
import { proposeCompletion } from "./completion";
import { runNativeLoop } from "./engine";
import { fixture } from "./test-model-fixture";
import type { NativeMainAgentEvent } from "./events";
import { toAgentExecutionNode } from "../trace";

// The Child execution boundary is controlled here; the actual activation,
// generic delegation, evidence, and approval nodes are not mocked.
vi.mock("../nodes/forked-skill-agent", async (original) => ({...await original<object>(),forkedSkillAgentNode:vi.fn()}));
vi.mock("@/skills/context/index", async (original) => ({...await original<object>(),prepareSkillContext:vi.fn()}));
const child = vi.mocked(forkedSkillAgentNode);
const prepare = vi.mocked(prepareSkillContext);
const request = {goal:"Inspect local fixture",acceptanceCriteria:["Read file","Record value"]};
const stateFor = () => {
 const state=createInitialAgentGraphState({runId:"parent",threadId:"thread",userId:1,goal:createAgentGoal("Global task"),messages:[]});
 state.toolExposure=withGenericTaskDelegationTool({exposedTools:[],eligibleTools:[],toolMeta:[]});return state;
};
const observation=(id="mira.generic-task",status="completed",executed=true):AgentObservation=>({id:"obs",runId:"parent",stepId:`subagent:${id}`,status:status==="completed"?"ok":"partial",facts:["Child result"],summary:{source:"observation",status:status==="completed"?"completed":"partial",actionTaken:"Child",keyFindings:[],data:{kind:"generic_structured",preview:{status,requirements:status==="needs_input"?[{kind:"user_input",description:"Which file?"}]:[],trace:{runId:"child-run",events:executed?[{type:"tool.completed",details:{bindingExecuted:true,evidenceAdded:true}}]:[]}},truncated:false,redacted:false,unsupported:false}},createdAt:"2026-12-05T00:00:00Z"});
const proof=(s:ReturnType<typeof stateFor>)=>({reason:"Done",completionProof:(s.currentTaskFrame?.completionCriteria??s.goal.successCriteria).map(criterion=>({criterion,evidenceRefs:["observation:0"]})),unresolvedGaps:[]});
const specialistContext:SkillContext={instruction:"Summary only",resources:[],disclosedResources:[],skillVisibility:{scopeId:"main",scopeKind:"main_agent",maxSkillDisclosure:"body",maxResourceDisclosure:"content",skills:[{skillId:"fixture-site-maintenance",name:"Fixture Site Maintenance",description:"Site maintenance",version:"1",discoverable:true,disclosure:"summary",resources:[]}]}};
const specialistState=()=>{const s=stateFor();s.currentTaskFrame={...s.currentTaskFrame!,skillContext:specialistContext} as typeof s.currentTaskFrame;return s;};
beforeEach(()=>{vi.resetAllMocks();});

test("native generic request passes real contract to Child, commits evidence without replacing parent goal",async()=>{
 const s=stateFor();child.mockResolvedValue({pendingEvidenceObservation:observation()});const out=await dispatchNativeDelegation(s,"delegate_task",request);expect(out).toMatchObject({status:"completed",childRunId:"child-run",evidenceRef:"observation:0"});expect(child.mock.calls[0][0].goal.successCriteria).toEqual(request.acceptanceCriteria);expect(child.mock.calls[0][0].goal.text).toBe(request.goal);expect(s.goal.text).toBe("Global task");expect(s.finalizationPacket).toBeUndefined();expect(s.evidence?.observations).toHaveLength(1);expect(proposeCompletion(s,proof(s),"evidence").ok).toBe(true);
});
test("missing criteria and undisclosed delegate requests do not start Child",async()=>{const s=stateFor();expect((await dispatchNativeDelegation(s,"delegate_task",{goal:"X"})).status).toBe("incomplete");s.toolExposure={exposedTools:[],toolMeta:[]};expect((await dispatchNativeDelegation(s,"delegate_task",request)).status).toBe("incomplete");expect(child).not.toHaveBeenCalled();});
test.each([["completed",false],["insufficient_evidence",true]] as const)("Child %s with execution=%s cannot prove completion",async(status,executed)=>{const s=stateFor();child.mockResolvedValue({pendingEvidenceObservation:observation("mira.generic-task",status,executed)});expect((await dispatchNativeDelegation(s,"delegate_task",request)).status).toBe("incomplete");expect(proposeCompletion(s,proof(s),"evidence").ok).toBe(false);});
test("needs input preserves Child question",async()=>{const s=stateFor();child.mockResolvedValue({pendingEvidenceObservation:observation("mira.generic-task","needs_input")});expect(await dispatchNativeDelegation(s,"delegate_task",request)).toMatchObject({status:"waiting_user",text:"Which file?"});expect(s.nextAction).toMatchObject({type:"ask_user",question:"Which file?"});});
test("pending Child approval remains the existing frozen boundary",async()=>{const s=stateFor();const approval={id:"approval",runId:s.runId,stepId:"subagent:mira.generic-task",toolId:"edit",toolCallId:"exact",inputHash:"hash",reason:"Needs approval",createdAt:"2026-12-05T00:00:00Z"};child.mockResolvedValue({pendingEvidenceObservation:observation("mira.generic-task","needs_input"),pendingApproval:approval});expect(await dispatchNativeDelegation(s,"delegate_task",request)).toMatchObject({status:"waiting_approval",evidenceRef:"observation:0"});expect(s.pendingApproval).toEqual(approval);expect(proposeCompletion(s,proof(s),"evidence").ok).toBe(false);await dispatchNativeDelegation(s,"delegate_task",request);expect(child).toHaveBeenCalledTimes(1);});
test("specialist summary activation preserves canonical Child handoff",async()=>{const s=specialistState();prepare.mockResolvedValue({...specialistContext,primary:{id:"fixture-site-maintenance",name:"Fixture Site Maintenance",version:"1",body:"Specialist instructions"}});child.mockResolvedValue({pendingEvidenceObservation:observation("fixture-site-maintenance")});expect(visibleSummarySkills(s).map(x=>x.skillId)).toEqual(["fixture-site-maintenance"]);expect((await dispatchNativeDelegation(s,ACTIVATE_SKILL,{skillId:"unknown"})).status).toBe("incomplete");expect(child).not.toHaveBeenCalled();expect(await dispatchNativeDelegation(s,ACTIVATE_SKILL,{skillId:"fixture-site-maintenance"})).toMatchObject({status:"completed",evidenceRef:"observation:0"});expect(child).toHaveBeenCalledTimes(1);expect(s.finalizationPacket?.completionProof[0]?.evidenceRefs).toEqual(["observation:0"]);expect(Object.isFrozen(s.finalizationPacket)).toBe(true);});

const matchedState=()=>{
 const s=specialistState();
 const context={...specialistContext,primary:{id:"fixture-site-maintenance",name:"Fixture Site Maintenance",version:"1",body:"Specialist body",execution:{context:"fork" as const,allowedTools:["read"],runtimeBindings:[]}}};
 s.currentTaskFrame={...s.currentTaskFrame!,skillContext:context} as typeof s.currentTaskFrame;
 s.childModelRole="agentTask";
 return s;
};
test("already matched Skill reuses the existing owner and delivers once through Main without more tools",async()=>{
 const s=matchedState(),events:NativeMainAgentEvent[]=[];
 child.mockImplementation(async (local,emit)=>{
  expect(local.childModelRole).toBe("agentTask");
  await emit?.(toAgentExecutionNode({runId:s.runId,nodeId:"child-event",nodeType:"tool",phase:"done",label:"PRIVATE CHILD TEXT",details:{subAgentTraceEvent:true,subAgentRunId:"child-run",subAgentSeq:1,subAgentEventType:"tool.completed",traceDetails:{toolId:"read",toolCallId:"read-1",args:"PRIVATE ARGS"}}}));
  return {pendingEvidenceObservation:observation("fixture-site-maintenance")};
 });
 const conn=fixture([{text:"Final Main answer."}]);
 const requests:unknown[]=[];
 const result=await runNativeLoop({state:s,autoMatchedSkill:true,connection:{...conn,streamFn:(_model,context)=>{
  requests.push(structuredClone(context.messages));
  return conn.streamFn();
 }},agentId:"main",systemPrompt:"Mira",prompt:"Inspect the selected site",maxRequests:4,onEvent:e=>{events.push(e);}});
 expect(result).toMatchObject({status:"completed",requests:1,text:"Final Main answer."});
 expect(JSON.stringify(requests)).toContain("Evidence ref: observation:0");
 expect(JSON.stringify(requests)).not.toContain("toolsAdded");
 expect(child).toHaveBeenCalledTimes(1);expect(prepare).not.toHaveBeenCalled();
 expect(events.filter(e=>e.type==="delegation_start"||e.type==="child_activity"||e.type==="delegation_result").map(e=>e.type)).toEqual(["delegation_start","child_activity","delegation_result"]);
 expect(events.filter(e=>e.type==="completion").map(e=>e.status)).toEqual(["proof_frozen","delivered"]);
 expect(events.filter(e=>e.type==="text_delta").map(e=>e.delta).join("")).toBe("Final Main answer.");
 expect(JSON.stringify(events)).not.toContain("PRIVATE");
 expect(events.at(-1)).toMatchObject({type:"run_outcome",status:"completed"});
});
test("matched Skill lacking actual execution proof is not delivered as completed",async()=>{
 const s=matchedState();
 child.mockResolvedValue({pendingEvidenceObservation:observation("fixture-site-maintenance","completed",false)});
 expect(await dispatchPreparedNativeSkill(s)).toMatchObject({status:"failed"});
 expect(s.finalizationPacket).toBeUndefined();
});
test("unimplemented durable Skill approval is blocked rather than exposed as resumable",async()=>{
 const s=matchedState(),events:NativeMainAgentEvent[]=[];
 child.mockResolvedValue({pendingEvidenceObservation:observation("fixture-site-maintenance","needs_input"),pendingApproval:{id:"skill-approval",runId:s.runId,stepId:"subagent:fixture-site-maintenance",toolId:"edit",toolCallId:"exact",inputHash:"hash",reason:"Needs approval",createdAt:"2026-12-05T00:00:00Z"}});
 const result=await runNativeLoop({state:s,autoMatchedSkill:true,requireDurableApproval:true,connection:fixture([]),agentId:"main",systemPrompt:"Mira",prompt:"Inspect the selected site",maxRequests:4,onEvent:e=>{events.push(e);}});
 expect(result).toMatchObject({status:"blocked",requests:0});
 expect(result.checkpoint).toBeUndefined();
 expect(events.at(-1)).toMatchObject({type:"run_outcome",status:"blocked"});
 expect(s.blockedReason).toMatch(/Durable approval/);
});
