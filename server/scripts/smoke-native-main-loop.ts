/** AGT-076 isolated real-model smoke. Run with an explicitly provisioned research
 * connection and disposable DATABASE_URL. No existing application DB or credentials. */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { type Model } from "@earendil-works/pi-ai";
import { createSkillAgentStreamFn } from "../src/skills/agent/pi-core";
import { registerTool, clearHarnessRegistry } from "../src/harness/registry";
import { readTool } from "../src/mcp/tools/read.tool";
import { listTool } from "../src/mcp/tools/list.tool";
import { createInitialAgentGraphState } from "../src/agent/graph/state";
import { createAgentGoal } from "../src/agent/nodes/goal-plan";
import { runNativeLoop } from "../src/agent/native-loop/engine";
import type { NativeMainAgentEvent } from "../src/agent/native-loop/events";
import { startAgentRunControlLease, finishAgentRunControl } from "../src/agent/run-control";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";

async function main(){
 const key=process.env.RESEARCH_API_KEY, id=process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
 const baseUrl=process.env.RESEARCH_BASE_URL;
 if(!key||!id||!baseUrl)throw Error("Research configuration incomplete");
 const url=new URL(baseUrl);assert.equal(url.protocol,"https:");assert.ok(!url.username&&!url.password&&!url.search&&!url.hash);
 const root=createTimestampedTestArtifactPath("workspace","native-real-model");fs.mkdirSync(root,{recursive:true});
 const code=crypto.randomUUID().slice(0,8);fs.writeFileSync(path.join(root,"stock.txt"),`SKU Z inventory 37; verification code ${code}\n`);
 clearHarnessRegistry();registerTool(readTool);registerTool(listTool);
 const model:Model<"openai-completions">={id,name:id,api:"openai-completions",provider:"openai",baseUrl,reasoning:false,input:["text"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:1024,compat:{supportsStore:false,supportsDeveloperRole:false,supportsStrictMode:false,maxTokensField:"max_tokens"}};
 const conversation = process.argv.includes("--conversation");
 const prompt=conversation?"What is 7 + 5? Answer with the number and no tool lookup.":"List the current workspace root (relative path dot, includeIgnored=true because this disposable fixture lives in a Git-ignored test directory), then read the file you find. Do not search for another directory. Report its stock quantity and exact verification code, with the evidence refs. Never guess.";
 const state=createInitialAgentGraphState({runId:crypto.randomUUID(),threadId:"native-research",userId:1,goal:createAgentGoal(prompt),messages:[{role:"user",content:prompt}],workspaceRoot:root});
 // Deliberately bounded fixture capability view, not production prepareContext.
 // Only these two actual tools may be disclosed/executed in this smoke.
 state.toolExposure=conversation?{exposedTools:[],eligibleTools:[],toolMeta:[]}:{exposedTools:["list"],eligibleTools:["list","read"],toolMeta:[listTool,readTool].map(({definition:d})=>({toolId:d.id,title:d.title,description:d.description,domain:d.domain,source:d.source,capabilities:d.capabilities,...(d.id==="list"?{inputSchema:d.inputSchema}:{})}))};
 const lease=startAgentRunControlLease(state.runId);state.runControlLeaseId=lease.leaseId;const events:Array<NativeMainAgentEvent & {ms:number}>=[];const wire:Array<unknown>=[];const started=performance.now();const timer=setTimeout(()=>{import("../src/agent/run-control").then(m=>m.cancelAgentRunExecution(state.runId));},60000);
 try{
  const result=await runNativeLoop({state,connection:{model,getApiKey:()=>key,streamFn:(m,c,o)=>createSkillAgentStreamFn(state.runId)(m,c,{...o,onPayload:payload=>{const tools=(payload as {tools?:Array<{function?:{name?:string;parameters?:{required?:string[];properties?:Record<string,unknown>}}}>}).tools??[];wire.push(tools.map(t=>({name:t.function?.name,required:t.function?.parameters?.required,keys:Object.keys(t.function?.parameters?.properties??{})})));}})},agentId:state.runId+":main",systemPrompt:"You are a helpful assistant. Establish the facts from tools. You may communicate briefly when useful or work silently. Call only one tool per turn. Metadata-only tools require an empty call to disclose schema; then invoke the disclosed tool with its arguments. Do not expose private reasoning.",prompt,maxRequests:10,completionBasis:conversation?"conversation":"evidence",onEvent:e=>{events.push({...e,ms:Math.round(performance.now()-started)});}});
  const tools=state.evidence?.toolExecutions.map(e=>({toolId:e.toolId,status:e.status,callId:e.toolCallId,inputHash:e.inputHash}))??[];
  const pass=result.status==="completed"&&(conversation?/\b12\b/.test(result.text)&&tools.length===0:result.text.includes(code)&&result.text.includes("37")&&tools.some(t=>t.toolId==="list"&&t.status==="completed")&&tools.some(t=>t.toolId==="read"&&t.status==="completed")&&state.toolExposure.exposedTools.includes("read"));
  const usage=events.filter(e=>e.type==="message_end").reduce((sum,e)=>sum+(e.type==="message_end"?e.totalTokens:0),0);
  const report={pass,usage,proof:state.finalizationPacket,terminalReason:state.terminalReason,scope:conversation?"real model conversation-only completion; no execution evidence":"real model and real governed read/list; bounded fixture exposure, completion proof checked, no resume acceptance",model:id,result,tools,events,wire,diagnostic:{error:state.errorMessage,source:state.errorSourceNodeId,blocked:state.blockedReason,schema:state.schemaReplanDiagnostics?.schemaError,policy:state.policyDecision?.type},elapsedMs:Math.round(performance.now()-started)};
  const file=createTimestampedTestArtifactPath("native-loop","real-model",".json");fs.writeFileSync(file,JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify({pass,usage,model:id,result,tools,wire,proof:state.finalizationPacket,diagnostic:report.diagnostic,elapsedMs:report.elapsedMs,firstTextMs:events.find(e=>e.type==="text_delta")?.ms,report:file}));if(!pass)process.exitCode=1;
 }finally{clearTimeout(timer);finishAgentRunControl(state.runId,lease.leaseId);clearHarnessRegistry();}
}
main().catch(e=>{console.error("Native smoke failed:",e instanceof Error?e.name:"Unknown error");process.exitCode=1;});
