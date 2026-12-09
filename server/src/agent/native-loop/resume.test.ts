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
import { editTool } from "@/tools/native/edit.tool";
import { readTool } from "@/tools/native/read.tool";
import { agentRunStore,configureAgentRunPersistence } from "../run-store";
import { createAgentGoal } from "../nodes/goal-plan";
import { agentGraph } from "../graph";
import { resumeApprovedAgentRun } from "../resume";
import { getAgentRuntimeCheckpoint } from "../runtime-checkpoint";
import { startAgentRunControlLease,finishAgentRunControl } from "../run-control";
import { call,fixture } from "./test-model-fixture";
import { createConfiguredNativeCandidateOptions } from "./candidate";
import { resolvePiModel } from "@/skills/agent/pi-core";
import { providerSettingsService } from "@/services/provider-settings.service";
import { modelConfigRepository } from "@/db/repositories";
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

test("configured Main and Child resolve only their independent roles",()=>{
 const connection=providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"Role fixture",baseUrl:"https://fixture.invalid/v1",apiKey:"test-fixture-only"});
 const bind=(type:"llm"|"agentTask"|"task",remoteModelId:string)=>modelConfigRepository.upsertDefault({type,name:remoteModelId,params:JSON.stringify({maxTokens:512,temperature:0.2}),providerConnectionId:connection.id,remoteModelId});
 bind("task","small-fixture");
 expect(()=>createConfiguredNativeCandidateOptions({runId:"role-test",maxRequests:4,onEvent:()=>{}})).toThrow();
 expect(()=>resolvePiModel("agentTask")).toThrow();
 bind("llm","main-fixture");
 const main=createConfiguredNativeCandidateOptions({runId:"role-test",maxRequests:4,onEvent:()=>{}});
 expect(main.connection.model.id).toBe("main-fixture");
 expect(main.connection.bindingIdentity).toHaveLength(64);
 expect(()=>resolvePiModel("agentTask")).toThrow();
 bind("agentTask","child-fixture");
 const child=resolvePiModel("agentTask");
 expect(child.model.id).toBe("child-fixture");
 expect(child.bindingIdentity).not.toBe(main.connection.bindingIdentity);
 bind("llm","main-fixture");
 expect(createConfiguredNativeCandidateOptions({runId:"role-test",maxRequests:4,onEvent:()=>{}}).connection.bindingIdentity).toBe(main.connection.bindingIdentity);
 const second=providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"Other fixture",baseUrl:"https://other.invalid/v1",apiKey:"test-fixture-only"});
 modelConfigRepository.upsertDefault({type:"llm",name:"main-fixture",params:JSON.stringify({maxTokens:512,temperature:0.2}),providerConnectionId:second.id,remoteModelId:"main-fixture"});
 expect(createConfiguredNativeCandidateOptions({runId:"role-test",maxRequests:4,onEvent:()=>{}}).connection.bindingIdentity).not.toBe(main.connection.bindingIdentity);
});
test("approval resume refuses a different binding before consuming approval",async()=>{
 const run=await start();reopen();
 const original=agentRunRepository.get(run.id)!;
 const next=options([]);
 await expect(resumeApprovedAgentRun(run.id,{...next,connection:{...next.connection,bindingIdentity:"other-binding"}})).rejects.toThrow(/configuration mismatch/);
 expect(agentRunRepository.get(run.id)?.status).toBe("waiting_approval");
 expect(agentRunRepository.get(run.id)?.pendingApproval?.id).toBe(original.pendingApproval?.id);
 expect(fs.readFileSync(path.join(root,"a.txt"),"utf8")).toBe("ALPHA 37\n");
});

test("configured facade uses actual thread context and canonical capability preparation",async()=>{
 const connection=providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"Configured facade fixture",baseUrl:"https://fixture.invalid/v1",apiKey:"test-fixture-only"});
 modelConfigRepository.upsertDefault({type:"llm",name:"main-fixture",params:JSON.stringify({maxTokens:512,temperature:0.2}),providerConnectionId:connection.id,remoteModelId:"main-fixture"});
 const messages=[{role:"user" as const,content:"The label is ALPHA."},{role:"assistant" as const,content:"Understood."},{role:"user" as const,content:"What label did I tell you?"}];
 const requestContextMessages=[{role:"system" as const,content:"Mira role and memory fixture."}];
 const thread=threadService.createThread({userId:1,title:"Configured fixture"}),goal=createAgentGoal(messages.at(-1)!.content);
 const run=agentRunStore.create({threadId:thread.id,userId:1,goal,runtimeInput:{messages,requestContextMessages,workspaceRoot:root}});
 agentRunStore.update(run.id,{status:"running"});
 const lease=startAgentRunControlLease(run.id);
 const configured=createConfiguredNativeCandidateOptions({runId:run.id,maxRequests:4,completionBasis:"conversation",onEvent:()=>{}});
 const transport=fixture([{calls:[call("complete-1","mira_complete_task",{reason:"Conversation supplied the value",completionProof:goal.successCriteria.map(criterion=>({criterion,evidenceRefs:[]})),unresolvedGaps:[]})]},{text:"ALPHA"}]);
 const requests:unknown[]=[];
 try{
  const result=await agentGraph.run({runId:run.id,runControlLeaseId:lease.leaseId,threadId:thread.id,userId:1,goal,messages,requestContextMessages,workspaceRoot:root},{...configured,connection:{...configured.connection,streamFn:(model,context)=>{requests.push({modelId:model.id,messages:structuredClone(context.messages)});return transport.streamFn();}}});
  expect(result.status).toBe("completed");
  expect(result.answer).toBe("ALPHA");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({modelId:"main-fixture"});
  const initial=JSON.stringify(requests[0]);
  expect(initial).toContain("Mira role and memory fixture.");
  expect(initial).toContain("The label is ALPHA.");
  expect(initial).toContain("What label did I tell you?");
  expect(initial).toContain("mira_complete_task");
  expect(result.evidence.toolExecutions).toHaveLength(0);
 }finally{finishAgentRunControl(run.id,lease.leaseId);}
});
