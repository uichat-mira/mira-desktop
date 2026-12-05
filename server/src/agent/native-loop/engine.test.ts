import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { clearHarnessRegistry, registerTool } from "@/harness/registry";
import { clearHarnessInvocations } from "@/harness/invocations";
import { readTool } from "@/mcp/tools/read.tool";
import { editTool } from "@/mcp/tools/edit.tool";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { createAgentGoal } from "../nodes/goal-plan";
import { createInitialAgentGraphState } from "../graph/state";
import { executeGovernedNativeAction } from "./governed-action";
import { runNativeLoop } from "./engine";
import type { NativeMainAgentEvent } from "./events";
import { startAgentRunControlLease, finishAgentRunControl } from "../run-control";

const model: Model<"openai-completions"> = {id:"fixture",name:"fixture",api:"openai-completions",provider:"openai",baseUrl:"https://fixture.invalid/v1",reasoning:false,input:["text"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:8192,maxTokens:512};
const usage = {input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
let workspace: string;
beforeEach(() => {clearHarnessRegistry();clearHarnessInvocations();registerTool(readTool);registerTool(editTool);workspace=createTimestampedTestArtifactPath("workspace","native-loop");fs.mkdirSync(workspace,{recursive:true});fs.writeFileSync(path.join(workspace,"a.txt"),"ALPHA 37\n");});
afterEach(()=>{clearHarnessInvocations();clearHarnessRegistry();fs.rmSync(workspace,{recursive:true,force:true});});
const stateFor=(exposed:string[]=[],visible=[readTool,editTool])=> {
 const state=createInitialAgentGraphState({runId:crypto.randomUUID(),threadId:"native-test",userId:1,goal:createAgentGoal("Inspect a.txt"),messages:[],workspaceRoot:workspace});
 state.toolExposure={exposedTools:exposed,eligibleTools:visible.map(t=>t.definition.id),toolMeta:visible.map(({definition:d})=>({toolId:d.id,title:d.title,description:d.description,domain:d.domain,source:d.source,capabilities:d.capabilities,...(exposed.includes(d.id)?{inputSchema:d.inputSchema}:{})}))};return state;
};
type Call={type:"toolCall";id:string;name:string;arguments:Record<string,unknown>};
const call=(id:string,name:string,args:Record<string,unknown>):Call=>({type:"toolCall",id,name,arguments:args});
const fixture=(turns:Array<{text?:string;calls?:Call[]}>)=> {
 let count=0;return {model,getApiKey:()=>"fixture-only",streamFn:()=> {
  const item=turns[count++];if(!item)throw Error("Unexpected fixture turn");
  const stream=createAssistantMessageEventStream();const message:AssistantMessage={role:"assistant",content:[],api:model.api,provider:model.provider,model:model.id,usage,stopReason:item.calls?.length?"toolUse":"stop",timestamp:Date.now()};
  queueMicrotask(()=>{stream.push({type:"start",partial:message});if(item.text){message.content.push({type:"text",text:""});stream.push({type:"text_start",contentIndex:0,partial:message});for(const delta of [item.text.slice(0,3),item.text.slice(3)]){(message.content[0] as {type:"text";text:string}).text+=delta;stream.push({type:"text_delta",contentIndex:0,delta,partial:message});}stream.push({type:"text_end",contentIndex:0,content:item.text,partial:message});}for(const c of item.calls??[]){const contentIndex=message.content.length;message.content.push(c);stream.push({type:"toolcall_start",contentIndex,partial:message});stream.push({type:"toolcall_end",contentIndex,toolCall:c,partial:message});}stream.push({type:"done",reason:item.calls?.length?"toolUse":"stop",message});stream.end();});return stream;
 }};
};
const run=async(state:ReturnType<typeof stateFor>,turns:Parameters<typeof fixture>[0],maxRequests=6,completionBasis?:"evidence"|"conversation")=>{const events:NativeMainAgentEvent[]=[];const result=await runNativeLoop({state,connection:fixture(turns),agentId:"main",systemPrompt:"Test native transport only",prompt:"Inspect a.txt",maxRequests,completionBasis,onEvent:e=>{events.push(e);}});return {result,events};};

test("metadata disclosure does not execute; fresh native read traverses real Harness and commits evidence",async()=>{
 const state=stateFor();const {result,events}=await run(state,[{text:"<think>private</think>Checking.",calls:[call("c1","read",{})]},{calls:[call("c2","read",{path:"a.txt"})]},{text:"ALPHA 37"}]);
 expect(result).toMatchObject({status:"terminal_candidate",text:"ALPHA 37",requests:3});
 expect(state.evidence?.toolExecutions).toHaveLength(1);expect(state.evidence?.toolExecutions[0]).toMatchObject({toolId:"read",status:"completed",args:{path:"a.txt"}});expect(JSON.stringify(state.evidence)).toContain("ALPHA 37");
 expect(state.toolExposure?.exposedTools).toContain("read");expect(events.map(e=>e.sequence)).toEqual(events.map((_,i)=>i+1));expect(JSON.stringify(events)).not.toContain("private");expect(events.findIndex(e=>e.type==="text_delta")).toBeLessThan(events.findIndex(e=>e.type==="tool_start"));expect(events.filter(e=>e.type==="tool_start")).toHaveLength(2);
 expect(events.filter(e=>e.type==="governed_action")).toMatchObject([{callId:"c1",status:"disclosed"},{callId:"c2",status:"completed",frozenCallId:state.evidence?.toolExecutions[0]?.toolCallId}]);
});
test("canonical policy stops real edit before any file mutation",async()=>{
 const state=stateFor(["edit"]);const args={path:"a.txt",edits:[{oldText:"ALPHA",newText:"BETA"}]};const {result,events}=await run(state,[{calls:[call("c1","edit",args)]}]);
 expect(result.status).toBe("waiting_approval");expect(events.filter(e=>e.type==="governed_action")).toMatchObject([{callId:"c1",status:"waiting_approval",frozenCallId:state.pendingApproval?.toolCallId}]);expect(state.pendingApproval).toMatchObject({toolId:"edit",input:args,inputHash:state.pendingToolCall?.inputHash});expect(fs.readFileSync(path.join(workspace,"a.txt"),"utf8")).toBe("ALPHA 37\n");expect(state.evidence?.toolExecutions??[]).toHaveLength(0);
});
test("rejects complete multi-call batch before either execution",async()=>{
 const state=stateFor(["read","edit"]);const {result}=await run(state,[{calls:[call("c1","read",{path:"a.txt"}),call("c2","edit",{path:"a.txt",edits:[{oldText:"ALPHA",newText:"BETA"}]})]}]);expect(result.status).toBe("blocked");expect(state.pendingApproval).toBeUndefined();expect(state.evidence?.toolExecutions??[]).toHaveLength(0);
});
test("out-of-view and invalid canonical schema do not execute",async()=>{
 const state=stateFor(["read"],[readTool]);expect((await executeGovernedNativeAction(state,{toolId:"edit",args:{}})).status).toBe("failed");expect((await executeGovernedNativeAction(state,{toolId:"read",args:{path:123}})).status).toBe("failed");expect(state.evidence?.toolExecutions??[]).toHaveLength(0);
});
test("request budget terminates before a second model call",async()=>{const state=stateFor(["read"]);const {result}=await run(state,[{calls:[call("c1","read",{path:"a.txt"})]}],1);expect(result).toMatchObject({status:"budget_exhausted",requests:1});});
test("cancelled lease prevents provider invocation",async()=>{const state=stateFor();const lease=startAgentRunControlLease(state.runId);state.runControlLeaseId=lease.leaseId;finishAgentRunControl(state.runId,lease.leaseId);const {result}=await run(state,[]);expect(result).toMatchObject({status:"cancelled",requests:0});});

test("direct response remains a candidate, not a completion verdict",async()=>{const state=stateFor();const {result,events}=await run(state,[{text:"Hello."}]);expect(result).toMatchObject({status:"terminal_candidate",text:"Hello.",requests:1});expect(state.terminalReason).toBeUndefined();expect(state.finalizationPacket).toBeUndefined();expect(events.filter(e=>e.type==="governed_action")).toHaveLength(0);});

const proof=(state:ReturnType<typeof stateFor>,refs:string[],gaps:string[]=[])=>({reason:"Work complete",completionProof:(state.currentTaskFrame?.completionCriteria??state.goal.successCriteria).map(criterion=>({criterion,evidenceRefs:refs})),unresolvedGaps:gaps});

test("completion is frozen from committed evidence and delivered separately",async()=>{
 const state=stateFor(["read"]);const {result,events}=await run(state,[{calls:[call("c1","read",{path:"a.txt"})]},{calls:[call("c2","mira_complete_task",proof(state,["tool:0"]))]},{text:"ALPHA 37"}]);
 expect(result).toMatchObject({status:"completed",text:"ALPHA 37",requests:3});expect(state.terminalReason).toBe("completed");expect(Object.isFrozen(state.finalizationPacket)).toBe(true);expect(events.filter(e=>e.type==="completion").map(e=>e.status)).toEqual(["proof_frozen","delivered"]);expect(state.evidence?.toolExecutions).toHaveLength(1);
});
test.each(["tool:9","observation:0",""])("fabricated or administrative evidence ref %s cannot finalize",async(ref)=>{
 const state=stateFor(["read"]);const {result,events}=await run(state,[{calls:[call("c1","mira_complete_task",proof(state,ref?[ref]:[]))]},{text:"I cannot verify the work."}]);expect(result.status).toBe("terminal_candidate");expect(state.finalizationPacket).toBeUndefined();expect(events.filter(e=>e.type==="completion")).toMatchObject([{status:"rejected"}]);
});
test("unresolved gaps cannot finalize even with committed successful evidence",async()=>{
 const state=stateFor(["read"]);const {result}=await run(state,[{calls:[call("c1","read",{path:"a.txt"})]},{calls:[call("c2","mira_complete_task",proof(state,["tool:0"],["Missing other source"]))]},{text:"Incomplete."}]);expect(result.status).toBe("terminal_candidate");expect(state.finalizationPacket).toBeUndefined();
});
test("failed tool result cannot serve as proof",async()=>{
 const state=stateFor(["read"]);state.evidence={toolExecutions:[{toolId:"read",args:{path:"a.txt"},status:"failed",startedAt:"2026-12-05T00:00:00Z",finishedAt:"2026-12-05T00:00:01Z"}],observations:[],retrievals:[]};const {result}=await run(state,[{calls:[call("c1","mira_complete_task",proof(state,["tool:0"]))]},{text:"Incomplete."}]);expect(result.status).toBe("terminal_candidate");expect(state.finalizationPacket).toBeUndefined();
});
test("ask-user delivers actual question without calling another model",async()=>{
 const state=stateFor();const {result}=await run(state,[{calls:[call("c1","mira_request_input",{question:"Which file?",reason:"Missing path"})]}]);expect(result).toMatchObject({status:"waiting_user",text:"Which file?",requests:1});expect(state.terminalReason).toBe("waiting_user");
});
test("completion proof cannot authorize another invocation",async()=>{
 const state=stateFor(["read","edit"]);const {result}=await run(state,[{calls:[call("c1","read",{path:"a.txt"})]},{calls:[call("c2","mira_complete_task",proof(state,["tool:0"]))]},{calls:[call("c3","edit",{path:"a.txt",edits:[{oldText:"ALPHA",newText:"BETA"}]})]}]);expect(result.status).not.toBe("completed");expect(state.pendingApproval).toBeUndefined();expect(fs.readFileSync(path.join(workspace,"a.txt"),"utf8")).toBe("ALPHA 37\n");expect(state.evidence?.toolExecutions).toHaveLength(1);
});


test("explicit conversation basis permits a proof without invented evidence",async()=>{
 const state=stateFor([],[]);const {result}=await run(state,[{calls:[call("c1","mira_complete_task",proof(state,[]))]},{text:"Hello."}],6,"conversation");expect(result).toMatchObject({status:"completed",text:"Hello.",requests:2});expect(state.evidence?.toolExecutions??[]).toHaveLength(0);expect(state.finalizationPacket?.completionProof.every(p=>p.evidenceRefs.length===0)).toBe(true);
});
test("unknown or duplicate criteria cannot replace the canonical task criteria",async()=>{
 const state=stateFor(["read"]);const proposal=proof(state,["tool:0"]);proposal.completionProof[1].criterion=proposal.completionProof[0].criterion;
 const {result,events}=await run(state,[{calls:[call("c1","read",{path:"a.txt"})]},{calls:[call("c2","mira_complete_task",proposal)]},{text:"Unverified."}]);expect(result.status).not.toBe("completed");expect(state.finalizationPacket).toBeUndefined();expect(events.filter(e=>e.type==="completion")).toMatchObject([{status:"rejected"}]);
});
test("conversation basis does not waive proof once real tool evidence exists",async()=>{
 const state=stateFor(["read"]);const {result}=await run(state,[{calls:[call("c1","read",{path:"a.txt"})]},{calls:[call("c2","mira_complete_task",proof(state,[]))]},{text:"Unverified."}],6,"conversation");expect(result.status).not.toBe("completed");expect(state.finalizationPacket).toBeUndefined();expect(state.evidence?.toolExecutions).toHaveLength(1);
});
