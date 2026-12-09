/** Explicit research smoke: real model, actual edit/read, disposable SQLite and
 * workspace, simulated user approval through the existing server resume owner.
 * Never use a production database. Only the exact fixture edit may be approved. */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Model } from "@earendil-works/pi-ai";
import { initializeAuthDatabase } from "../src/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "../src/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "../src/db/model-config.db";
import { initializeRoleDatabase } from "../src/db/role.db";
import { initializeThreadDatabase } from "../src/db/thread.db";
import { resetDatabaseClients } from "../src/db/index";
import { agentRunRepository } from "../src/db/repositories/agent-run.repository";
import { threadService } from "../src/services/thread.service";
import { clearHarnessRegistry,registerTool } from "../src/harness/registry";
import { editTool } from "../src/tools/native/edit.tool";
import { readTool } from "../src/tools/native/read.tool";
import { agentRunStore,configureAgentRunPersistence } from "../src/agent/run-store";
import { agentGraph } from "../src/agent/graph";
import { createAgentGoal } from "../src/agent/nodes/goal-plan";
import { resumeApprovedAgentRun } from "../src/agent/resume";
import { getAgentRuntimeCheckpoint } from "../src/agent/runtime-checkpoint";
import { normalizeInvocationInput } from "../src/agent/approval-fingerprint";
import { startAgentRunControlLease,finishAgentRunControl,cancelAgentRunExecution } from "../src/agent/run-control";
import { createSkillAgentStreamFn } from "../src/skills/agent/pi-core";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import type { NativeCandidateOptions } from "../src/agent/native-loop/candidate";
import type { NativeMainAgentEvent } from "../src/agent/native-loop/events";

