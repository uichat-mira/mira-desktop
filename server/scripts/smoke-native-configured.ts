/** Explicit real-model, read-only candidate smoke. The database and workspace
 * belong to this process. Only the existing authorized research connection is
 * used, with independent llm and agentTask role bindings. */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { initializeAuthDatabase } from "../src/db/auth.db";
import { initializeModelConfigDatabase } from "../src/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "../src/db/knowledge-base.db";
import { initializeRoleDatabase } from "../src/db/role.db";
import { initializeThreadDatabase } from "../src/db/thread.db";
import { modelConfigRepository } from "../src/db/repositories";
import { providerSettingsService } from "../src/services/provider-settings.service";
import { threadService } from "../src/services/thread.service";
import { clearHarnessRegistry,registerTool } from "../src/harness/registry";
import { readTool } from "../src/mcp/tools/read.tool";
import { listTool } from "../src/mcp/tools/list.tool";
import { agentRunStore } from "../src/agent/run-store";
import { createAgentGoal } from "../src/agent/nodes/goal-plan";
import { agentGraph } from "../src/agent/graph";
import { createConfiguredNativeCandidateOptions } from "../src/agent/native-loop/candidate";
import { isSuccessfulChildObservation } from "../src/agent/native-loop/completion";
import { startAgentRunControlLease,finishAgentRunControl,cancelAgentRunExecution } from "../src/agent/run-control";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import type { NativeMainAgentEvent } from "../src/agent/native-loop/events";

async function main(){
 assert.equal(process.env.DATABASE_URL,"file::memory:");
 const key=process.env.RESEARCH_API_KEY,baseUrl=process.env.RESEARCH_BASE_URL,id=process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
 if(!key||!baseUrl||!id)throw Error("Research connection is not configured");
 const url=new URL(baseUrl);assert.equal(url.protocol,"https:");assert.ok(!url.username&&!url.password&&!url.search&&!url.hash);
 initializeAuthDatabase();initializeModelConfigDatabase();initializeKnowledgeBaseDatabase();initializeRoleDatabase();initializeThreadDatabase();
 const connection=providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"Isolated role fixture",baseUrl,apiKey:key});
 for(const type of ["llm","agentTask"] as const)modelConfigRepository.upsertDefault({type,name:id,params:JSON.stringify({maxTokens:2048,contextWindow:128000,temperature:0.2}),providerConnectionId:connection.id,remoteModelId:id});
 const root=createTimestampedTestArtifactPath("workspace","native-configured");fs.mkdirSync(root,{recursive:true});
 const marker=crypto.randomUUID().slice(0,8),label="LABEL-"+crypto.randomUUID().slice(0,8);
 fs.writeFileSync(path.join(root,"note.txt"),marker+"\n");
 clearHarnessRegistry();registerTool(readTool);registerTool(listTool);
 const messages=[{role:"user" as const,content:"For the next verification, report my reference label "+label+"."},{role:"assistant" as const,content:"Understood."},{role:"user" as const,content:"Delegate one bounded read-only task to a Child Agent: read note.txt in this workspace and return the exact value. Do not perform the read yourself. Report that verified value and my earlier reference label."}];
 const requestContextMessages=[{role:"system" as const,content:"You are Mira. Answer the user naturally."}];
 const thread=threadService.createThread({userId:1,title:"Configured native smoke"}),goal=createAgentGoal(messages.at(-1)!.content);
 const run=agentRunStore.create({threadId:thread.id,userId:1,goal,runtimeInput:{messages,requestContextMessages,workspaceRoot:root}});
 agentRunStore.update(run.id,{status:"running"});
 const events:Array<NativeMainAgentEvent&{ms:number}>=[],started=performance.now();
 const configured=createConfiguredNativeCandidateOptions({runId:run.id,maxRequests:8,onEvent:e=>{events.push({...e,ms:Math.round(performance.now()-started)});}});
 const lease=startAgentRunControlLease(run.id),timer=setTimeout(()=>cancelAgentRunExecution(run.id),60000);
 try{
  const output=await agentGraph.run({runId:run.id,runControlLeaseId:lease.leaseId,threadId:thread.id,userId:1,goal,messages,requestContextMessages,workspaceRoot:root},configured);
  const child=output.evidence.observations.find(o=>o.stepId==="subagent:mira.generic-task"&&isSuccessfulChildObservation(o)&&o.facts.some(f=>f.includes(marker)));
  const activities=events.filter(e=>e.type==="child_activity");
  const delegated=events.find(e=>e.type==="delegation_result"&&e.status==="completed");
  const correlated=delegated?.type==="delegation_result"&&activities.length>0&&activities.every(e=>e.parentCallId===delegated.callId&&e.childRunId===delegated.childRunId);
  const pass=output.status==="completed"&&Boolean(child)&&output.answer.includes(marker)&&output.answer.includes(label)&&output.evidence.toolExecutions.length===0&&correlated&&events.every((e,i)=>e.sequence===i+1);
  const report={pass,status:output.status,terminalReason:output.terminalReason,model:configured.connection.model.id,scope:"actual configured Main/Child role resolution, canonical context preparation, real Pi and Harness, read-only isolated workspace; both roles explicitly bound to the same research model",markerMatches:output.answer.includes(marker),historyMatches:output.answer.includes(label),actualChildEvidence:Boolean(child),directToolCount:output.evidence.toolExecutions.length,correlated,activityCount:activities.length,requests:events.filter(e=>e.type==="message_end").length,usage:events.reduce((n,e)=>n+(e.type==="message_end"?e.totalTokens:0),0),elapsedMs:Math.round(performance.now()-started),events};
  const reportPath=createTimestampedTestArtifactPath("native-loop","configured-role",".json");fs.writeFileSync(reportPath,JSON.stringify(report,null,2),{mode:0o600});
  console.log(JSON.stringify({...report,events:undefined,report:reportPath}));if(!pass)process.exitCode=1;
 }finally{clearTimeout(timer);finishAgentRunControl(run.id,lease.leaseId);clearHarnessRegistry();}
}
main().catch(e=>{console.error("Configured candidate smoke failed:",e instanceof Error?e.name:"Unknown error");process.exitCode=1;});
