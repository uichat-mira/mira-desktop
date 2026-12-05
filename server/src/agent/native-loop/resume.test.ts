import fs from "node:fs";
import path from "node:path";
import { beforeEach,afterEach,test,expect } from "vitest";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients } from "@/db/index";
import { threadService } from "@/services/thread.service";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { clearHarnessRegistry,registerTool } from "@/harness/registry";
import { clearHarnessInvocations } from "@/harness/invocations";
import { editTool } from "@/mcp/tools/edit.tool";
import { readTool } from "@/mcp/tools/read.tool";
import { agentRunStore,configureAgentRunPersistence } from "../run-store";
import { createAgentGoal } from "../nodes/goal-plan";
import { agentGraph } from "../graph";
import { resumeApprovedAgentRun } from "../resume";
import { getAgentRuntimeCheckpoint } from "../runtime-checkpoint";
import { startAgentRunControlLease,finishAgentRunControl } from "../run-control";
import { call,fixture } from "./test-model-fixture";
import type { NativeCandidateOptions } from "./candidate";
import type { NativeMainAgentEvent } from "./events";

const oldDatabaseUrl=process.env.DATABASE_URL;
let root:string;
const args={path:"a.txt",edits:[{oldText:"ALPHA",newText:"ALPHABETA"}]};
beforeEach(()=>{
 root=createTimestampedTestArtifactPath("workspace","native-resume");fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(root,"a.txt"),"ALPHA 37\n");
 process.env.DATABASE_URL=`file:${path.join(root,"run.sqlite")}`;resetDatabaseClients();initializeAuthDatabase();initializeModelConfigDatabase();initializeKnowledgeBaseDatabase();initializeRoleDatabase();initializeThreadDatabase();
 agentRunStore.clear();configureAgentRunPersistence({create:r=>{agentRunRepository.createPersistedRun(r);},get:agentRunRepository.get.bind(agentRunRepository),update:agentRunRepository.update.bind(agentRunRepository),addObservation:agentRunRepository.addObservation.bind(agentRunRepository),complete:agentRunRepository.complete.bind(agentRunRepository)});
 clearHarnessRegistry();clearHarnessInvocations();registerTool(editTool);registerTool(readTool);
});
afterEach(()=>{configureAgentRunPersistence(undefined);agentRunStore.clear();resetDatabaseClients();clearHarnessInvocations();clearHarnessRegistry();if(oldDatabaseUrl)process.env.DATABASE_URL=oldDatabaseUrl;else delete process.env.DATABASE_URL;fs.rmSync(root,{recursive:true,force:true});});
const reopen=()=>{agentRunStore.clear();resetDatabaseClients();};
const options=(turns:Parameters<typeof fixture>[0],events:NativeMainAgentEvent[]=[],exposed=["edit","read"]):NativeCandidateOptions=>({connection:fixture(turns),systemPrompt:"Deterministic model transport",prompt:"Edit a.txt and verify",maxRequests:8,onEvent:e=>{events.push(e);},prepareContext:async()=>({toolExposure:{exposedTools:exposed,eligibleTools:exposed,toolMeta:[editTool,readTool].filter(t=>exposed.includes(t.definition.id)).map(({definition:d})=>({toolId:d.id,title:d.title,description:d.description,inputSchema:d.inputSchema,domain:d.domain,source:d.source,capabilities:d.capabilities}))}})});
const start=async(events:NativeMainAgentEvent[]=[],maxRequests=8)=>{
 const thread=threadService.createThread({userId:1,title:"Native approval fixture"});const goal=createAgentGoal("Edit a.txt and verify");const run=agentRunStore.create({threadId:thread.id,userId:1,goal,runtimeInput:{messages:[],workspaceRoot:root}});agentRunStore.update(run.id,{status:"running"});
 const lease=startAgentRunControlLease(run.id);
 try{
  const output=await agentGraph.run({runId:run.id,runControlLeaseId:lease.leaseId,threadId:thread.id,userId:1,goal,messages:[],workspaceRoot:root},{...options([{text:"<think>private</think>Editing.",calls:[call("edit-1","edit",args)]}],events),maxRequests});
  expect(output.status).toBe("waiting_approval");expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHA 37\n");
  return run;
 }finally{finishAgentRunControl(run.id,lease.leaseId);}
};
const proof=(goal:ReturnType<typeof createAgentGoal>)=>({reason:"Verified",completionProof:goal.successCriteria.map(criterion=>({criterion,evidenceRefs:["tool:0"]})),unresolvedGaps:[]});