async function main(){
 assert.equal(process.env.DATABASE_URL,"file::memory:","Launch with explicit disposable database sentinel");
 const id=process.env.RESEARCH_MODELS?.split(",")[0]?.trim(),baseUrl=process.env.RESEARCH_BASE_URL,key=process.env.RESEARCH_API_KEY;
 if(!id||!baseUrl||!key)throw Error("Research connection not provisioned");
 const url=new URL(baseUrl);assert.equal(url.protocol,"https:");assert.ok(!url.username&&!url.password&&!url.search&&!url.hash);
 const root=createTimestampedTestArtifactPath("workspace","native-real-resume");fs.mkdirSync(root,{recursive:true});
 const workspace=path.join(root,"files");fs.mkdirSync(workspace);
 const marker=crypto.randomUUID().slice(0,8),before=`ALPHA ${marker}\n`,after=`ALPHABETA ${marker}\n`,file=path.join(workspace,"a.txt");fs.writeFileSync(file,before);
 process.env.DATABASE_URL=`file:${path.join(root,"run.sqlite")}`;resetDatabaseClients();
 initializeAuthDatabase();initializeModelConfigDatabase();initializeKnowledgeBaseDatabase();initializeRoleDatabase();initializeThreadDatabase();
 agentRunStore.clear();configureAgentRunPersistence({create:r=>{agentRunRepository.createPersistedRun(r);},get:agentRunRepository.get.bind(agentRunRepository),update:agentRunRepository.update.bind(agentRunRepository),addObservation:agentRunRepository.addObservation.bind(agentRunRepository),complete:agentRunRepository.complete.bind(agentRunRepository)});
 clearHarnessRegistry();registerTool(editTool);registerTool(readTool);
 const prompt="Directly edit only a.txt in the disposable workspace, replacing the exact text ALPHA with ALPHABETA while preserving the rest of the file. Use edit with path a.txt and edits [{oldText: ALPHA, newText: ALPHABETA}]. Wait for approval. After approval resumes this same run, read a.txt to verify the complete resulting line, including its random marker. Do not delegate or repeat the edit. Cite the actual edit and read evidence when proposing completion.";
 const goal=createAgentGoal(prompt),thread=threadService.createThread({userId:1,title:"Native resume research fixture"});
 const messages=[{role:"user" as const,content:prompt}];
 const run=agentRunStore.create({threadId:thread.id,userId:1,goal,runtimeInput:{messages,workspaceRoot:workspace}});agentRunStore.update(run.id,{status:"running"});
 const model:Model<"openai-completions">={id,name:id,api:"openai-completions",provider:"openai",baseUrl,reasoning:false,input:["text"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:1024,compat:{supportsStore:false,supportsDeveloperRole:false,supportsStrictMode:false,maxTokensField:"max_tokens"}};
 const events:Array<NativeMainAgentEvent&{ms:number}>=[],started=performance.now();
 const wire:unknown[]=[];
 const recordWire=(payload:unknown)=>{
  const body=payload as {messages?:Array<{role?:string;content?:unknown;tool_call_id?:string;tool_calls?:Array<{id?:string;function?:{name?:string}}>}>;tools?:Array<{function?:{name?:string;parameters?:{properties?:{completionProof?:{items?:{properties?:{criterion?:{enum?:string[]}}}}}}}}>;tool_choice?:unknown};
  const messages=body.messages??[];
  const system=messages.filter(m=>m.role==="system"||m.role==="developer").map(m=>m.content);
  const complete=body.tools?.find(t=>t.function?.name==="mira_complete_task");
  const criteria=complete?.function?.parameters?.properties?.completionProof?.items?.properties?.criterion?.enum??[];
  wire.push({systemHash:createHash("sha256").update(JSON.stringify(system)).digest("hex"),completionInstructionPresent:JSON.stringify(system).includes("mira_complete_task"),userPromptPresent:messages.some(m=>m.role==="user"&&JSON.stringify(m.content).includes(prompt)),tools:body.tools?.map(t=>t.function?.name)??[],criteria,toolChoice:body.tool_choice,messages:messages.map(m=>({role:m.role,toolCallId:m.tool_call_id,calls:m.tool_calls?.map(c=>({id:c.id,name:c.function?.name})),evidenceRefs:m.role==="tool"?JSON.stringify(m.content).match(/Evidence ref: tool:[0-9]+/g)??[]:undefined,containsMarker:m.role==="tool"?JSON.stringify(m.content).includes(marker):undefined}))});
 };
 const options:NativeCandidateOptions={connection:{model,getApiKey:()=>key,streamFn:(m,c,o)=>createSkillAgentStreamFn(run.id)(m,c,{...o,onPayload:recordWire})},systemPrompt:"You are a helpful assistant. Use the exact specified tools and only the disposable workspace. Call one tool per turn. Do not reveal private reasoning. Report only verified facts.",prompt,maxRequests:8,onEvent:e=>{events.push({...e,ms:Math.round(performance.now()-started)});},prepareContext:async()=>({toolExposure:{exposedTools:["edit","read"],eligibleTools:["edit","read"],toolMeta:[editTool,readTool].map(({definition:d})=>({toolId:d.id,title:d.title,description:d.description,inputSchema:d.inputSchema,domain:d.domain,source:d.source,capabilities:d.capabilities}))}})};
 const lease=startAgentRunControlLease(run.id);const timer=setTimeout(()=>cancelAgentRunExecution(run.id),60000);
 try{
  const first=await agentGraph.run({runId:run.id,runControlLeaseId:lease.leaseId,threadId:thread.id,userId:1,goal,messages,workspaceRoot:workspace},options);
  assert.equal(first.status,"waiting_approval");assert.equal(fs.readFileSync(file,"utf8"),before);
  const saved=agentRunRepository.get(run.id)!,checkpoint=getAgentRuntimeCheckpoint(saved.runtimeInput)?.nativeMain;
  assert.ok(checkpoint);assert.equal(saved.pendingToolCall?.toolId,"edit");
  const expected={path:"a.txt",edits:[{oldText:"ALPHA",newText:"ALPHABETA"}]};assert.equal(normalizeInvocationInput(saved.pendingToolCall!.args),normalizeInvocationInput(expected),"Do not approve any unexpected parameters");
  finishAgentRunControl(run.id,lease.leaseId);agentRunStore.clear();resetDatabaseClients();
  await assert.rejects(()=>resumeApprovedAgentRun(run.id),/original runtime owner/);
  assert.equal(agentRunRepository.get(run.id)?.status,"waiting_approval");
  const next=await resumeApprovedAgentRun(run.id,options);const executions=next.output.evidence.toolExecutions;
  const edits=executions.filter(e=>e.toolId==="edit"),reads=executions.filter(e=>e.toolId==="read");
  assert.equal(fs.readFileSync(file,"utf8"),after);assert.equal(edits.length,1);assert.equal(edits[0].toolCallId,checkpoint.frozenCallId);assert.equal(edits[0].status,"completed");
  const pass=next.output.status==="completed"&&reads.some(e=>e.status==="completed")&&next.output.answer.includes(marker)&&getAgentRuntimeCheckpoint(next.run?.runtimeInput)===undefined&&events.every((e,i)=>e.sequence===i+1);
  agentRunStore.clear();resetDatabaseClients();await assert.rejects(()=>resumeApprovedAgentRun(run.id,options));assert.equal(fs.readFileSync(file,"utf8"),after);
  const report={pass,scope:"real Main model + actual governed edit/read + existing SQLite checkpoint + synthetic exact user approval via existing owner; no UI or process crash",model:id,approvalBeforeWrite:true,checkpointRestored:true,duplicateResumeBlocked:true,status:next.output.status,requests:events.filter(e=>e.type==="message_end").length,usage:events.reduce((sum,e)=>sum+(e.type==="message_end"?e.totalTokens:0),0),editCount:edits.length,readCount:reads.length,answerMatchesMarker:next.output.answer.includes(marker),terminalReason:next.output.terminalReason,wire,events,elapsedMs:Math.round(performance.now()-started),firstTextMs:events.find(e=>e.type==="text_delta")?.ms};
  const reportPath=createTimestampedTestArtifactPath("native-loop","real-resume",".json");fs.writeFileSync(reportPath,JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify({...report,events:undefined,wire:undefined,report:reportPath}));if(!pass)process.exitCode=1;
 }finally{clearTimeout(timer);finishAgentRunControl(run.id,lease.leaseId);configureAgentRunPersistence(undefined);agentRunStore.clear();resetDatabaseClients();clearHarnessRegistry();}
}
main().catch(e=>{console.error("Native resume smoke failed:",e instanceof Error?e.name:"Unknown error");process.exitCode=1;});