test("durable AgentRun resumes exactly one real edit through the existing approval owner",async()=>{
 const events:NativeMainAgentEvent[]=[];const run=await start(events);const before=agentRunRepository.get(run.id)!;const checkpoint=getAgentRuntimeCheckpoint(before.runtimeInput)?.nativeMain;expect(checkpoint).toMatchObject({engine:"native-main",runId:run.id,nativeCallId:"edit-1",approvalId:before.pendingApproval?.id});expect(JSON.stringify(checkpoint)).not.toContain("private");
 reopen();await expect(resumeApprovedAgentRun(run.id)).rejects.toThrow(/original runtime owner/);expect(agentRunRepository.get(run.id)?.status).toBe("waiting_approval");
 const result=await resumeApprovedAgentRun(run.id,options([{calls:[call("complete-1","mira_complete_task",proof(run.goal))]},{text:"Edited a.txt."}],events));
 expect(result.output.status).toBe("completed");expect(result.output.evidence.toolExecutions.filter(e=>e.toolId==="edit")).toHaveLength(1);expect(result.output.evidence.toolExecutions[0].toolCallId).toBe(checkpoint?.frozenCallId);expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHABETA 37\n");
 expect(result.run?.approvedInvocations).toEqual([]);expect(getAgentRuntimeCheckpoint(result.run?.runtimeInput)).toBeUndefined();expect(events.map(e=>e.sequence)).toEqual(events.map((_,i)=>i+1));
 reopen();await expect(resumeApprovedAgentRun(run.id,options([]))).rejects.toThrow();expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHABETA 37\n");
});

test("modified persisted approval parameters never execute",async()=>{
 const run=await start();const waiting=agentRunRepository.get(run.id)!;agentRunRepository.update(run.id,{pendingApproval:{...waiting.pendingApproval!,input:{...args,path:"other.txt"}}});reopen();await expect(resumeApprovedAgentRun(run.id,options([]))).rejects.toThrow(/persisted waiting boundary/);expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHA 37\n");
});
test("revoked current scope cannot execute previously approved call",async()=>{
 const run=await start();reopen();const result=await resumeApprovedAgentRun(run.id,options([],[],["read"]));expect(result.output.status).toBe("blocked");expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHA 37\n");expect(result.run?.pendingApproval).toBeUndefined();
});
test.each(["cancelled","blocked"] as const)("terminal %s run cannot be resumed",async(status)=>{
 const run=await start();agentRunStore.complete(run.id,{status,pendingApproval:undefined,pendingToolCall:undefined});reopen();await expect(resumeApprovedAgentRun(run.id,options([]))).rejects.toThrow();expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHA 37\n");
});


test("concurrent duplicate approvals are rejected by the existing resume owner",async()=>{
 const run=await start();reopen();const next=options([{calls:[call("complete-1","mira_complete_task",proof(run.goal))]},{text:"Edited a.txt."}]);
 const first=resumeApprovedAgentRun(run.id,next);const duplicate=resumeApprovedAgentRun(run.id,options([]));
 const outcomes=await Promise.allSettled([first,duplicate]);expect(outcomes[0].status).toBe("fulfilled");expect(outcomes[1].status).toBe("rejected");expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHABETA 37\n");
});
test("identical subsequent tool request needs a new approval",async()=>{
 const run=await start();const original=agentRunRepository.get(run.id)?.pendingApproval?.id;reopen();const next=await resumeApprovedAgentRun(run.id,options([{calls:[call("edit-2","edit",args)]}]));
 expect(next.output.status).toBe("waiting_approval");expect(next.run?.pendingApproval?.id).not.toBe(original);expect(next.run?.approvedInvocations).toEqual([]);expect(next.output.evidence.toolExecutions).toHaveLength(1);expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHABETA 37\n");
});
test("exhausted request budget cannot resume a write",async()=>{
 const run=await start([],1);reopen();const result=await resumeApprovedAgentRun(run.id,{...options([]),maxRequests:1});expect(result.output.status).toBe("blocked");expect(result.output.terminalReason).toBe("budget_exhausted");expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHA 37\n");
});
