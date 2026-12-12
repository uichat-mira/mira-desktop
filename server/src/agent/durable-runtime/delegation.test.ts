import { HOST_REQUEST_BUDGET } from "../request-budget/host-policy";
import type { RequestBudgetPolicy } from "../request-budget/policy";
import { ConversationRequestBudgetDoc } from "./request-budget";
import sharp from "sharp";
import { initializeExternalMcpDatabase,createExternalMcpServer,connectExternalMcpServer,discoverExternalMcpServer,updateExternalMcpAccess,clearExternalMcpServers } from "@/mcp/external";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import { getToolImplementation } from "@/harness/registry";
import { createPublicMessageProjection, parseDurablePublicFrame, publicMessageParts, reducePublicFrame } from "@ui-chat-mira/core/durable-events";
import { assistantDurablePublicChunk } from "@/services/chat-stream-events";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Harness, createRegistry, ReadOnlySession, AssistantEntry, UsageDoc, type Cursor } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { BACKGROUND_CONTEXT as trajectoryContext } from "@earendil-works/chord/context";
import { nativeRunAccounting } from "./accounting";
import path from "node:path";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import { providerProxyService } from "@/services/provider-proxy.service/index.js";
import { createModels } from "pi-ai-durable";
import { fauxProvider, fauxToolCall, fauxAssistantMessage, fauxText, fauxThinking } from "pi-ai-durable/providers/faux";
import { clearHarnessRegistry, registerTool } from "@/harness/registry";
import { clearHarnessInvocations } from "@/harness/invocations";
import { grepTool } from "@/tools/native/grep.tool";
import { readTool } from "@/tools/native/read.tool";
import { listTool } from "@/tools/native/list.tool";
import { editTool } from "@/tools/native/edit.tool";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients, getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { agentRunStore, configureAgentRunPersistence } from "../run-store";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../run-control";
import { createAgentGoal } from "../run-goal";
import { openPreparedDurableMain } from "./candidate";
import type { Model } from "pi-ai-durable";
import { openDurableCandidate } from "./session";
import { discoverNativeSkills } from "./skill";
import { readScopedSkill } from "@/skills/native-read";
import { createPublicProjection, type DurablePublicFrame, type DurablePublicSink, type PublicActivity } from "./public-events";
import { ToolResultEntry, type CommitPublication, type ConversationId } from "@earendil-works/pi-durable";
import type { AgentToolExposureState } from "../types";
import { registerToolRuntimeReadiness, unregisterToolRuntimeReadiness } from "@/harness/runtime-readiness";

let root: string;
const priorDb = process.env.DATABASE_URL;
const tools = [readTool, listTool, editTool, grepTool];
const marker = "MIRA-078-FIXTURE";
beforeEach(() => {
  root = createTimestampedTestArtifactPath("durable", "governance");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "note.txt"), marker);
  process.env.DATABASE_URL = "file:" + path.join(root, "application.sqlite");
  resetDatabaseClients();
  initializeAuthDatabase(); initializeModelConfigDatabase(); initializeKnowledgeBaseDatabase();
  initializeRoleDatabase(); initializeThreadDatabase();
  agentRunStore.clear();
  configureAgentRunPersistence({
    create: run => { agentRunRepository.createPersistedRun(run); },
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
    complete: agentRunRepository.complete.bind(agentRunRepository),
  });
  clearHarnessRegistry(); clearHarnessInvocations();
  tools.forEach(tool => registerTool(tool));
});
afterEach(() => {
  unregisterToolRuntimeReadiness("edit");
  configureAgentRunPersistence(undefined); agentRunStore.clear();
  resetDatabaseClients(); clearHarnessInvocations(); clearHarnessRegistry();
  if (priorDb === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = priorDb;
  fs.rmSync(root, { recursive: true, force: true });
});

function exposure(visible: string[], ready: string[], eligible = visible): AgentToolExposureState {
  return {
    exposedTools: ready, eligibleTools: eligible,
    toolMeta: tools.filter(t => visible.includes(t.definition.id)).map(({ definition: d }) => ({
      toolId: d.id, title: d.title, description: d.description, domain: d.domain,
      source: d.source, capabilities: d.capabilities,
      ...(ready.includes(d.id) ? { inputSchema: d.inputSchema } : {}),
    })),
  };
}
const call = (id: string, name: string, args: Record<string, unknown>) =>
  fauxToolCall(name, args, { id });
const turn = (...calls: ReturnType<typeof call>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });

const task = {goal:"Read note.txt",acceptanceCriteria:["Return exact contents"]};
type Responses=Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0];
async function fixture(view:AgentToolExposureState, parentResponses:Responses, childResponses:Responses,approval?:"start"|"resume",skillQuery?:string,onPublicEvent?:DurablePublicSink, tokensPerSecond?:number,vision=false,requestBudget?:RequestBudgetPolicy,approvalThreshold?:import("@ui-chat-mira/core/tool-risk").ToolApprovalThreshold) {
  const main=fauxProvider({provider:"fixture-llm",tokensPerSecond,models:[{id:"faux-1",input:vision?["text","image"]:["text"]}]});
  const child=fauxProvider({provider:"fixture-agentTask",models:[{id:"faux-1",input:vision?["text","image"]:["text"]}]});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  main.setResponses(parentResponses);child.setResponses(childResponses);
  const model={provider:"fixture-llm",modelId:main.getModel().id};
  const childModel={provider:"fixture-agentTask",modelId:child.getModel().id};
  const sourceModel={...main.getModel(),api:"openai-completions",input:vision?["text","image"]:["text"]} as Model<"openai-completions">;
  const messages=[{role:"user" as const,content:"PRIVATE-PARENT-HISTORY"},{role:"assistant" as const,content:"Understood."},{role:"user" as const,content:skillQuery??"Delegate a bounded workspace task."}];
  const thread=threadService.createThread({userId:1,title:"Native child fixture",toolApprovalThreshold:approvalThreshold});
  const goal=createAgentGoal(messages.at(-1)!.content);
  const owner=agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,workspaceRoot:root,...(requestBudget?{requestBudget:{version:1,policy:requestBudget}}:{})}});
  agentRunStore.update(owner.id,{status:"running"});
  const lease=startAgentRunControlLease(owner.id);
  const storageRoot=path.join(root,"durable");
  let prepareCount=0;
  const open=(approval?:"start"|"resume")=>openPreparedDurableMain({runId:owner.id,runControlLeaseId:lease.leaseId,userId:1,threadId:thread.id,goal,messages,workspaceRoot:root},
    {storageRoot,maxTurns:requestBudget?null:8,requestBudget,child:true,approval,skills:skillQuery!==undefined,onPublicEvent},{models,model,sourceModel,childModel},async ()=>(prepareCount++,{toolExposure:view}));
  const handle=await open(approval);
  return {handle,open,owner,lease,models,model,storageRoot,prepareCount:()=>prepareCount,modelCalls:()=>main.state.callCount+child.state.callCount};
}
async function run(view:AgentToolExposureState,parentResponses:Responses,childResponses:Responses,cancelWhen?:Promise<void>) {
  const f=await fixture(view,parentResponses,childResponses);
  let result;
  try {
    if(cancelWhen) { await cancelWhen; await f.handle.cancel(); cancelAgentRunExecution(f.owner.id); }
    result=await f.handle.wait();
  } finally { await f.handle.close(); finishAgentRunControl(f.owner.id,f.lease.leaseId); }
  const session=await openDurableCandidate({storageRoot:f.storageRoot,owner:{userId:1,runId:f.owner.id},models:f.models,model:f.model});
  try {
    const records=await session.harness.commit(tx=>tx.scanConversations({},30),session.context);
    const children=records.items.filter(c=>c.owner?.conversationId===session.conversation.id);
    const childEntries=await Promise.all(children.map(async c=>{
      const h=await session.harness.conversation(c.id,session.context);
      return (await h!.entries({},128,undefined,session.context)).items;
    }));
    return {result,children,childEntries,tasks:(await session.harness.inspect(session.context)).tasks};
  } finally { await session.close(); }
}
const results=(entries:Awaited<ReturnType<typeof run>>["result"]["entries"])=>entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult");
test("formal candidate delegates native owned Child, isolated model/scope and committed evidence",async()=>{
  const r=await run(exposure(["read"],["read"]),[
    turn(call("parent-call","delegate_task",task)),
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain(marker);return fauxAssistantMessage("Parent: "+marker);}
  ],[
    ctx=>{
      expect(JSON.stringify(ctx.messages)).not.toContain("PRIVATE-PARENT-HISTORY");
      const sections=Object.assign({},...ctx.messages.filter(m=>m.role==="system").map(m=>m.sections??{}));
      expect(sections.environment).toContain(`Workspace root: ${root}`);
      expect(sections.capabilities).toContain("Workspace Lookup");
      expect(sections.capabilities).not.toContain("Workspace Edit");
      expect(sections.capabilities).not.toContain("tool_search");
      expect(ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name)).toEqual(["read"]);
      return turn(call("child-read","read",{path:"note.txt"}));
    },
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain(marker);return fauxAssistantMessage(marker);}
  ]);
  expect(r.result.status).toBe("answered");
  expect(r.result.answer).toContain(marker);
  expect(r.children).toHaveLength(1);
  const childResults=results(r.childEntries[0]);
  expect(childResults).toHaveLength(1);
  expect(childResults[0]).toMatchObject({toolName:"read",isError:false});
  expect(results(r.result.entries)[0].details).toMatchObject({status:"returned",childConversationId:r.children[0].id,evidence:[{nativeCallId:"child-read",toolId:"read"}]});
  expect(JSON.stringify(results(r.result.entries)[0].content)).toContain("Actual tool evidence");
  expect(JSON.stringify(results(r.result.entries)[0].content)).toContain(marker);
  expect(r.childEntries[0].flatMap(e=>e.model??[]).filter(m=>m.role==="assistant").every(m=>m.provider==="fixture-agentTask")).toBe(true);
  expect(r.result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="assistant").every(m=>m.provider==="fixture-llm")).toBe(true);
},20000);
test.each(["ineligible","recursive","approval","no-proof"] as const)("Child %s does not claim verified return",async(mode)=>{
  const view=mode==="approval"?exposure(["edit"],["edit"]):exposure(["read"],["read"]);
  const childResponses:Responses=mode==="no-proof"?[fauxAssistantMessage("Claimed done.")]:[
    turn(mode==="ineligible"?call("bad","edit",{path:"note.txt",edits:[]}):
      mode==="recursive"?call("bad","delegate_task",task):call("bad","edit",{path:"note.txt",edits:[{oldText:marker,newText:"Changed"}]})),
    fauxAssistantMessage("Claimed done.")
  ];
  const r=await run(view,[turn(call("parent","delegate_task",task)),fauxAssistantMessage("Child incomplete.")],childResponses);
  expect(r.children).toHaveLength(1);
  expect(results(r.result.entries)[0]).toMatchObject({isError:true,details:{status:"incomplete"}});
  expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
},20000);
test("invalid task does not create a child",async()=>{
  const r=await run(exposure(["read"],["read"]),[turn(call("bad","delegate_task",{goal:" ",acceptanceCriteria:[]})),fauxAssistantMessage("Invalid.")],[]);
  expect(r.children).toHaveLength(0);
  expect(results(r.result.entries)[0].isError).toBe(true);
},20000);
test("multiple delegations have independent native identities and evidence",async()=>{
  const r=await run(exposure(["read"],["read"]),[
    turn(call("p1","delegate_task",task),call("p2","delegate_task",task)),fauxAssistantMessage(marker)
  ],[
    turn(call("c1","read",{path:"note.txt"})),fauxAssistantMessage(marker),
    turn(call("c2","read",{path:"note.txt"})),fauxAssistantMessage(marker)
  ]);
  expect(r.result.status).toBe("answered");
  expect(r.children).toHaveLength(2);
  const d=results(r.result.entries).map(m=>m.details as {childConversationId:number;evidence:{frozenCallId:string}[]});
  expect(new Set(d.map(x=>x.childConversationId)).size).toBe(2);
  expect(new Set(d.flatMap(x=>x.evidence.map(e=>e.frozenCallId))).size).toBe(2);
},20000);

test("cancel running Child through Parent abort without orphan tasks",async()=>{
  let started!:()=>void;
  const childStarted=new Promise<void>(resolve=>{started=resolve;});
  const r=await run(exposure(["read"],["read"]),[turn(call("p","delegate_task",task))],[
    async (_ctx,options)=>{
      started();
      await new Promise<void>(resolve=>{
        if(options?.signal?.aborted) resolve();
        else options?.signal?.addEventListener("abort",()=>resolve(),{once:true});
      });
      return fauxAssistantMessage("Cancelled");
    }
  ],childStarted);
  expect(r.result.status).toBe("cancelled");
  expect(r.children).toHaveLength(1);
  expect(r.tasks).toHaveLength(0);
  expect(results(r.childEntries[0]).filter(m=>!m.isError)).toHaveLength(0);
},20000);


const editArgs={path:"note.txt",edits:[{oldText:marker,newText:"APPROVED"}]};
async function pendingChild(h:Awaited<ReturnType<typeof openPreparedDurableMain>>, previous?:number) {
  for(let i=0;i<300;i++){
    const p=(await h.pending()).find(x=>x.identity.taskId!==previous);
    if(p)return p;
    await new Promise(r=>setTimeout(r,10));
  }
  throw new Error("Child approval wait not observed");
}
test.each(["off","medium","high"] as const)("native approval threshold %s respects real workspace edit and exact approval", async threshold => {
  const f = await fixture(exposure(["edit"],["edit"]), [
    turn(call("main-edit","edit",editArgs)),
    fauxAssistantMessage("Edited.")
  ], [], "start",undefined,undefined,undefined,false,undefined,threshold);
  try {
    if (threshold !== "high") {
      const pending = await pendingChild(f.handle);
      expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
      expect(pending.approval.toolId).toBe("edit");
      expect(await f.handle.decide(1,pending.identity,true)).toBe("delivered");
    }
    const result=await f.handle.wait();
    expect(result.status).toBe("answered");
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    expect(await f.handle.pending()).toEqual([]);
  } finally { await f.handle.close(); finishAgentRunControl(f.owner.id,f.lease.leaseId); }
},15000);

test.each(["approve","deny","cancel","duplicate"] as const)("joint native Child approval %s is exact and scoped",async(mode)=>{
  const f=await fixture(exposure(["edit","read"],["edit","read"]),[
    turn(call("parent","delegate_task",{goal:"Edit note.txt",acceptanceCriteria:["Exact edit"]})),
    fauxAssistantMessage("Parent result.")
  ],[
    mode==="duplicate"?turn(call("edit-a","edit",editArgs),call("edit-b","edit",editArgs)):turn(call("edit-a","edit",editArgs)),
    fauxAssistantMessage("Child result.")
  ],"start");
  const h=f.handle;
  try{
    const p=await pendingChild(h);
    expect(p.identity.conversationId).not.toBe(h.conversationId);
    expect(p.approval.input).toEqual(editArgs);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    await expect(h.decide(2,p.identity,true)).rejects.toThrow("owner");
    expect(await h.decide(1,{...p.identity,conversationId:h.conversationId},true)).toBe("not_pending");
    expect(await h.decide(1,{...p.identity,nativeCallId:"wrong"},true)).toBe("not_pending");
    expect(await h.decide(1,{...p.identity,inputHash:"wrong"},true)).toBe("not_pending");
    if(mode==="cancel") await h.cancel();
    else {
      expect(await h.decide(1,p.identity,mode!=="deny")).toBe("delivered");
      expect(await h.decide(1,p.identity,true)).not.toBe("delivered");
      if(mode==="duplicate"){
        const q=await pendingChild(h,p.identity.taskId);
        expect(q.identity.inputHash).toBe(p.identity.inputHash);
        expect(q.identity.frozenCallId).not.toBe(p.identity.frozenCallId);
        expect(q.identity.conversationId).toBe(p.identity.conversationId);
        expect(await h.decide(1,{...p.identity,taskId:q.identity.taskId},true)).toBe("not_pending");
        expect(await h.decide(1,q.identity,false)).toBe("delivered");
      }
    }
    const r=await h.wait();
    expect(await h.decide(1,p.identity,true)).not.toBe("delivered");
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(mode==="approve"||mode==="duplicate"?"APPROVED":marker);
    if(mode==="cancel") expect(r.status).toBe("cancelled");
    else {
      const result=results(r.entries)[0];
      expect(result.isError).toBe(mode==="deny");
      if(mode!=="deny") expect(result.details).toMatchObject({status:"returned",childConversationId:p.identity.conversationId,evidence:[{nativeTaskId:p.identity.taskId,frozenCallId:p.identity.frozenCallId,inputHash:p.identity.inputHash}]});
    }
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);


test.each(["approve","deny","revoke","cancel"] as const)("same owned Child restores before %s",async(mode)=>{
  const f=await fixture(exposure(["edit","read"],["read"]),[
    turn(call("parent","delegate_task",{goal:"Edit note.txt",acceptanceCriteria:["Exact edit"]})),
    fauxAssistantMessage("Parent result.")
  ],[
    turn(call("read-before","read",{path:"note.txt"})),
    turn(call("search-before","tool_search",{query:"edit file replace text"})),
    turn(call("edit-a","edit",editArgs)),
    fauxAssistantMessage("Child result.")
  ],"start");
  let h=f.handle;
  try{
    const p=await pendingChild(h);
    const submission=h.submissionId;
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    await h.close();
    h=await f.open("resume");
    expect(h.submissionId).toBe(submission);
    expect(await h.pending()).toEqual([p]);
    if(mode==="cancel")await h.cancel();
    else{
      if(mode==="revoke")registerToolRuntimeReadiness("edit",()=>({state:"unavailable",reason:"Revoked"}));
      expect(await h.decide(1,p.identity,mode!=="deny")).toBe("delivered");
      expect(await h.decide(1,p.identity,true)).not.toBe("delivered");
    }
    const r=await h.wait();
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(mode==="approve"?"APPROVED":marker);
    if(mode==="cancel")expect(r.status).toBe("cancelled");
    else{
      const result=results(r.entries)[0];
      if(mode==="approve")expect(result.details).toMatchObject({status:"returned",childConversationId:p.identity.conversationId,evidence:expect.arrayContaining([{entryId:expect.any(Number),nativeCallId:"read-before",nativeTaskId:expect.any(Number),toolId:"read",frozenCallId:expect.any(String),invocationId:expect.any(String),inputHash:expect.any(String)},{entryId:expect.any(Number),nativeCallId:"edit-a",nativeTaskId:p.identity.taskId,toolId:"edit",frozenCallId:p.identity.frozenCallId,invocationId:expect.any(String),inputHash:p.identity.inputHash}])});
      else expect(JSON.stringify(result.details)).not.toContain(p.identity.frozenCallId);
    }
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);


test("Child native restart-limit without afterTool marker blocks the whole parent run",async()=>{
  const f=await fixture(exposure(["edit","read"],["edit","read"]),[
    turn(call("parent","delegate_task",{goal:"Edit note.txt",acceptanceCriteria:["Exact edit"]})),
    turn(call("later-parent","edit",editArgs)),fauxAssistantMessage("Child effects are uncertain; no further edit was made.")
  ],[
    turn(call("edit-a","edit",editArgs)),fauxAssistantMessage("Interrupted.")
  ],"start");
  let h=f.handle;
  try{
    const p=await pendingChild(h);
    await h.close();
    const native=await openDurableCandidate({storageRoot:f.storageRoot,owner:{userId:1,runId:f.owner.id},models:f.models,model:f.model});
    try{
      await native.harness.commit(tx=>tx.appendEntry(ToolResultEntry,p.identity.conversationId,{
        data:{diagnostics:[{severity:"error",code:"restart_limit",message:"Native child interrupted too often"}]}
      }),native.context);
    }finally{await native.close();}
    h=await f.open("resume");
    expect(await h.decide(1,p.identity,true)).toBe("delivered");
    const r=await h.wait();
    expect(r.status).toBe("blocked");expect(r.effectsUncertain).toBe(true);expect(r.answer).toBe("Child effects are uncertain; no further edit was made.");
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    expect(results(r.entries).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed")).toHaveLength(0);
    expect(results(r.entries).some(m=>m.isError&&(m.details as {status?:string}|undefined)?.status==="uncertain")).toBe(true);
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

const skillId="agt-082-note-fixture";
const instructionMarker="SPECIALIST-INSTRUCTION-082";
const savedSkillRoot=process.env.MIRA_SKILLS_ROOT;
const savedUserRoot=process.env.MIRA_USER_SKILLS_ROOT;
function skillFixture(origin:"external"|"user"="external",allowed="read",visibility="public"){
  const system=path.join(root,"system-skills");
  const user=path.join(root,"user-skills");
  process.env.MIRA_SKILLS_ROOT=system;
  process.env.MIRA_USER_SKILLS_ROOT=user;
  const dir=path.join(origin==="user"?user:system,"fixture",skillId);
  fs.mkdirSync(dir,{recursive:true});
  const entry=path.join(dir,"SKILL.md");
  fs.writeFileSync(entry,["---","id: "+skillId,"name: "+skillId,"displayName: 082 Note Fixture","description: Isolated specialist for a test note","version: 1.0.0","visibility: "+visibility,"allowedTools: "+allowed,"workspaceBound: true","---","Read note.txt and report its contents with "+instructionMarker+"."].join("\n"));
  return entry;
}
afterEach(()=>{
  if(savedSkillRoot===undefined)delete process.env.MIRA_SKILLS_ROOT;else process.env.MIRA_SKILLS_ROOT=savedSkillRoot;
  if(savedUserRoot===undefined)delete process.env.MIRA_USER_SKILLS_ROOT;else process.env.MIRA_USER_SKILLS_ROOT=savedUserRoot;
});
test("Child discovers instructions and reads them with ordinary governed evidence",async()=>{
  skillFixture("user","terminal");
  const f=await fixture(exposure(["read"],["read"]),[
    ctx=>{
      expect(JSON.stringify(ctx.messages)).toContain("skill://"+skillId+"/SKILL.md");
      expect(JSON.stringify(ctx.messages)).not.toContain(instructionMarker);
      expect(ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name)).toContain("read");
      return turn(call("delegate","delegate_task",task));
    },fauxAssistantMessage("Parent result.")
  ],[ctx=>{
    expect(JSON.stringify(ctx.messages)).not.toMatch(/PRIVATE-PARENT-HISTORY|SPECIALIST-INSTRUCTION/);
    expect(ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name)).toEqual(["read"]);
    return turn(call("body","read",{path:"skill://"+skillId+"/SKILL.md"}));
  },ctx=>{expect(JSON.stringify(ctx.messages)).toContain(instructionMarker);return fauxAssistantMessage("Child findings.");}],undefined,"inspect the note");
  try {
    const r=await f.handle.wait();
    expect(results(r.entries)[0]).toMatchObject({isError:false,details:{status:"returned",evidence:[{nativeCallId:"body",toolId:"read"}]}});
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);
test("Skill approval is bound across resume and cannot change its instruction/profile",async()=>{
  const entry=skillFixture("external","edit");
  const ref=path.join(path.dirname(entry),"references","format.md");
  fs.mkdirSync(path.dirname(ref));
  fs.writeFileSync(ref,"Original format");
  const f=await fixture(exposure(["edit","read"],["edit","read"]),[
    turn(call("skill-parent","delegate_task",{goal:"Edit note.txt",acceptanceCriteria:["Exact edit"]})),fauxAssistantMessage("Parent result.")
  ],[turn(call("format","read",{path:"skill://"+skillId+"/references/format.md"})),turn(call("skill-edit","edit",editArgs)),fauxAssistantMessage("Child result.")],"start","$"+skillId+" edit the note");
  let h=f.handle;
  try{
    const p=await pendingChild(h);
    await h.close();
    const original=fs.readFileSync(entry,"utf8");
    fs.writeFileSync(entry,original+"\nChanged instruction.");
      await expect(f.open("resume")).rejects.toThrow(/binding mismatch|Skill binding changed/);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    fs.writeFileSync(entry,original);
    fs.writeFileSync(ref,"Changed format");
    await expect(f.open("resume")).rejects.toThrow(/resource binding changed/);
    fs.writeFileSync(ref,"Original format");
    h=await f.open("resume");expect(await h.pending()).toEqual([p]);expect(await h.decide(1,p.identity,true)).toBe("delivered");
    const r=await h.wait();expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    expect(results(r.entries)[0]).toMatchObject({details:{evidence:[{nativeCallId:"format",toolId:"read"},{nativeCallId:"skill-edit",toolId:"edit"}]}});
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);


test("explicit-only packages and resource boundaries apply to reads as well as the catalog",async()=>{
  const file=skillFixture("user");
  fs.writeFileSync(file,fs.readFileSync(file,"utf8").replace("version:", "disable-model-invocation: true\nversion:"));
  const hidden=await discoverNativeSkills("inspect the fixture");
  expect(hidden.prompt).not.toContain(skillId);
  const prefix="skill://"+skillId+"/";
  await expect(readScopedSkill(hidden.scope,prefix+"SKILL.md")).rejects.toThrow(/scope/);
  const explicit=await discoverNativeSkills("/skill:"+skillId+" inspect");
  expect(explicit.prompt).toContain(prefix+"SKILL.md");
  expect(explicit.prompt).not.toContain(instructionMarker);
  const refs=path.join(path.dirname(file),"references");
  fs.mkdirSync(refs);
  fs.symlinkSync(path.join(root,"note.txt"),path.join(refs,"link"));
  for(const leaf of ["references/link","../note.txt","references/../SKILL.md","references/..%2fnote.txt"]) {
    await expect(readScopedSkill(explicit.scope,prefix+leaf)).rejects.toThrow();
  }
  fs.unlinkSync(file);
  fs.symlinkSync(path.join(root,"note.txt"),file);
  await expect(discoverNativeSkills("$"+skillId)).rejects.toThrow(/unavailable/);
});
test("a hidden or private package cannot be activated by an explicit command",async()=>{
  skillFixture("user","read","private");
  await expect(discoverNativeSkills("/skill:"+skillId)).rejects.toThrow(/unavailable/);
});
test("installation scope excludes project packages and resolves duplicate names before invocation filtering", async()=>{
  const systemFile=skillFixture();
  fs.writeFileSync(systemFile, fs.readFileSync(systemFile,"utf8").replace("version:", "disable-model-invocation: true\nversion:"));
  const userFile=skillFixture("user");
  fs.writeFileSync(userFile,fs.readFileSync(userFile,"utf8").replace(instructionMarker,"USER COPY"));
  const rogue=path.join(root,".agents/skills/uninstalled");
  fs.mkdirSync(rogue,{recursive:true});
  fs.writeFileSync(path.join(rogue,"SKILL.md"),"---\nname: uninstalled\ndescription: Never installed\n---\n");
  const catalog=await discoverNativeSkills("inspect the note");
  expect(catalog.scope.has(skillId)).toBe(false);
  expect(catalog.scope.has("uninstalled")).toBe(false);
  const explicit=await discoverNativeSkills("/skill:"+skillId);
  expect((await readScopedSkill(explicit.scope,"skill://"+skillId+"/SKILL.md")).content).toContain(instructionMarker);
});
test("Main cannot use an unlisted package or traverse out of a package through governed read",async()=>{
  skillFixture();
  const f=await fixture(exposure(["read"],["read"]),[
    turn(call("uninstalled","read",{path:"skill://other/SKILL.md"})),
    turn(call("traversal","read",{path:"skill://"+skillId+"/references/../../note.txt"})),
    fauxAssistantMessage("Blocked.")
  ],[],undefined,"inspect the note");
  try {
    const r=await f.handle.wait();
    expect(results(r.entries).map(r=>r.isError)).toEqual([true,true]);
    expect(results(r.entries).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed")).toHaveLength(0);
  } finally {await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("parked native approval survives elapsed time and reopen without new model calls",async()=>{
  let dispatched=0;
  const f=await fixture(exposure(["edit"],["edit"]),[
    ()=>{dispatched++;return turn(call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]}));},
    ()=>{dispatched++;return fauxAssistantMessage("Parent result.");}
  ],[
    ()=>{dispatched++;return turn(call("child-edit","edit",editArgs));},
    ()=>{dispatched++;return fauxAssistantMessage("Child result.");}
  ],"start");
  let h=f.handle;
  try{
    const pending=await pendingChild(h);expect(dispatched).toBe(2);
    await h.close();await new Promise(r=>setTimeout(r,1700));
    h=await f.open("resume");
    expect(dispatched).toBe(2);expect(await h.pending()).toEqual([pending]);
    expect(await h.decide(1,pending.identity,true)).toBe("delivered");
    const r=await h.wait();expect(r.status).toBe("answered");
    expect(r.accounting.committedResponses).toBe(4);expect(dispatched).toBe(4);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("native cancellation persists while Child waits on approval",async()=>{
  let dispatched=0;
  const f=await fixture(exposure(["edit"],["edit"]),[
    ()=>{dispatched++;return turn(call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]}));},
  ],[
    ()=>{dispatched++;return turn(call("child-edit","edit",editArgs));},
  ],"start",undefined);
  let h=f.handle;
  try{
    const p=await pendingChild(h);
    await h.cancel();
    const first=await h.wait();expect(first.status).toBe("cancelled");
    await h.close();h=await f.open("resume");
    const r=await h.wait();
    expect(r.status).toBe("cancelled");expect(dispatched).toBe(2);
    expect(await h.decide(1,p.identity,true)).toBe("not_pending");
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("offline persisted AgentRun cancellation cleans the original native tree without preparation",async()=>{
  let dispatched=0;
  const f=await fixture(exposure(["edit"],["edit"]),[
    ()=>{dispatched++;return turn(call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]}));},
  ],[
    ()=>{dispatched++;return turn(call("child-edit","edit",editArgs));},
  ],"start",undefined);
  let h=f.handle;
  try{
    const p=await pendingChild(h);await h.close();
    // Simulate the existing public cancel route persisting cancellation
    // while the Durable driver is not running.
    agentRunStore.update(f.owner.id,{status:"cancelled"});
    h=await f.open("resume");
    expect(f.prepareCount()).toBe(1);
    const r=await h.wait();
    expect(r.status).toBe("cancelled");
    expect(dispatched).toBe(2);expect(await h.pending()).toEqual([]);
    expect(await h.decide(1,p.identity,true)).toBe("not_pending");
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    await h.close();
    const s=await openDurableCandidate({storageRoot:f.storageRoot,owner:{userId:1,runId:f.owner.id},models:f.models,model:f.model});
    try{expect((await s.harness.inspect(s.context)).tasks).toEqual([]);}finally{await s.close();}
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("native cancellation reaches actual governed tool signal after its irreversible effect",async()=>{
  let notify!:()=>void;const effected=new Promise<void>(r=>notify=r);
  let cancellationSeen=false;
  registerTool({...editTool,execute:async context=>{
    const result=await editTool.execute(context);
    notify();
    await new Promise<void>(resolve=>{
      if(context.signal?.aborted){cancellationSeen=true;resolve();}
      else context.signal?.addEventListener("abort",()=>{cancellationSeen=true;resolve();},{once:true});
    });
    return result;
  }});
  const f=await fixture(exposure(["edit"],["edit"]),[
    turn(call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]})),
  ],[
    turn(call("child-edit","edit",editArgs)),
  ],"start",undefined);
  try{
    const p=await pendingChild(f.handle);expect(await f.handle.decide(1,p.identity,true)).toBe("delivered");
    await effected;await f.handle.cancel();
    const r=await f.handle.wait();
    expect(r.status).toBe("cancelled");expect(r.effectsUncertain).toBe(true);
    expect(r.answer).toContain("uncertain");expect(cancellationSeen).toBe(true);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

function publicItems(frames:DurablePublicFrame[]){
  const items=new Map<string,PublicActivity>();
  for(const f of frames){
    if(f.kind==="snapshot"){items.clear();for(const item of f.items)items.set(item.id,item);}
    if(f.kind==="commit")for(const op of f.operations){if(op.op==="remove")items.delete(op.id);else items.set(op.item.id,op.item);}
    if(f.kind==="terminal")items.set(f.item.id,f.item);
  }
  return [...items.values()];
}

test("native public events express model text, owned Child lifecycle and actual tool receipts in commit order",async()=>{
  const frames:DurablePublicFrame[]=[];
  const f=await fixture(exposure(["read"],["read"]),[
    fauxAssistantMessage([fauxThinking("HIDDEN-REASONING"),fauxText("I will inspect the note. <thi"),fauxText("nk>PRIVATE-THINK</think>"),call("parent","delegate_task",task)],{stopReason:"toolUse"}),
    fauxAssistantMessage("Finished. "+marker)
  ],[
    turn(call("child-read","read",{path:"note.txt"})),
    fauxAssistantMessage("PRIVATE-CHILD-ANSWER "+marker)
  ],undefined,undefined,v=>frames.push(v));
  try{
    const r=await f.handle.wait();
    expect(r.status).toBe("answered");
    expect(frames[0].kind).toBe("snapshot");
    expect(frames.at(-1)?.kind).toBe("terminal");
    const seq=frames.flatMap(x=>x.kind==="commit"?[x.seq]:[]);
    expect(seq).toEqual([...new Set(seq)].sort((a,b)=>a-b));
    expect(frames.every(x=>x.runId===f.owner.id&&x.threadId===f.owner.threadId&&x.userId===1)).toBe(true);
    const rows=publicItems(frames);
    expect(rows.filter(x=>x.kind==="text").map(x=>x.text)).toEqual(["I will inspect the note. ","Finished. "+marker]);
    expect(rows.some(x=>x.kind==="child"&&x.status==="completed")).toBe(true);
    expect(rows.some(x=>x.kind==="tool"&&x.toolId==="read"&&x.status==="completed"&&x.parentConversationId===f.handle.conversationId)).toBe(true);
    const ordered=frames.flatMap(x=>x.kind==="commit"?x.operations.flatMap(o=>o.op==="upsert"?[o.item]:[]):[]);
    const first=ordered.findIndex(x=>x.kind==="text"&&x.committed&&x.text.startsWith("I will inspect"));
    const child=ordered.findIndex(x=>x.kind==="child"&&x.status==="started");
    const read=ordered.findIndex(x=>x.kind==="tool"&&x.toolId==="read"&&x.status==="running");
    const done=ordered.findIndex(x=>x.kind==="tool"&&x.toolId==="read"&&x.status==="completed");
    const last=ordered.findIndex(x=>x.kind==="text"&&x.committed&&x.text.startsWith("Finished."));
    expect(first).toBeGreaterThanOrEqual(0);expect(child).toBeGreaterThan(first);expect(read).toBeGreaterThan(child);expect(done).toBeGreaterThan(read);expect(last).toBeGreaterThan(done);
    const serialized=JSON.stringify(frames);
    for(const secret of ["HIDDEN-REASONING","PRIVATE-THINK","PRIVATE-CHILD-ANSWER","PRIVATE-PARENT-HISTORY","note.txt","acceptanceCriteria","arguments","rawHash"])expect(serialized).not.toContain(secret);
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("native approval wait survives event-stream reopen with stable identities and no repeated text",async()=>{
  const frames:DurablePublicFrame[]=[];
  const f=await fixture(exposure(["edit"],["edit"]),[
    fauxAssistantMessage([fauxText("Preparing the edit."),call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]})],{stopReason:"toolUse"}),
    fauxAssistantMessage("The edit finished.")
  ],[
    turn(call("child-edit","edit",editArgs)),fauxAssistantMessage("Private child")
  ],"start",undefined,v=>frames.push(v));
  let h=f.handle;
  try{
    const pending=await pendingChild(h);
    const before=publicItems(frames);
    const waiting=before.find(x=>x.kind==="tool"&&x.toolId==="edit"&&x.status==="approval_wait");
    expect(waiting).toMatchObject({kind:"tool",taskId:pending.identity.taskId});
    const originalText=before.find(x=>x.kind==="text"&&x.committed);
    expect(originalText).toMatchObject({text:"Preparing the edit."});
    await h.close();expect(frames.at(-1)?.kind).toBe("disconnected");
    h=await f.open("resume");
    const snapshots=frames.filter(x=>x.kind==="snapshot");
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].streamId).not.toBe(snapshots[1].streamId);
    expect(snapshots[1].items).toContainEqual(waiting);
    expect(snapshots[1].items).toContainEqual(originalText);
    expect(await h.decide(1,pending.identity,true)).toBe("delivered");
    const r=await h.wait();expect(r.status).toBe("answered");
    expect(publicItems(frames).filter(x=>x.kind==="text").map(x=>x.text)).toEqual(["Preparing the edit.","The edit finished."]);
    expect(publicItems(frames).find(x=>x.id===waiting?.id)).toMatchObject({status:"completed"});
    expect(frames.some(x=>x.kind==="commit"&&x.operations.some(o=>o.op==="upsert"&&o.item.kind==="tool"&&o.item.status==="approval_resumed"))).toBe(true);
    expect(JSON.stringify(frames)).not.toContain(pending.identity.inputHash);
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("public projection never invents progress for a model with tool-only turns, and sink failure does not control execution",async()=>{
  const frames:DurablePublicFrame[]=[];
  const f=await fixture(exposure(["read"],["read"]),[turn(call("parent","delegate_task",task)),fauxAssistantMessage("Finished.")],
    [turn(call("child-read","read",{path:"note.txt"})),fauxAssistantMessage(marker)],undefined,undefined,
    v=>{frames.push(v);if(v.kind==="commit")throw Error("presentation sink disconnected");});
  try{const r=await f.handle.wait();expect(r.status).toBe("answered");expect(r.answer).toBe("Finished.");expect(frames).toHaveLength(2);expect(publicItems(frames).filter(x=>x.kind==="text")).toEqual([]);}
  finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("persisted native partial snapshots are replaced by final Entry without duplicated text",async()=>{
  const frames:DurablePublicFrame[]=[];
  const answer="This is an ordinary streamed response, with enough text to observe the actual native partial and then its final committed entry.";
  const f=await fixture(exposure([],[]),[fauxAssistantMessage(answer)],[],undefined,undefined,v=>frames.push(v),12);
  try{
    const r=await f.handle.wait();
    expect(r.status).toBe("answered");expect(r.answer).toBe(answer);
    const changes=frames.flatMap(x=>x.kind==="commit"?x.operations:[]);
    const interim=changes.flatMap(o=>o.op==="upsert"&&o.item.kind==="text"&&!o.item.committed?[o.item]:[]);
    expect(interim.length).toBeGreaterThan(0);
    expect(interim.every(t=>answer.startsWith(t.text))).toBe(true);
    const final=publicItems(frames).filter(x=>x.kind==="text");
    expect(final).toHaveLength(1);expect(final[0]).toMatchObject({text:answer,committed:true});
    expect(changes.some(o=>o.op==="remove"&&o.id===interim[0].id)).toBe(true);
    const terminal=frames.at(-1);
    expect(terminal).toMatchObject({kind:"terminal",item:{answerEntryId:final[0].entryId,status:"answered"}});
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("native approval denial projects only safe terminal boundaries",async()=>{
  const frames:DurablePublicFrame[]=[];
  const f=await fixture(exposure(["edit"],["edit"]),[
    turn(call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]})),fauxAssistantMessage("No edit.")
  ],[turn(call("child-edit","edit",editArgs)),fauxAssistantMessage("Private child")],
  "start",undefined,v=>frames.push(v));
  try{
    const p=await pendingChild(f.handle);
    expect(await f.handle.decide(1,p.identity,false)).toBe("delivered");
    const r=await f.handle.wait();expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    expect(publicItems(frames).find(x=>x.kind==="tool"&&x.taskId===p.identity.taskId)).toMatchObject({status:"failed"});
    expect(frames.at(-1)).toMatchObject({kind:"terminal",item:{status:r.status}});
    expect(JSON.stringify(frames)).not.toContain(JSON.stringify(editArgs));
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("public projection rejects duplicate and older native commits and excludes unowned or forked records",()=>{
  const projector=createPublicProjection(1 as ConversationId,"run-a");
  const assistant=(id:number,conversationId:number,content:string)=>({type:"entry",value:{id,conversationId,kind:"pi.assistant",model:[fauxAssistantMessage(content)]}});
  const initial={seq:5,changes:[
    {type:"conversation",value:{id:1}},
    {type:"conversation",value:{id:2}},
    {type:"conversation",value:{id:3,parent:{conversationId:1,at:1}}},
    assistant(10,1,"Public text."),
    assistant(11,2,"OTHER-RUN-SECRET"),
    assistant(12,3,"FORK-PRIVATE"),
    {type:"submission",value:{id:13,conversationId:1,requestId:"run-b",type:"input",status:"done",answer:10}}
  ]} as unknown as CommitPublication;
  const result=projector.advance(initial);
  expect(result).toHaveLength(1);
  expect(result?.[0]).toMatchObject({op:"upsert",item:{text:"Public text.",entryId:10}});
  expect(projector.advance(initial)).toBeUndefined();
  expect(projector.advance({seq:4,changes:[assistant(14,1,"STALE")]} as unknown as CommitPublication)).toBeUndefined();
  expect(JSON.stringify(result)).not.toMatch(/OTHER-RUN-SECRET|FORK-PRIVATE|run-b/);
});

test("native cancellation publishes terminal outcome without exposing private approval data",async()=>{
  const frames:DurablePublicFrame[]=[];
  const f=await fixture(exposure(["edit"],["edit"]),[
    fauxAssistantMessage([fauxText("Preparing."),call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]})],{stopReason:"toolUse"})
  ],[turn(call("child-edit","edit",editArgs))],"start",undefined,v=>frames.push(v));
  try{
    const p=await pendingChild(f.handle);await f.handle.cancel();
    const r=await f.handle.wait();
    expect(r.status).toBe("cancelled");
    expect(frames.at(-1)).toMatchObject({kind:"terminal",item:{status:"cancelled"}});
    expect(publicItems(frames).find(x=>x.kind==="tool"&&x.taskId===p.identity.taskId)).not.toMatchObject({status:"approval_wait"});
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    expect(JSON.stringify(frames)).not.toContain(p.identity.inputHash);
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("native safe event transport reduces to ordered message parts and survives SQLite history readback",async()=>{
  const frames:DurablePublicFrame[]=[];
  const f=await fixture(exposure(["read"],["read"]),[
    fauxAssistantMessage([fauxText("Checking the note. "),call("parent","delegate_task",task)],{stopReason:"toolUse"}),
    fauxAssistantMessage("Finished. "+marker)
  ],[turn(call("child-read","read",{path:"note.txt"})),fauxAssistantMessage(marker)],
  undefined,undefined,frame=>frames.push(frame));
  try{
    const r=await f.handle.wait();
    expect(r.status).toBe("answered");
    let view=createPublicMessageProjection({userId:1,threadId:f.owner.threadId,runId:f.owner.id});
    for(const frame of frames){
      const wire=assistantDurablePublicChunk(frame);
      expect(wire.endsWith("\n\n")).toBe(true);
      const envelope=JSON.parse(wire.slice(6));
      expect(envelope.type).toBe("data-durable-public");
      const parsed=parseDurablePublicFrame(envelope.data);
      expect(parsed).not.toBeNull();
      view=reducePublicFrame(view,parsed!);
    }
    expect(view.connection).toBe("terminal");
    const parts=publicMessageParts(view,true);
    expect(parts.filter(p=>p.type==="text").map(p=>p.text)).toEqual(["Checking the note. ","Finished. "+marker]);
    const first=parts.findIndex(p=>p.type==="text");
    const child=parts.findIndex(p=>p.type==="data"&&p.value.kind==="child");
    const read=parts.findIndex(p=>p.type==="data"&&p.value.kind==="tool"&&p.value.toolId==="read"&&p.value.status==="completed");
    const final=parts.findIndex(p=>p.type==="text"&&p.text.startsWith("Finished."));
    expect(first).toBeLessThan(child);expect(child).toBeLessThan(read);expect(read).toBeLessThan(final);
    const saved=threadService.createMessage(f.owner.threadId,1,{id:"candidate-assistant",role:"assistant",content:r.answer,parts});
    const history=threadService.getThreadById(f.owner.threadId,1);
    expect(history?.messages.find(m=>m.id===saved.id)?.parts).toEqual(parts);
    expect(threadService.getThreadById(f.owner.threadId,999999)).toBeNull();
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("in-flight public text does not publish an unfinished credential fragment",()=>{
  const projector=createPublicProjection(1 as ConversationId,"run-fragment");
  const update=(seq:number,text:string)=>({
    seq,changes:[{type:"document",kind:"change",record:{kind:"pi.live"},conversationId:1,
      value:{run:{taskId:7},generation:{attempt:1,message:fauxAssistantMessage(text)}}}]
  }) as unknown as CommitPublication;
  const first=projector.advance(update(1,"Checking pass"));
  expect(first).toMatchObject([{op:"upsert",item:{kind:"text",text:"Checking "}}]);
  const second=projector.advance(update(2,"Checking password: example"));
  const third=projector.advance(update(3,"Checking password: example-value "));
  for(const frame of [first,second,third])expect(JSON.stringify(frame??[])).not.toContain("example");
  const final=projector.advance({seq:4,changes:[{type:"entry",value:{id:11,byTaskId:7,conversationId:1,kind:"pi.assistant",
    model:[fauxAssistantMessage("Checking password: example-value Finished.")]}}]} as unknown as CommitPublication);
  expect(JSON.stringify(final)).not.toContain("example-value");
  expect(final?.some(o=>o.op==="upsert"&&o.item.kind==="text"&&o.item.text.endsWith("Finished."))).toBe(true);
});

test("candidate chat SSE survives detach, native approval and terminal history replay without reexecution",async()=>{
  const {startDurableChat,attachDurableChat,readDurableChatRun,decideDurableChat,cancelDurableChat}=await import("./chat-transport");
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  const main=fauxProvider({provider:"transport-main"});
  const child=fauxProvider({provider:"transport-child"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  let calls=0;
  main.setResponses([()=>{calls++;return fauxAssistantMessage([fauxText("Checking. "),call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]})],{stopReason:"toolUse"});},()=>{calls++;return fauxAssistantMessage("Finished.");}]);
  child.setResponses([()=>{calls++;return turn(call("edit-child","edit",editArgs));},()=>{calls++;return fauxAssistantMessage("Edited.");}]);
  const model={provider:"transport-main",modelId:main.getModel().id};
  const childModel={provider:"transport-child",modelId:child.getModel().id};
  const sourceModel={...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">;
  const thread=threadService.createThread({userId:1,title:"新对话"});
  const titleModel=vi.spyOn(providerProxyService,"generateTextForRole").mockResolvedValue("编辑笔记");
  const auxiliaryModel=vi.spyOn(providerProxyService,"streamTaskChatText").mockImplementation(async function*(){throw Error("Unexpected auxiliary model");});
  const messages=[{role:"user" as const,content:"Edit the note."}];
  threadService.createMessage(thread.id,1,{id:"transport-user",role:"user",content:messages[0].content,parts:[{type:"text",text:messages[0].content}]});

  const started=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:"transport-assistant",parentId:"transport-user",goalText:messages[0].content,runtimeInput:{messages,workspaceRoot:root}},
    (input,options)=>{
      expect(options.maxTurns).toBeNull();
      expect(options.requestBudget).toEqual(HOST_REQUEST_BUDGET.policy);

      return openPreparedDurableMain(input,{...options,storageRoot:path.join(root,"durable-transport"),skills:false},
        {models,model,sourceModel,childModel},async()=>({toolExposure:exposure(["edit"],["edit"])}));
    });


  const frames:DurablePublicFrame[]=[];
  const capture=(chunk:Buffer|string)=>{
    for(const line of String(chunk).split("\n")){
      if(!line.startsWith("data: {"))continue;
      const envelope=JSON.parse(line.slice(6));
      if(envelope.type==="data-durable-public"){
        const frame=parseDurablePublicFrame(envelope.data);
        expect(frame).not.toBeNull();frames.push(frame!);
      }
    }
  };
  started.stream.on("data",capture);
  let reattached:ReturnType<typeof attachDurableChat>|undefined;
  try{
    let pending:Awaited<ReturnType<typeof readDurableChatRun>>|undefined;
    for(let i=0;i<200;i++){
      const observed=await readDurableChatRun(agentRunStore.get(started.run.id)!,1);
      if(observed.pendingApproval){pending=observed;break;}
      await new Promise(r=>setTimeout(r,25));
    }
    expect(pending?.status).toBe("waiting_approval");expect(calls).toBe(2);
    expect(titleModel).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    started.stream.destroy();
    expect(()=>attachDurableChat(started.run,2)).toThrow();
    reattached=attachDurableChat(started.run,1);reattached.on("data",capture);
    await expect(decideDurableChat(started.run,1,"wrong-approval",true)).rejects.toThrow();
    await decideDurableChat(started.run,1,pending!.pendingApproval!.id,true);
    await started.settled;
    expect(agentRunStore.get(started.run.id)?.status).toBe("completed");
    expect(threadService.getThreadSummaryById(thread.id,1)?.title).toBe("编辑笔记");
    expect(titleModel).toHaveBeenCalledTimes(1);
    expect(titleModel).toHaveBeenCalledWith("llm",[{role:"user",content:expect.stringContaining("Edit the note.")}],undefined,expect.any(AbortSignal));
    expect(auxiliaryModel).not.toHaveBeenCalled();
    expect(calls).toBe(4);expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    const message=threadService.getMessageById("transport-assistant",1)!;
    expect(message.parts.filter(p=>p.type==="text").map(p=>p.text)).toEqual(["Checking. ","Finished."]);
    expect((message.metadata.agent as {status:string}).status).toBe("completed");
    const terminalFrames:DurablePublicFrame[]=[];
    for await(const chunk of attachDurableChat(agentRunStore.get(started.run.id)!,1)){
      for(const line of String(chunk).split("\n"))if(line.startsWith("data: {")){
        const packet=JSON.parse(line.slice(6));if(packet.type==="data-durable-public")terminalFrames.push(parseDurablePublicFrame(packet.data)!);
      }
    }
    let view=createPublicMessageProjection({userId:1,threadId:thread.id,runId:started.run.id});
    for(const frame of terminalFrames)view=reducePublicFrame(view,frame);
    expect(view.connection).toBe("terminal");
    expect(publicMessageParts(view,true)).toEqual(message.parts);
    expect(calls).toBe(4);
    expect(JSON.stringify(frames)).not.toContain("note.txt");
    expect(titleModel).toHaveBeenCalledTimes(1);
  }finally{
    titleModel.mockRestore();auxiliaryModel.mockRestore();
    started.stream.destroy();reattached?.destroy();
    if(agentRunStore.get(started.run.id)?.status==="running")await cancelDurableChat(started.run,1).catch(()=>{});
    await started.settled.catch(()=>{});
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
  }
},20000);


test("persisted unsettled Durable ownership survives an empty in-memory driver table",async()=>{
  const {hasActiveDurableChat}=await import("./chat-transport");
  const first=threadService.createThread({userId:1,title:"Existing native owner"});
  const other=threadService.createThread({userId:1,title:"Other thread"});
  const run=agentRunRepository.create({threadId:first.id,userId:1,goal:createAgentGoal("Inspect"),runtimeInput:{
    messages:[{role:"user",content:"Inspect"}],workspaceRoot:root,durableCandidate:true,
  }});
  agentRunRepository.update(run.id,{status:"running"});
  agentRunStore.clear();
  expect(hasActiveDurableChat(first.id,1)).toBe(true);
  expect(hasActiveDurableChat(other.id,1)).toBe(false);
  expect(hasActiveDurableChat(first.id,2)).toBe(false);
  agentRunRepository.update(run.id,{status:"waiting_approval"});
  expect(hasActiveDurableChat(first.id,1)).toBe(true);
  agentRunRepository.complete(run.id,{status:"cancelled"});
  expect(hasActiveDurableChat(first.id,1)).toBe(false);
  const old=agentRunRepository.create({threadId:first.id,userId:1,goal:createAgentGoal("Legacy"),runtimeInput:{
    messages:[{role:"user",content:"Legacy"}],workspaceRoot:root,
  }});
  agentRunRepository.update(old.id,{status:"waiting_approval"});
  expect(hasActiveDurableChat(first.id,1)).toBe(false);
  expect(agentRunRepository.get(old.id)?.status).toBe("waiting_approval");
});

test("retired active budget cannot recover; historical budget outcome and file stay readable",async()=>{
  const {startDurableChat,recoverDurableChat,attachDurableChat}=await import("./chat-transport");
  const {readWorkspaceFileView}=await import("@/services/workspace-files.service");
  const thread=threadService.createThread({userId:1,title:"Historical budget fixture"});
  const prompt="Read note.";
  const messages=[{role:"user" as const,content:prompt}];
  const parentId="historical-budget-user",messageId="historical-budget-assistant";
  threadService.createMessage(thread.id,1,{id:parentId,role:"user",content:prompt,parts:[{type:"text",text:prompt}]});
  // Synthetic *historical* DB data, not an invented runtime success. The
  // removed fields must remain unmodified but cannot reopen execution.
  const runtimeInput={messages,workspaceRoot:root,durableCandidate:true,durableBudget:{maxRequests:8,maxWallMs:1500}};
  const run=agentRunRepository.create({threadId:thread.id,userId:1,goal:createAgentGoal(prompt),assistantMessageId:messageId,assistantParentId:parentId,runtimeInput});
  agentRunRepository.update(run.id,{status:"running"});
  const href="#mira-workspace/note.txt",text="[Note]("+href+")";
  threadService.createMessage(thread.id,1,{id:messageId,parentId,role:"assistant",content:text,
    parts:[{type:"text",id:"entry:12:0",text}],
    metadata:{lineage:{parentId},agent:{runtime:"durable",runId:run.id,status:"running"}}});
  const activeMessage=threadService.getMessageById(messageId,1);
  await expect(recoverDurableChat(agentRunRepository.get(run.id)!,1)).rejects.toThrow(/no supported frozen request budget/);
  expect(agentRunRepository.get(run.id)?.runtimeInput).toEqual(runtimeInput);
  expect(agentRunRepository.get(run.id)?.status).toBe("running");
  expect(threadService.getMessageById(messageId,1)).toEqual(activeMessage);
  // Seed a separate persisted terminal projection for readback, with the exact
  // old wire outcome that remains a supported history reader.
  const terminal={id:"outcome:"+run.id,kind:"run_outcome",conversationId:1,status:"budget_exhausted",effectsUncertain:false};
  const parts=[{type:"text",id:"entry:12:0",text},{type:"data",name:"durable-activity",value:terminal}] as const;
  const db=getSqlite();
  db.prepare("UPDATE messages SET parts_json=? WHERE id=?").run(JSON.stringify(parts),messageId);
  agentRunRepository.complete(run.id,{status:"blocked"});
  agentRunStore.clear();
  const replay:string[]=[];
  for await(const chunk of attachDurableChat(agentRunRepository.get(run.id)!,1))replay.push(String(chunk));
  expect(replay.join("")).toContain("budget_exhausted");expect(replay.join("")).toContain(href);
  expect((await readWorkspaceFileView({userId:1,source:{threadId:thread.id,reference:{messageId,href}}},"preview")).preview).toEqual({kind:"text",text:marker});
  expect(agentRunRepository.get(run.id)?.runtimeInput).toEqual(runtimeInput);
});

test("recover original parked native Submission, never submit a new turn",async()=>{
  const {recoverDurableChat,attachDurableChat,readDurableChatRun,decideDurableChat,cancelDurableChat}=await import("./chat-transport");
  const main=fauxProvider({provider:"recover-main"}),child=fauxProvider({provider:"recover-child"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  let calls=0;
  main.setResponses([()=>{calls++;return fauxAssistantMessage([fauxText("Preparing. "),call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]})],{stopReason:"toolUse"});},()=>{calls++;return fauxAssistantMessage("Finished.");}]);
  child.setResponses([()=>{calls++;return turn(call("child-edit","edit",editArgs));},()=>{calls++;return fauxAssistantMessage("Edited.");}]);
  const binding={models,model:{provider:"recover-main",modelId:main.getModel().id},
    childModel:{provider:"recover-child",modelId:child.getModel().id},
    sourceModel:{...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">};
  const thread=threadService.createThread({userId:1,title:"Restart recovery"});
  const messages=[{role:"user" as const,content:"Edit note"}];
  threadService.createMessage(thread.id,1,{id:"recover-user",role:"user",content:messages[0].content,parts:[{type:"text",text:messages[0].content}]});
  const run=agentRunStore.create({threadId:thread.id,userId:1,goal:createAgentGoal(messages[0].content),assistantMessageId:"recover-assistant",assistantParentId:"recover-user",runtimeInput:{messages,workspaceRoot:root,durableCandidate:true,requestBudget:HOST_REQUEST_BUDGET}});
  agentRunStore.update(run.id,{status:"running"});
  const lease=startAgentRunControlLease(run.id);
  const open=(input:Parameters<typeof openPreparedDurableMain>[0],options:Parameters<typeof openPreparedDurableMain>[1])=>openPreparedDurableMain(input,
    {...options,storageRoot:path.join(root,"recover-native"),skills:false},binding,async()=>({toolExposure:exposure(["edit"],["edit"])}));
  const frames:DurablePublicFrame[]=[];
  const handle=await open({...run.runtimeInput!,runId:run.id,goal:run.goal,userId:1,threadId:thread.id,runControlLeaseId:lease.leaseId},
    {storageRoot:path.join(root,"recover-native"),maxTurns:null,requestBudget:HOST_REQUEST_BUDGET.policy,approval:"start",child:true,skills:false,onPublicEvent:f=>frames.push(f)});
  let stream:ReturnType<typeof attachDurableChat>|undefined;
  let closed=false;
  try{
    const pending=await pendingChild(handle);
    expect(calls).toBe(2);
    const original=handle.submissionId;
    const items=publicItems(frames);
    let view=createPublicMessageProjection({userId:1,threadId:thread.id,runId:run.id});
    for(const f of frames)view=reducePublicFrame(view,f);
    const parts=publicMessageParts(view,true);
    threadService.createMessage(thread.id,1,{id:"recover-assistant",parentId:"recover-user",role:"assistant",content:"Preparing. ",parts,
      metadata:{lineage:{parentId:"recover-user"},agent:{runtime:"durable",runId:run.id,status:"waiting_approval"}}});
    await handle.close();closed=true;finishAgentRunControl(run.id,lease.leaseId);agentRunStore.clear();

    const {agentExecutionSettingsRepository}=await import("@/db/repositories/agent-execution-settings.repository");
    agentExecutionSettingsRepository.set(1,"high");
    threadService.updateThread(thread.id,1,{agentExecutionStrength:"low"});
    const persisted=agentRunRepository.get(run.id)!;
    expect(persisted.runtimeInput?.requestBudget).toEqual(HOST_REQUEST_BUDGET);
    const before=threadService.getMessageById("recover-assistant",1);
    expect(()=>attachDurableChat(persisted,1)).toThrow();
    await expect(recoverDurableChat(persisted,2,open)).rejects.toThrow();
    await expect(recoverDurableChat(persisted,1,async()=>{throw Error("Driver locked");})).rejects.toThrow(/could not be recovered/);
    expect(agentRunRepository.get(run.id)?.status).toBe("running");
    expect(threadService.getMessageById("recover-assistant",1)).toEqual(before);
    let resumedId:number|undefined;
    stream=await recoverDurableChat(persisted,1,async(input,options)=>{
      expect(options.approval).toBe("resume");

      const reopened=await open(input,options);resumedId=reopened.submissionId;expect((await reopened.pending()).map(p=>p.identity.approvalId)).toEqual([pending.approval.id]);return reopened;
    });
    expect(resumedId).toBe(original);
    let restored=await readDurableChatRun(persisted,1);
    for(let i=0;i<100&&!restored.pendingApproval&&restored.status==="running";i++){
      await new Promise(r=>setTimeout(r,10));
      restored=await readDurableChatRun(persisted,1);
    }
    expect(restored.pendingApproval?.id).toBe(pending.approval.id);
    expect(calls).toBe(2);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    const replay:DurablePublicFrame[]=[];
    const drain=(async()=>{for await(const chunk of stream!){
      for(const line of String(chunk).split("\n"))if(line.startsWith("data: {")){
        const p=JSON.parse(line.slice(6));if(p.type==="data-durable-public")replay.push(parseDurablePublicFrame(p.data)!);
      }
    }})();
    await expect(decideDurableChat(persisted,1,"stale",true)).rejects.toThrow();
    await decideDurableChat(persisted,1,pending.approval.id,true);
    await drain;
    expect(calls).toBe(4);
    expect(agentRunRepository.get(run.id)?.status).toBe("completed");
    expect(agentRunRepository.get(run.id)?.runtimeInput?.requestBudget).toEqual(HOST_REQUEST_BUDGET);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    expect(replay[0]).toMatchObject({kind:"snapshot"});
    expect(replay[0].kind==="snapshot"&&replay[0].items).toEqual(expect.arrayContaining(items.filter(i=>i.kind==="text"&&i.committed)));
    const saved=threadService.getMessageById("recover-assistant",1)!;
    expect(saved.parts.filter(p=>p.type==="text").map(p=>p.text)).toEqual(["Preparing. ","Finished."]);
    expect(threadService.getMessages(thread.id,1).map(m=>m.id)).toEqual(["recover-user","recover-assistant"]);
  }finally{
    stream?.destroy();
    if(!closed){await handle.close();finishAgentRunControl(run.id,lease.leaseId);}
    if(agentRunStore.get(run.id)?.status==="running")await cancelDurableChat(agentRunStore.get(run.id)!,1).catch(()=>{});
  }
},20000);

test.each([false,true])("recovery proves native pre-admission absence; observed history=%s",async(observedHistory)=>{
  const {recoverDurableChat,hasActiveDurableChat}=await import("./chat-transport");
  const main=fauxProvider({provider:"unadmitted-main"}),child=fauxProvider({provider:"unadmitted-child"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  const binding={models,model:{provider:"unadmitted-main",modelId:main.getModel().id},
    childModel:{provider:"unadmitted-child",modelId:child.getModel().id},
    sourceModel:{...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">};
  const thread=threadService.createThread({userId:1,title:"Interrupted admission"});
  const messages=[{role:"user" as const,content:"Inspect"}];
  threadService.createMessage(thread.id,1,{id:"unadmitted-user",role:"user",content:"Inspect",parts:[{type:"text",text:"Inspect"}]});
  const run=agentRunStore.create({threadId:thread.id,userId:1,goal:createAgentGoal("Inspect"),
    assistantMessageId:"unadmitted-assistant",assistantParentId:"unadmitted-user",runtimeInput:{messages,workspaceRoot:root,durableCandidate:true,requestBudget:HOST_REQUEST_BUDGET}});
  agentRunStore.update(run.id,{status:"running"});
  threadService.createMessage(thread.id,1,{id:"unadmitted-assistant",parentId:"unadmitted-user",role:"assistant",content:"",
    parts:observedHistory?[{type:"text",text:"Previously observed native text",id:"entry:99:0"}]:[{type:"data",name:"durable-binding",value:{runId:run.id}}],
    metadata:{lineage:{parentId:"unadmitted-user"},agent:{runtime:"durable",runId:run.id,status:"running"}}});
  const storageRoot=path.join(root,"unadmitted-native");
  const session=await openDurableCandidate({storageRoot,owner:{userId:1,runId:run.id},model:binding.model,models});
  let closed=false;
  try{
    // Preparation left passive native state but never admitted the input.
    await (await session.conversation.submit({type:"write",entry:{kind:"mira.history",data:"passive"}},session.context)).wait(session.context);
    expect(await session.conversation.commit(tx=>tx.submissionByRequest(session.conversation.id,run.id),session.context)).toBeUndefined();
    agentRunStore.clear();
    const persisted=agentRunRepository.get(run.id)!;
    const before=threadService.getMessageById("unadmitted-assistant",1);
    let preparations=0;
    const open=(input:Parameters<typeof openPreparedDurableMain>[0],options:Parameters<typeof openPreparedDurableMain>[1])=>openPreparedDurableMain(input,
      {...options,storageRoot},binding,async()=>{preparations++;throw Error("Preparation must not run for unadmitted recovery");});
    await expect(recoverDurableChat(persisted,2,open)).rejects.toThrow();
    await expect(recoverDurableChat(persisted,1,open)).rejects.toThrow(/could not be recovered/);
    expect(agentRunRepository.get(run.id)?.status).toBe("running");
    expect(threadService.getMessageById("unadmitted-assistant",1)).toEqual(before);
    await session.close();closed=true;
    if(observedHistory){
      await expect(recoverDurableChat(persisted,1,open)).rejects.toThrow(/could not be recovered/);
      expect(agentRunRepository.get(run.id)?.status).toBe("running");
      expect(hasActiveDurableChat(thread.id,1)).toBe(true);
      expect(threadService.getMessageById("unadmitted-assistant",1)).toEqual(before);
    }else{
      await expect(recoverDurableChat(persisted,1,open)).rejects.toThrow(/never admitted/);
      expect(agentRunRepository.get(run.id)).toMatchObject({status:"failed",terminalReason:"durable_not_admitted"});
      expect(hasActiveDurableChat(thread.id,1)).toBe(false);
      expect(threadService.getMessageById("unadmitted-assistant",1)?.metadata?.agent).toMatchObject({status:"failed",runId:run.id});
    }
    expect(threadService.getMessages(thread.id,1).map(m=>m.id)).toEqual(["unadmitted-user","unadmitted-assistant"]);
    expect(preparations).toBe(0);
    expect(main.state.callCount+child.state.callCount).toBe(0);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  }finally{if(!closed)await session.close();}
},20000);

test("application Run and assistant binding roll back together when the binding write fails",async()=>{
  const {startDurableChat,hasActiveDurableChat}=await import("./chat-transport");
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  const thread=threadService.createThread({userId:1,title:"Atomic admission"});
  const messages=[{role:"user" as const,content:"Inspect"}];
  threadService.createMessage(thread.id,1,{id:"atomic-user",role:"user",content:"Inspect",parts:[{type:"text",text:"Inspect"}]});
  const before=threadService.getMessages(thread.id,1);
  let opened=0;
  const sqlite=getSqlite();
  // Fail the actual SQLite insert, not the transaction adapter.
  sqlite.exec("CREATE TEMP TRIGGER reject_assistant_binding BEFORE INSERT ON messages WHEN NEW.id = 'atomic-assistant' BEGIN SELECT RAISE(ABORT, 'injected binding failure'); END;");
  try{
    expect(()=>startDurableChat({threadId:thread.id,userId:1,assistantMessageId:"atomic-assistant",parentId:"atomic-user",goalText:"Inspect",runtimeInput:{messages,workspaceRoot:root}},async()=>{opened++;throw Error("Unexpected native open");})).toThrow(/injected binding failure/);
    expect(opened).toBe(0);
    expect(hasActiveDurableChat(thread.id,1)).toBe(false);
    expect(threadService.getMessages(thread.id,1)).toEqual(before);
  }finally{
    sqlite.exec("DROP TRIGGER reject_assistant_binding");
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
  }
});

test("native completed receipt recovers without preparation, resubmit or relabelling after late cancel",async()=>{
  const f=await fixture(exposure(["read"],["read"]),[fauxAssistantMessage("Completed once.")],[],"start",undefined);
  let h=f.handle;
  try{
    const first=await h.wait();
    expect(first.status).toBe("answered");
    const id=h.submissionId;
    await h.close();
    agentRunStore.clear();
    h=await f.open("resume");
    expect(h.submissionId).toBe(id);
    await h.cancel();
    const recovered=await h.wait();
    expect(recovered.status).toBe("answered");
    expect(recovered.answer).toBe(first.answer);
    expect(recovered.accounting.committedResponses).toBe(1);

    expect(f.prepareCount()).toBe(1);
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test.each(["prepare-failure","cancel","settlement-write-failure"] as const)("native transport failure boundary: %s",async(mode)=>{
  const {startDurableChat,recoverDurableChat,cancelDurableChat,hasActiveDurableChat}=await import("./chat-transport");
  const prior=process.env.MIRA_AGENT_RUNTIME;process.env.MIRA_AGENT_RUNTIME="durable";
  const main=fauxProvider({provider:"boundary-main"}),child=fauxProvider({provider:"boundary-child"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  main.setResponses([fauxAssistantMessage("Only answer.")]);
  const binding={models,model:{provider:"boundary-main",modelId:main.getModel().id},childModel:{provider:"boundary-child",modelId:child.getModel().id},
    sourceModel:{...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">};
  const thread=threadService.createThread({userId:1,title:"Boundary "+mode});
  const messages=[{role:"user" as const,content:"Inspect"}];
  threadService.createMessage(thread.id,1,{id:"boundary-user",role:"user",content:"Inspect",parts:[{type:"text",text:"Inspect"}]});
  let entered!:()=>void,release!:()=>void;
  const preparing=new Promise<void>(r=>{entered=r;});
  const gate=new Promise<void>(r=>{release=r;});
  let preparations=0;
  const storageRoot=path.join(root,"boundary-native");
  const open=(input:Parameters<typeof openPreparedDurableMain>[0],options:Parameters<typeof openPreparedDurableMain>[1])=>openPreparedDurableMain(input,
    {...options,storageRoot,skills:false},binding,async()=>{
      preparations++;entered();
      if(mode==="prepare-failure")throw Error("Preparation failed");
      if(mode==="cancel")await gate;
      return {toolExposure:exposure(["read"],["read"])};
    });
  if(mode==="settlement-write-failure")getSqlite().exec("CREATE TEMP TRIGGER reject_settlement BEFORE UPDATE ON agent_runs WHEN NEW.status = 'completed' BEGIN SELECT RAISE(ABORT, 'injected settlement failure'); END;");
  const started=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:"boundary-assistant",parentId:"boundary-user",goalText:"Inspect",runtimeInput:{messages,workspaceRoot:root}},open);
  let stream:Awaited<ReturnType<typeof recoverDurableChat>>|undefined;
  try{
    await preparing;
    if(mode==="cancel"){
      const cancelled=cancelDurableChat(started.run,1);release();
      expect((await cancelled).status).toBe("cancelled");
    }
    await started.settled;
    if(mode==="settlement-write-failure"){
      expect(agentRunRepository.get(started.run.id)?.status).toBe("running");
      expect(agentRunStore.get(started.run.id)?.status).toBe("running");
      expect(hasActiveDurableChat(thread.id,1)).toBe(true);
      expect(threadService.getMessageById("boundary-assistant",1)?.content).toBe("Only answer.");
      getSqlite().exec("DROP TRIGGER reject_settlement");
      stream=await recoverDurableChat(agentRunRepository.get(started.run.id)!,1,open);
      for await(const _ of stream){}
      expect(agentRunRepository.get(started.run.id)?.status).toBe("completed");
      expect(main.state.callCount).toBe(1);
    }else{
      expect(agentRunRepository.get(started.run.id)).toMatchObject({status:mode==="cancel"?"cancelled":"failed",terminalReason:"durable_not_admitted"});
      expect(main.state.callCount).toBe(0);
      const native=await openDurableCandidate({storageRoot,owner:{userId:1,runId:started.run.id},model:binding.model,models});
      try{expect(await native.conversation.commit(tx=>tx.submissionByRequest(native.conversation.id,started.run.id),native.context)).toBeUndefined();}
      finally{await native.close();}
    }
    expect(preparations).toBe(1);
    expect(hasActiveDurableChat(thread.id,1)).toBe(false);
    expect(threadService.getMessages(thread.id,1).map(m=>m.id)).toEqual(["boundary-user","boundary-assistant"]);
  }finally{
    release();started.stream.destroy();stream?.destroy();
    getSqlite().exec("DROP TRIGGER IF EXISTS reject_settlement");
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
  }
},20000);


test("Child native search and actual stdio call stay inside parent's MCP authority",async()=>{
  initializeExternalMcpDatabase();
  const ids=["child-allowed","child-forbidden"];
  const markers=ids.map(id=>path.join(root,id+".calls"));
  try{
    for(let i=0;i<ids.length;i++){
      const s=createExternalMcpServer({id:ids[i],displayName:ids[i],transport:{kind:"stdio",command:process.execPath,
        args:[path.resolve("src/test-support/mcp-stdio-fixture.cjs"),"normal",markers[i]]},disclaimerAccepted:true});
      await connectExternalMcpServer(s.id);await discoverExternalMcpServer(s.id);updateExternalMcpAccess(s.id,{agentEnabled:true});
    }
    const [allowed,forbidden]=ids.map(id=>"mcp:"+id+":tool:health_check");
    const [allowedName,forbiddenName]=[allowed,forbidden].map(externalMcpModelName);
    const d=getToolImplementation(allowed)!.definition;
    const view:AgentToolExposureState={eligibleTools:[allowed],exposedTools:[],toolMeta:[{
      toolId:d.id,title:d.title,description:d.description,domain:d.domain,source:d.source,capabilities:d.capabilities
    }]};
    const f=await fixture(view,[turn(call("parent","delegate_task",{goal:"Check allowed fixture",acceptanceCriteria:["Actual healthy result"]})),fauxAssistantMessage("Checked.")],[
      turn(call("search","tool_search",{query:"health check fixture"})),
      ctx=>{
        const visible=ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name);
        expect(visible).toContain(allowedName);expect(visible).not.toContain(forbiddenName);
        return turn(call("forged",forbiddenName,{}),call("allowed",allowedName,{}));
      },
      fauxAssistantMessage("Healthy.")
    ],"start");
    const h=f.handle;
    try{
      const p=await pendingChild(h);expect(p.identity.toolId).toBe(allowed);
      expect(fs.existsSync(markers[0])).toBe(false);
      expect(fs.existsSync(markers[1])).toBe(false);
      expect(await h.decide(1,p.identity,true)).toBe("delivered");
      const r=await h.wait();
      expect(r.status).toBe("answered");
      expect(fs.readFileSync(markers[0],"utf8")).toBe("call\n");
      expect(fs.existsSync(markers[1])).toBe(false);
      expect(results(r.entries)[0].details).toMatchObject({status:"returned",evidence:[{toolId:allowed,nativeCallId:"allowed"}]});
    }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
  }finally{clearExternalMcpServers();}
},20000);

test.each([false,true])("Child sees actual image; Main image transfer is explicitly requested=%s",async(includeImageEvidence)=>{
  const png=await sharp({create:{width:48,height:48,channels:3,background:"blue"}}).png().toBuffer();
  fs.writeFileSync(path.join(root,"fixture.png"),png);
  const f=await fixture(exposure(["read"],["read"]),[
    turn(call("parent","delegate_task",{goal:"Inspect fixture.png",acceptanceCriteria:["Report image"],includeImageEvidence})),
    ctx=>{
      const result=ctx.messages.find(m=>m.role==="toolResult"&&m.toolCallId==="parent");
      if(result?.role!=="toolResult")throw Error("Missing delegate result");
      expect(result.isError).toBe(false);
      expect(result.content.some(b=>b.type==="image")).toBe(includeImageEvidence);
      expect(JSON.stringify(result.details)).toContain("entryId");
      return fauxAssistantMessage("Verified findings.");
    }
  ],[
    turn(call("child","read",{path:"fixture.png"})),
    ctx=>{
      const result=ctx.messages.find(m=>m.role==="toolResult"&&m.toolCallId==="child");
      if(result?.role!=="toolResult")throw Error("Missing child image");
      expect(result.content.some(b=>b.type==="image")).toBe(true);
      return fauxAssistantMessage("Child inspected the image.");
    }
  ],undefined,undefined,undefined,undefined,true);
  try{
    const r=await f.handle.wait();
    expect(r.status).toBe("answered");
    expect(JSON.stringify(r.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult").map(m=>m.details))).not.toContain(png.toString("base64"));
    const m=r.entries.flatMap(e=>e.model??[]).find(m=>m.role==="toolResult"&&m.toolCallId==="parent");
    expect(m?.role).toBe("toolResult");
    if(m?.role==="toolResult")expect(m.content.some(b=>b.type==="image")).toBe(includeImageEvidence);
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("truncated Child output is incomplete even with successful prior tool evidence", async()=>{
  const r=await run(exposure(["read"],["read"]),[
    turn(call("parent-truncated","delegate_task",task)),
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain("output limit");return fauxAssistantMessage("Child did not finish; I can still report that the note was read.");},
  ],[
    turn(call("child-read","read",{path:"note.txt"})),
    fauxAssistantMessage("Partial Child report",{stopReason:"length"}),
  ]);
  expect(r.result.status).toBe("answered");
  expect(results(r.result.entries)[0]).toMatchObject({isError:true,details:{status:"incomplete",reason:"output_limit",evidence:[{nativeCallId:"child-read",toolId:"read"}]}});
  expect(results(r.childEntries[0])[0]).toMatchObject({isError:false,toolName:"read"});
},20000);


test("chat transport persists and replays native length outcome and partial text without another generation",async()=>{
  const {startDurableChat,attachDurableChat}=await import("./chat-transport");
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  const main=fauxProvider({provider:"truncated-transport-main"});
  const child=fauxProvider({provider:"truncated-transport-child"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  let calls=0;
  main.setResponses([()=>{calls++;return fauxAssistantMessage([fauxText("Partial output"),call("cut-off","edit",{})],{stopReason:"length"});}]);
  const model={provider:"truncated-transport-main",modelId:main.getModel().id};
  const childModel={provider:"truncated-transport-child",modelId:child.getModel().id};
  const sourceModel={...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">;
  const thread=threadService.createThread({userId:1,title:"Truncated transport fixture"});
  const messages=[{role:"user" as const,content:"Edit the note."}];
  threadService.createMessage(thread.id,1,{id:"length-user",role:"user",content:messages[0].content,parts:[{type:"text",text:messages[0].content}]});
  const started=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:"length-assistant",parentId:"length-user",goalText:messages[0].content,runtimeInput:{messages,workspaceRoot:root}},
    (input,options)=>openPreparedDurableMain(input,{...options,storageRoot:path.join(root,"length-transport"),skills:false},{models,model,sourceModel,childModel},async()=>({toolExposure:exposure(["edit"],["edit"])})));
  try {
    const collect=async(stream:typeof started.stream)=>{
      let wire="";for await(const chunk of stream)wire+=String(chunk);
      const packets=wire.split("\n").filter(line=>line.startsWith("data: {")).map(line=>JSON.parse(line.slice(6)));
      let view=createPublicMessageProjection({userId:1,threadId:thread.id,runId:started.run.id});
      for(const packet of packets)if(packet.type==="data-durable-public"){
        const frame=parseDurablePublicFrame(packet.data);expect(frame).not.toBeNull();view=reducePublicFrame(view,frame!);
      }
      expect(packets.find(p=>p.type==="finish")?.finishReason).toBe("error");
      expect(view.connection).toBe("terminal");
      return publicMessageParts(view,true);
    };
    const live=await collect(started.stream);await started.settled;
    const stored=agentRunRepository.get(started.run.id)!;
    expect(stored).toMatchObject({status:"failed",terminalReason:"output_limit"});
    const saved=threadService.getMessageById("length-assistant",1)!;
    expect(saved.content).toBe("Partial output");
    expect(saved.parts).toEqual(live);
    expect(saved.parts).toContainEqual(expect.objectContaining({type:"data",name:"durable-activity",value:expect.objectContaining({kind:"run_outcome",status:"unanswered",reason:"output_limit"})}));
    expect(await collect(attachDurableChat(stored,1))).toEqual(saved.parts);
    expect(calls).toBe(1);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  } finally {
    started.stream.destroy();await started.settled.catch(()=>{});
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
  }
},20000);


test("Child corrects a real grep directory argument error, then returns evidence to Main",async()=>{
  fs.writeFileSync(path.join(root,"pelican-bike.svg"),"<svg><!-- fixture --></svg>");
  const f=await fixture(exposure(["grep","read"],["grep","read"]),[
    turn(call("parent-grep","delegate_task",{goal:"Inspect the SVG comment",acceptanceCriteria:["Return actual matching text"]})),
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain("fixture --");return fauxAssistantMessage("SVG comment checked.");}
  ],[
    turn(call("bad-dir","grep",{pattern:"<!--",path:"pelican-bike.svg",literal:true})),
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain("cwd must be an existing workspace directory");return turn(call("fixed-dir","grep",{pattern:"<!--",path:".",include:"pelican-bike.svg",literal:true}));},
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain("fixture --");return fauxAssistantMessage("Found SVG comment.");}
  ],"start");
  try{
    const r=await f.handle.wait();expect(r.status).toBe("answered");expect(r.answer).toBe("SVG comment checked.");
    expect(results(r.entries)[0]).toMatchObject({isError:false,details:{status:"returned",failedCalls:[expect.objectContaining({nativeCallId:"bad-dir"})],evidence:[expect.objectContaining({nativeCallId:"fixed-dir",toolId:"grep"})]}});
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);


test("tool-reported error is not accepted as Child success evidence",async()=>{
  registerTool({...readTool,execute:()=>({content:[{type:"text",text:"Fixture tool failed to retrieve content."}],isError:true})});
  const r=await run(exposure(["read"],["read"]),[
    turn(call("parent-tool-error","delegate_task",task)),
    fauxAssistantMessage("The Child could not verify the resource.")
  ],[turn(call("child-tool-error","read",{path:"note.txt"})),fauxAssistantMessage("Resource could not be read.")]);
  expect(r.result.status).toBe("answered");
  expect(results(r.childEntries[0])[0]).toMatchObject({isError:true,details:{status:"failed"}});
  expect(results(r.result.entries)[0]).toMatchObject({isError:true,details:{status:"incomplete",evidence:[],failedCalls:[expect.objectContaining({nativeCallId:"child-tool-error",toolId:"read"})]}});
},20000);

test("committed file references survive native cancellation and reattachment; unreferenced files remain browseable",async()=>{
  const {startDurableChat,attachDurableChat,readDurableChatRun,cancelDurableChat}=await import("./chat-transport");
  const {readWorkspaceFileView}=await import("@/services/workspace-files.service");
  const prior=process.env.MIRA_AGENT_RUNTIME;
  process.env.MIRA_AGENT_RUNTIME="durable";
  const main=fauxProvider({provider:"file-settlement-main"});
  const models=createModels();models.setProvider(main.provider);
  const binding={models,model:{provider:"file-settlement-main",modelId:main.getModel().id},
    childModel:{provider:"file-settlement-main",modelId:main.getModel().id},
    sourceModel:{...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">};
  const href="#mira-workspace/note.txt";
  const delivered="[Note]("+href+")";
  // Already existing synthetic files; this test proves settlement, not model
  // authorship or file writing. The cancelled case parks at real approval.
  const tool="edit";
  main.setResponses([fauxAssistantMessage([fauxText(delivered),call("file-settlement-tool",tool,editArgs)],{stopReason:"toolUse"})]);
  const workspaceRoot=path.join(root,"workspace");
  fs.mkdirSync(workspaceRoot);
  fs.writeFileSync(path.join(workspaceRoot,"note.txt"),marker);
  fs.writeFileSync(path.join(workspaceRoot,"unreferenced.txt"),"not delivered");
  const workspace=threadService.createChatWorkspace({userId:1,name:"Settlement files",rootPath:workspaceRoot});
  const thread=threadService.createThread({userId:1,title:"File settlement",workspaceId:workspace.id});
  const prompt="Return existing note.";
  threadService.createMessage(thread.id,1,{id:"file-settlement-user",role:"user",content:prompt,parts:[{type:"text",text:prompt}]});

  const messageId="file-settlement-assistant";
  const started=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:messageId,parentId:"file-settlement-user",goalText:prompt,
    runtimeInput:{messages:[{role:"user",content:prompt}],workspaceRoot}},(input,options)=>
    openPreparedDurableMain(input,{...options,storageRoot:path.join(root,"file-settlement-native"),skills:false},binding,
      async()=>({toolExposure:exposure([tool],[tool])})));
  const frames:string[]=[];
  started.stream.on("data",chunk=>frames.push(String(chunk)));
  try{
    {
      let pending=false;
      for(let i=0;i<200;i++){
        const status=await readDurableChatRun(agentRunStore.get(started.run.id)!,1);
        if(status.pendingApproval){pending=true;break;}
        await new Promise(r=>setTimeout(r,25));
      }
      expect(pending).toBe(true);
      const running=await readWorkspaceFileView({userId:1,source:{threadId:thread.id,reference:{messageId,href}}},"preview");
      expect(running.preview).toEqual({kind:"text",text:marker});
      await cancelDurableChat(started.run,1);
    }
    await started.settled;
    expect(agentRunRepository.get(started.run.id)?.status).toBe("cancelled");
    expect(frames.join("")).toContain("cancelled");
    const saved=threadService.getMessageById(messageId,1)!;
    expect(saved.parts.some(p=>p.type==="text"&&p.text===delivered&&p.id)).toBe(true);
    const replay:string[]=[];
    for await(const chunk of attachDurableChat(agentRunRepository.get(started.run.id)!,1))replay.push(String(chunk));
    expect(replay.join("")).toContain(href);
    resetDatabaseClients();
    const source={threadId:thread.id,reference:{messageId,href}};
    const resolved=await readWorkspaceFileView({userId:1,source},"preview");
    expect(resolved.preview).toEqual({kind:"text",text:marker});
    await expect(readWorkspaceFileView({userId:1,source:{threadId:thread.id,reference:{messageId,href:"#mira-workspace/unreferenced.txt"}}},"metadata")).rejects.toThrow(/not been committed/);
    const current=await readWorkspaceFileView({userId:1,source:{threadId:thread.id}},"children");
    expect(current.entries?.map(e=>e.relativePath)).toContain("unreferenced.txt");
    expect((await readWorkspaceFileView({userId:1,source:current.target.source,scopeKey:current.target.scopeKey,relativePath:"unreferenced.txt"},"preview")).preview).toEqual({kind:"text",text:"not delivered"});
    expect(fs.readFileSync(path.join(workspaceRoot,"note.txt"),"utf8")).toBe(marker);
    expect(main.state.callCount).toBe(1);
  }finally{
    started.stream.destroy();
    const run=agentRunStore.get(started.run.id);
    if(run&&["running","waiting_approval"].includes(run.status))await cancelDurableChat(run,1).catch(()=>{});
    await started.settled.catch(()=>{});
    if(prior===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prior;
  }
},20000);

const tinyBudget = { softRequests: 1, reportAt: 2, graceRequests: 1 };
function assertBudgetNotice(messages: readonly import("pi-ai-durable").Message[], phase: "normal"|"soft"|"report") {
  const system = messages.filter(m => m.role === "system");
  const notices = system.filter(m => typeof m.content === "string" && m.content.startsWith("Execution budget:"));
  expect(notices).toHaveLength(phase === "normal" ? 0 : 1);
  if (phase !== "normal") expect(notices[0].content).toContain(phase === "soft" ? "soft limit reached" : "report phase");
  if (phase === "report") {
    const offered = new Set<string>();
    for (const m of system) {
      for (const t of m.toolsRemoved ?? []) offered.delete(t.name);
      for (const t of m.toolsAdded ?? []) offered.add(t.name);
    }
    expect([...offered]).toEqual([]);
  }
}

test("G09-C real Child exhausts independently, approved effects survive reopen, Main gets partial evidence and another Child finishes",async()=>{
  const f=await fixture(exposure(["read","edit"],["read","edit"]),[
    ctx=>{assertBudgetNotice(ctx.messages,"normal");return turn(call("first-child","delegate_task",task));},
    ctx=>{
      assertBudgetNotice(ctx.messages,"soft");
      const text=JSON.stringify(ctx.messages);
      expect(text).toContain("Child exhausted its independent request budget");
      expect(text).toContain("partial finding");
      expect(text).toContain(marker);
      return turn(call("second-child","delegate_task",task));
    },
    ctx=>{assertBudgetNotice(ctx.messages,"report");expect(JSON.stringify(ctx.messages)).toContain("Second child done");return fauxAssistantMessage("Main finished with partial findings.");},
  ],[
    ctx=>{assertBudgetNotice(ctx.messages,"normal");return turn(call("read-first","read",{path:"note.txt"}));},
    ctx=>{assertBudgetNotice(ctx.messages,"soft");return turn(call("edit-first","edit",editArgs));},
    ctx=>{
      assertBudgetNotice(ctx.messages,"report");
      return fauxAssistantMessage([fauxText("partial finding"),call("report-write","edit",{path:"note.txt",edits:[{oldText:"APPROVED",newText:"UNAUTHORIZED"}]})],{stopReason:"toolUse"});
    },
    ctx=>{assertBudgetNotice(ctx.messages,"normal");return turn(call("read-second","read",{path:"note.txt"}));},
    ctx=>{assertBudgetNotice(ctx.messages,"soft");expect(JSON.stringify(ctx.messages)).toContain("APPROVED");return fauxAssistantMessage("Second child done");}
  ],"start",undefined,undefined,undefined,false,tinyBudget);
  let h=f.handle;
  try{
    const pending=await pendingChild(h);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    await h.close();h=await f.open("resume");
    expect(await h.pending()).toEqual([pending]);
    expect(await h.decide(1,pending.identity,true)).toBe("delivered");
    const r=await h.wait();
    expect(r.status).toBe("answered");expect(r.answer).toBe("Main finished with partial findings.");
    expect(r.accounting.committedResponses).toBe(8);
    const childResults=results(r.entries);
    expect(childResults[0]).toMatchObject({isError:true,details:{status:"incomplete",reason:"budget_exhausted",evidence:expect.arrayContaining([expect.objectContaining({toolId:"read"}),expect.objectContaining({toolId:"edit"})])}});
    expect(childResults[1]).toMatchObject({isError:false,details:{status:"returned"}});
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    expect(await h.pending()).toEqual([]);
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
  const session=await openDurableCandidate({storageRoot:f.storageRoot,owner:{userId:1,runId:f.owner.id},models:f.models,model:f.model});
  try{
    const rows=(await session.harness.commit(tx=>tx.scanConversations({},20),session.context)).items;
    const counts=await Promise.all(rows.map(async c=>{
      const doc=await session.harness.snapshot(ConversationRequestBudgetDoc,c.id,session.context);
      return {main:!c.owner,used:Object.keys(doc!.admissions).length,exhausted:doc!.exhausted===true};
    }));
    expect(counts).toEqual(expect.arrayContaining([{main:true,used:3,exhausted:false},{main:false,used:3,exhausted:true},{main:false,used:2,exhausted:false}]));
    expect((await session.harness.inspect(session.context)).tasks).toEqual([]);
  }finally{await session.close();}
},20000);

test("G09-C Main report completion at the last allowance does not get labelled exhausted",async()=>{
  const f=await fixture(exposure(["read"],["read"]),[
    ctx=>{assertBudgetNotice(ctx.messages,"normal");return turn(call("read-one","read",{path:"note.txt"}));},
    ctx=>{assertBudgetNotice(ctx.messages,"soft");return turn(call("read-two","read",{path:"note.txt"}));},
    ctx=>{assertBudgetNotice(ctx.messages,"report");return fauxAssistantMessage("Final report.");}
  ],[],"start",undefined,undefined,undefined,false,tinyBudget);
  try {
    const r=await f.handle.wait();
    expect(r.status).toBe("answered");expect(r.answer).toBe("Final report.");
    expect(r.accounting.committedResponses).toBe(3);
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},10000);

test("G09-C Main exhaustion preserves committed workspace links, no report-phase edit or new provider dispatch",async()=>{
  const {recoverDurableChat,attachDurableChat}=await import("./chat-transport");
  const {readWorkspaceFileView}=await import("@/services/workspace-files.service");
  const main=fauxProvider({provider:"g09c-file-main"}),child=fauxProvider({provider:"g09c-file-child"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  const model={provider:"g09c-file-main",modelId:main.getModel().id};
  const binding={models,model,childModel:{provider:"g09c-file-child",modelId:child.getModel().id},sourceModel:{...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">};
  const href="#mira-workspace/note.txt",delivered="[Note]("+href+")",prompt="Return note.";
  main.setResponses([
    fauxAssistantMessage([fauxText(delivered),call("first","read",{path:"note.txt"})],{stopReason:"toolUse"}),
    turn(call("edit-before-report","edit",editArgs)),
    ctx=>{assertBudgetNotice(ctx.messages,"report");return turn(call("edit-after-report","edit",{path:"note.txt",edits:[{oldText:"APPROVED",newText:"UNAUTHORIZED"}]}));},
    fauxAssistantMessage("Must never dispatch."),
  ]);
  const thread=threadService.createThread({userId:1,title:"G09-C file"});
  const messages=[{role:"user" as const,content:prompt}];
  const parentId="g09c-file-user",messageId="g09c-file-assistant";
  threadService.createMessage(thread.id,1,{id:parentId,role:"user",content:prompt,parts:[{type:"text",text:prompt}]});
  const owner=agentRunStore.create({threadId:thread.id,userId:1,goal:createAgentGoal(prompt),assistantMessageId:messageId,assistantParentId:parentId,runtimeInput:{messages,workspaceRoot:root,durableCandidate:true,requestBudget:{version:1,policy:tinyBudget}}});
  agentRunStore.update(owner.id,{status:"running"});
  const lease=startAgentRunControlLease(owner.id);
  const storageRoot=path.join(root,"g09c-file");
  const frames:DurablePublicFrame[]=[];
  const open=(input:Parameters<typeof openPreparedDurableMain>[0],options:Parameters<typeof openPreparedDurableMain>[1])=>openPreparedDurableMain(input,{...options,storageRoot,skills:false},binding,async()=>({toolExposure:exposure(["read","edit"],["read","edit"])}));
  const h=await open({...owner.runtimeInput!,runId:owner.id,goal:owner.goal,userId:1,threadId:thread.id,runControlLeaseId:lease.leaseId},{storageRoot,maxTurns:null,requestBudget:tinyBudget,child:true,approval:"start",onPublicEvent:f=>frames.push(f)});
  let closed=false;
  try{
    const p=await pendingChild(h);
    expect(main.state.callCount).toBe(2);
    let view=createPublicMessageProjection({userId:1,runId:owner.id,threadId:thread.id});
    for(const f of frames)view=reducePublicFrame(view,f);
    const parts=publicMessageParts(view,true);
    threadService.createMessage(thread.id,1,{id:messageId,parentId,role:"assistant",content:delivered,parts,metadata:{lineage:{parentId},agent:{runtime:"durable",runId:owner.id,status:"waiting_approval"}}});
    await h.close();closed=true;finishAgentRunControl(owner.id,lease.leaseId);agentRunStore.clear();
    const persisted=agentRunRepository.get(owner.id)!;
    const stream=await recoverDurableChat(persisted,1,open);
    const replay:string[]=[];
    const drain=(async()=>{for await(const chunk of stream)replay.push(String(chunk));})();
    const {decideDurableChat,readDurableChatRun}=await import("./chat-transport");
    let restored=await readDurableChatRun(persisted,1);
    for(let i=0;i<100&&!restored.pendingApproval&&restored.status==="running";i++){
      await new Promise(r=>setTimeout(r,10));
      restored=await readDurableChatRun(persisted,1);
    }
    expect(restored.pendingApproval?.id).toBe(p.approval.id);
    await decideDurableChat(persisted,1,p.approval.id,true);
    await drain;
    expect(main.state.callCount).toBe(3);
    expect(agentRunRepository.get(owner.id)?.status).toBe("blocked");
    expect(replay.join("")).toContain("budget_exhausted");
    const terminalReplay:string[]=[];
    for await(const chunk of attachDurableChat(agentRunRepository.get(owner.id)!,1))terminalReplay.push(String(chunk));
    expect(terminalReplay.join("")).toContain(href);
    resetDatabaseClients();
    expect((await readWorkspaceFileView({userId:1,source:{threadId:thread.id,reference:{messageId,href}}},"preview")).preview).toEqual({kind:"text",text:"APPROVED"});
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
  }finally{
    if(!closed){await h.close();finishAgentRunControl(owner.id,lease.leaseId);}
    else {
      const {cancelDurableChat}=await import("./chat-transport");
      const active=agentRunStore.get(owner.id);
      if(active?.status==="running")await cancelDurableChat(active,1).catch(()=>{});
    }
  }
},20000);

// DSK-041: official SQLite storage + readOnly Harness on the original
// isolated fixture DB, after the native driver has closed.
test("trajectory: committed Main/Child inputs, receipts and usage survive a read-only Harness on the original fixture", async () => {
  const spy = vi.spyOn(readTool, "execute");
  const f = await fixture(exposure(["read"],["read"]), [
    turn(call("main-ok","read",{path:"note.txt"})),
    turn(call("main-fail","read",{path:"missing.txt"})),
    turn(call("main-delegate","delegate_task",task)),
    fauxAssistantMessage("Finished.")
  ], [turn(call("child-ok","read",{path:"note.txt"})),fauxAssistantMessage(marker)]);
  try {
    const result = await f.handle.wait();
    expect(result.status).toBe("answered");
    expect(f.modelCalls()).toBe(6);
    expect(spy).toHaveBeenCalledTimes(3);
    await f.handle.close();
    const file = path.join(f.storageRoot,createHash("sha256").update(JSON.stringify([1,f.owner.id])).digest("hex")+".sqlite");
    const hash = () => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const before = hash();
    const fileNamesBefore=fs.readdirSync(f.storageRoot).sort();
    const ctx = trajectoryContext;
    const h = await Harness.open(await openNodeSqliteStorage(file), {models:f.models, registry:createRegistry(), readOnly:true},ctx);
    try {
      expect(h.wake()).toEqual({active:false});
      expect(()=>h.resume()).toThrow(ReadOnlySession);
      const main = await h.conversation(f.handle.conversationId,ctx);
      expect(main).toBeDefined();
      await expect(main!.submit({type:"input",content:"must not run"},ctx)).rejects.toThrow(ReadOnlySession);
      await expect(h.commit(tx=>tx.appendEntry(main!.id,{kind:"test.forbidden"}),ctx)).rejects.toThrow(ReadOnlySession);
      const scanStarted=performance.now();
      const all = await h.commit(async tx=>{
        const conversations = (await tx.scanConversations({},10)).items;
        const entries = [];
        const tasks = [];
        let pages = 0;
        for (const c of conversations) {
          let cursor:Cursor|undefined;
          do {
            const page = await tx.scanEntries({conversationId:c.id,order:"ascending"},2,cursor);
            entries.push(...page.items);
            pages++;
            cursor=page.next;
          } while(cursor!==undefined);
        }
        let cursor:Cursor|undefined;
        do {
          const page=await tx.scanTasks({},2,cursor);
          tasks.push(...page.items);
          cursor=page.next;
        } while(cursor!==undefined);
        return {conversations,entries,tasks,pages};
      },ctx);
      expect(all.conversations).toHaveLength(2);
      expect(all.conversations.find(c=>c.owner)?.owner?.conversationId).toBe(main!.id);
      expect(all.pages).toBeGreaterThan(2);
      const scanMs=performance.now()-scanStarted;
      expect(new Set(all.tasks.map(t=>t.id)).size).toBe(all.tasks.length);
      const tools=all.tasks.filter(t=>t.kind==="pi.tool");
      expect(tools.length).toBe(4);
      expect(tools.every(t=>t.state.status==="terminal" && typeof t.startedAt==="number" && typeof t.endedAt==="number" && t.endedAt>=t.startedAt)).toBe(true);
      const child=all.conversations.find(c=>c.owner)!;
      expect(tools.some(t=>t.id===child.owner?.taskId && t.conversationId===main!.id)).toBe(true);
      expect(new Set(all.entries.map(e=>e.id)).size).toBe(all.entries.length);
      const assistantCalls=all.entries.filter(AssistantEntry.is).flatMap(e=>(e.model??[]).flatMap(m=>m.role==="assistant"?m.content.filter(c=>c.type==="toolCall"):[]));
      expect(assistantCalls).toEqual(expect.arrayContaining([
        expect.objectContaining({id:"main-ok",name:"read",arguments:{path:"note.txt"}}),
        expect.objectContaining({id:"main-fail",name:"read",arguments:{path:"missing.txt"}}),
        expect.objectContaining({id:"child-ok",name:"read",arguments:{path:"note.txt"}})
      ]));
      const receipts=all.entries.filter(ToolResultEntry.is).flatMap(e=>(e.model??[]).filter(m=>m.role==="toolResult"));
      expect(receipts.find(m=>m.toolCallId==="main-ok")?.isError).toBe(false);
      expect(receipts.find(m=>m.toolCallId==="main-fail")?.isError).toBe(true);
      expect(receipts.find(m=>m.toolCallId==="child-ok")?.isError).toBe(false);
      expect(JSON.stringify(receipts.find(m=>m.toolCallId==="main-ok")?.content)).toContain(marker);
      expect(await nativeRunAccounting(h,ctx)).toEqual(result.accounting);
      for(const c of all.conversations) expect(await h.snapshot(UsageDoc,c.id,ctx)).toBeDefined();
      console.log("DSK-041 history fixture",{conversations:all.conversations.length,entries:all.entries.length,pages:all.pages,tasks:all.tasks.length,scanMs,modelCalls:f.modelCalls(),toolCalls:spy.mock.calls.length,committedResponses:result.accounting.committedResponses});
    } finally { await h.close(ctx); }
    // Independent process reads the same original fixture file with no
    // registered provider or task extensions.
    const probe=execFileSync(process.execPath,["--input-type=module","-e",`
      import { Harness,createRegistry,ToolResultEntry } from "@earendil-works/pi-durable";
      import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
      import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
      import { createModels } from "pi-ai-durable";
      const h=await Harness.open(await openNodeSqliteStorage(process.argv[1]),{models:createModels(),registry:createRegistry(),readOnly:true},ctx);
      try{
        const result=await h.commit(async tx=>{
          const cs=(await tx.scanConversations({},10)).items;
          const entries=(await Promise.all(cs.map(c=>tx.scanEntries({conversationId:c.id,order:"ascending"},128)))).flatMap(p=>p.items);
          return {conversations:cs.length,entries:entries.length,receipts:entries.filter(ToolResultEntry.is).length,wake:h.wake()};
        },ctx);
        console.log(JSON.stringify(result));
      }finally{await h.close(ctx);}
    `,file],{cwd:path.resolve(process.cwd()),encoding:"utf8",timeout:5000});
    expect(JSON.parse(probe)).toEqual({conversations:2,entries:16,receipts:4,wake:{active:false}});
    console.log("DSK-041 independent process original",probe.trim());
    expect(hash()).toBe(before);
    expect(fs.readdirSync(f.storageRoot).sort()).toEqual(fileNamesBefore);
    expect(f.modelCalls()).toBe(6);
    expect(spy).toHaveBeenCalledTimes(3);
    // The native file is retained independently of the application thread.
    expect(threadService.deleteThread(f.owner.threadId,1)).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
    expect(hash()).toBe(before);
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id,f.lease.leaseId);
    spy.mockRestore();
  }
}, 20000);

// DSK-042 exercises the actual Host admission, native driver, authenticated
// HTTP read surface and reopened original storage, not a fabricated trace.
test("trajectory HTTP: live parallel runs, paged Main/Child facts, original history, denied access and detached observer",async()=>{
  const {startDurableChat,cancelDurableChat,activeTrajectorySource}=await import("./chat-transport");
  const {observeTrajectory}=await import("./trajectory-service");
  const {default:Fastify}=await import("fastify");
  const {default:agentRoutes}=await import("../routes");
  const {sendRouteError}=await import("@/utils/route-errors");
  const {createAccessToken}=await import("@/db/auth.db");
  const {userRepository}=await import("@/db/repositories");
  const {getRequiredRemoteScope}=await import("@/services/remote-device-auth.service");
  const {cloudLocalRequestAuthority,CLOUD_INTERNAL_REQUEST_HEADER}=await import("@/services/cloud-local-request-authority.service");
  const {tailscaleRemoteAccessRepository}=await import("@/db/repositories/tailscale-remote-access.repository");
  const {cloudRemoteAccessMode}=await import("@/services/cloud-remote-access-mode.service");
  const prev=process.env.MIRA_AGENT_RUNTIME,prevRoot=process.env.UI_CHAT_DATABASE_DIR;
  process.env.MIRA_AGENT_RUNTIME="durable";process.env.UI_CHAT_DATABASE_DIR=root;
  const app=Fastify();app.setErrorHandler(sendRouteError);await app.register(agentRoutes);
  const admin=userRepository.findById(1)!;
  const other=userRepository.create({username:"trace-other-"+crypto.randomUUID(),passwordHash:"fixture",role:"user",isActive:true});
  const headers={authorization:"Bearer "+createAccessToken(admin)},foreign={authorization:"Bearer "+createAccessToken(other)};
  const title=vi.spyOn(providerProxyService,"generateTextForRole").mockResolvedValue("Fixture title");
  const release=Promise.withResolvers<void>(),releaseB=Promise.withResolvers<void>();
  const atEnd=Promise.withResolvers<void>(),atB=Promise.withResolvers<void>();
  const main=fauxProvider({provider:"trajectory-main"}),child=fauxProvider({provider:"trajectory-child"}),b=fauxProvider({provider:"trajectory-other"});
  const models=createModels();for(const p of [main,child,b])models.setProvider(p.provider);
  main.setResponses([
    fauxAssistantMessage([fauxThinking("PRIVATE_REASONING"),fauxText("Public work. "),call("read-a","read",{path:"note.txt"})],{stopReason:"toolUse"}),
    turn(call("read-error","read",{path:"missing.txt"})),
    turn(call("delegate-a","delegate_task",task)),
    async()=>{atEnd.resolve();await release.promise;return fauxAssistantMessage("A complete.");}
  ]);
  child.setResponses([turn(call("child-read","read",{path:"note.txt"})),fauxAssistantMessage("PRIVATE_CHILD_REPORT "+marker)]);
  b.setResponses([async()=>{atB.resolve();await releaseB.promise;return fauxAssistantMessage("ONLY_OTHER_THREAD");}]);
  const fixtureText=marker+"\npassword: SYNTHETIC_TRAJECTORY_VALUE";
  fs.writeFileSync(path.join(root,"note.txt"),fixtureText);
  const spy=vi.spyOn(readTool,"execute");
  function start(provider:typeof main){
    const thread=threadService.createThread({userId:1,title:"Trajectory fixture"});
    const parent=threadService.createMessage(thread.id,1,{role:"user",content:"Fixture",parts:[{type:"text",text:"Fixture"}]});
    const model={provider:provider.getModel().provider,modelId:provider.getModel().id};
    const childModel={provider:child.getModel().provider,modelId:child.getModel().id};
    const sourceModel={...provider.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">;
    const run=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:crypto.randomUUID(),parentId:parent.id,goalText:"Fixture",runtimeInput:{messages:[{role:"user",content:"Fixture"}],workspaceRoot:root}},(input,options)=>
      openPreparedDurableMain(input,{...options,skills:false},{models,model,sourceModel,childModel},async()=>({toolExposure:exposure(["read"],["read"])})));
    run.stream.resume();return {thread,run,scope:{userId:1,threadId:thread.id,runId:run.run.id},url:"/threads/"+thread.id+"/trajectory/runs/"+run.run.id};
  }
  const A=start(main),B=start(b);
  const signals:string[]=[];
  let listener:ReturnType<typeof observeTrajectory>|undefined,detached:ReturnType<typeof observeTrajectory>|undefined;
  const get=(url:string,h=headers)=>app.inject({url,headers:h});
  const pages=async(url:string,conversationId=1)=>{
    const rows:import("@ui-chat-mira/core/trajectory").TrajectoryRow[]=[];
    let after:number|undefined,source:string|undefined,bytes=0,steps=0;
    do {
      const res=await get(url+"?conversationId="+conversationId+"&limit=2"+(after===undefined?"":"&after="+after));
      expect(res.statusCode,res.body).toBe(200);
      const page=res.json().data as import("@ui-chat-mira/core/trajectory").TrajectoryPage;
      expect(page.rows.length).toBeLessThanOrEqual(2);
      expect(page.nextAfter===undefined||page.nextAfter>(after??0)).toBe(true);
      bytes+=Buffer.byteLength(res.body);rows.push(...page.rows);source=page.source;after=page.nextAfter;
      expect(++steps).toBeLessThan(80);
    }while(after!==undefined);
    expect(new Set(rows.map(x=>x.id)).size).toBe(rows.length);
    expect(rows.map(x=>x.order)).toEqual(rows.map(x=>x.order).sort((a,b)=>a-b));
    return {rows,source,bytes,steps};
  };
  try{
    await Promise.all([atEnd.promise,atB.promise]);
    for(let i=0;i<100&&(!activeTrajectorySource(A.run.run)||!activeTrajectorySource(B.run.run));i++)await new Promise(r=>setTimeout(r,10));
    expect(activeTrajectorySource(A.run.run)).toBeTruthy();expect(activeTrajectorySource(B.run.run)).toBeTruthy();
    const listing=await get("/threads/"+A.thread.id+"/trajectory/runs");
    expect(listing.statusCode,listing.body).toBe(200);
    expect(listing.json().data.runs).toEqual([expect.objectContaining({runId:A.run.run.id})]);
    const live=await pages(A.url);expect(live.source).toBe("live");
    const childRow=live.rows.find(r=>r.kind==="child")!;
    expect(childRow).toBeDefined();
    const childPage=await pages(A.url,childRow.conversationId);
    expect(childPage.rows.some(r=>r.kind==="tool"&&r.toolId==="read"&&r.parentTaskId===childRow.parentTaskId)).toBe(true);
    expect(JSON.stringify([live,childPage])).not.toMatch(/PRIVATE_REASONING|PRIVATE_CHILD_REPORT|ONLY_OTHER_THREAD/);
    const read=live.rows.find(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="completed")!;
    const failed=live.rows.find(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="failed")!;
    expect(read).toBeDefined();expect(failed).toBeDefined();
    const detailUrl=A.url+"/rows/"+read.id+"?conversationId=1";
    const detail=await get(detailUrl);expect(detail.statusCode,detail.body).toBe(200);
    expect(detail.json().data.arguments.preview).toContain("note.txt");
    expect(detail.json().data.result.preview).toContain(marker);
    expect(detail.json().data.result.preview).toContain("password: SYNTHETIC_TRAJECTORY_VALUE");
    expect(detail.json().data.result.state).toBe("available");
    expect((await get(detailUrl,foreign)).statusCode).toBe(404);
    expect((await get(A.url+"/rows/"+failed.id+"?conversationId=1")).json().data.row.status).toBe("failed");
    expect((await get(A.url,foreign)).statusCode).toBe(404);
    expect((await get(A.url.replace(A.thread.id,B.thread.id))).statusCode).toBe(404);
    expect((await get(A.url+"?conversationId=999999")).statusCode).toBe(404);
    expect((await get(A.url+"?limit=41")).statusCode).toBe(400);
    expect((await get(A.url+"/rows/"+read.id+"?conversationId="+childRow.conversationId)).statusCode).toBe(404);
    expect((await app.inject({url:A.url})).statusCode).toBe(401);
    for(const url of [A.url,A.url+"/events",detailUrl,"/threads/"+A.thread.id+"/trajectory/runs"]){
      expect(getRequiredRemoteScope("GET",url)).toBeNull();
      expect(cloudLocalRequestAuthority.issue({owner:admin,accountId:"a",hostId:"h",mobileDeviceId:"m",revision:1,scopes:["agent:read","threads:read"]},"GET",url)).toBeNull();
      expect((await app.inject({url,headers:{[CLOUD_INTERNAL_REQUEST_HEADER]:"invalid"}})).statusCode).toBe(403);
    }
    cloudRemoteAccessMode.applyNativeSessionState("signed_out");
    const deviceId="trace-"+crypto.randomUUID(),credential="mira_device_"+deviceId+".fixture";
    tailscaleRemoteAccessRepository.createDevice({id:deviceId,userId:1,name:"Fixture",platform:"android",permissions:["agent:read","threads:read"],tokenHash:createHash("sha256").update(credential).digest("hex"),createdAt:new Date().toISOString()});
    expect((await get(A.url,{authorization:"Bearer "+credential})).statusCode).toBe(403);
    // Real loopback HTTP transport: abort an SSE viewer after receiving the
    // ready signal while both native drivers remain active.
    const address=await app.listen({host:"127.0.0.1",port:0});
    const controller=new AbortController();
    try {
      const response=await fetch(address+A.url+"/events",{headers,signal:controller.signal});
      expect(response.status).toBe(200);
      const reader=response.body!.getReader();
      const first=await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain('"kind":"ready"');
      controller.abort();
      await reader.cancel().catch(()=>{});
    } finally {controller.abort();}
    expect(activeTrajectorySource(A.run.run)).toBeTruthy();
    expect(activeTrajectorySource(B.run.run)).toBeTruthy();
    detached=observeTrajectory(A.scope);detached.resume();detached.destroy();
    listener=observeTrajectory(A.scope);listener.on("data",b=>signals.push(String(b)));
    const end=new Promise<void>(resolve=>listener!.once("end",resolve));
    release.resolve();await A.run.settled;await end;
    expect(signals.join("")).toContain('"kind":"closed"');
    expect(signals.join("")).toMatch(/"kind":"changed"|"kind":"closed","seq":/);
    expect(signals.join("")).toContain(A.run.run.id);
    expect(signals.join("")).not.toContain(B.run.run.id);
    const history=await pages(A.url);expect(history.source).toBe("history");
    expect(history.rows.some(r=>r.textPreview==="A complete.")).toBe(true);
    expect(history.rows.find(r=>r.id===read.id)).toEqual(read);
    const historicalDetail=await get(detailUrl);expect(historicalDetail.json().data).toEqual(detail.json().data);
    expect((await get(A.url+"/events")).body).toContain('"kind":"closed"');
    expect((await pages(B.url)).source).toBe("live");
    expect(main.state.callCount).toBe(4);expect(child.state.callCount).toBe(2);expect(b.state.callCount).toBe(1);expect(spy).toHaveBeenCalledTimes(3);
    const file=path.join(root,"durable-chat-candidate",createHash("sha256").update(JSON.stringify([1,A.run.run.id])).digest("hex")+".sqlite");
    expect(fs.existsSync(file)).toBe(true);
    const hash=createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    threadService.deleteMessage(A.run.run.assistantMessageId!,1);
    expect((await get(A.url)).statusCode).toBe(404);
    expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(hash);
    console.log("DSK-042 trajectory evidence",{rootRows:history.rows.length,childRows:childPage.rows.length,pages:history.steps,payloadBytes:history.bytes,modelCalls:main.state.callCount+child.state.callCount+b.state.callCount,readCalls:spy.mock.calls.length});
  }finally{
    detached?.destroy();listener?.destroy();release.resolve();releaseB.resolve();
    await Promise.allSettled([A.run.settled,B.run.settled]);
    await app.close();title.mockRestore();spy.mockRestore();
    if(prev===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prev;
    if(prevRoot===undefined)delete process.env.UI_CHAT_DATABASE_DIR;else process.env.UI_CHAT_DATABASE_DIR=prevRoot;
  }
},30000);

// DSK-045: same deterministic native workload with and without a visible
// reader. Measure, do not impose an invented machine-specific latency SLA.
test("trajectory scale: paired native executions, bounded live/history pages and large results",async()=>{
  const {startDurableChat,activeTrajectorySource,cancelDurableChat}=await import("./chat-transport");
  const {default:Fastify}=await import("fastify");
  const {default:agentRoutes}=await import("../routes");
  const {sendRouteError}=await import("@/utils/route-errors");
  const {createAccessToken}=await import("@/db/auth.db");
  const {userRepository}=await import("@/db/repositories");
  type Page=import("@ui-chat-mira/core/trajectory").TrajectoryPage;
  type Row=import("@ui-chat-mira/core/trajectory").TrajectoryRow;
  type Detail=import("@ui-chat-mira/core/trajectory").TrajectoryDetail;
  const previous=process.env.MIRA_AGENT_RUNTIME,previousRoot=process.env.UI_CHAT_DATABASE_DIR;
  process.env.MIRA_AGENT_RUNTIME="durable";process.env.UI_CHAT_DATABASE_DIR=root;
  const app=Fastify();app.setErrorHandler(sendRouteError);await app.register(agentRoutes);
  const headers={authorization:"Bearer "+createAccessToken(userRepository.findById(1)!)};
  const address=await app.listen({host:"127.0.0.1",port:0});
  const title=vi.spyOn(providerProxyService,"generateTextForRole").mockResolvedValue("Scale fixture");
  const spy=vi.spyOn(readTool,"execute");
  const cycles=48;
  const contents=Array.from({length:128},(_,i)=>String(i).padStart(3,"0")+": "+"0123456789abcdef".repeat(8)).join("\n");
  fs.writeFileSync(path.join(root,"large.txt"),contents);
  const memory=()=>{const m=process.memoryUsage();return {rss:m.rss,heapUsed:m.heapUsed,external:m.external};};
  const measure=async<T>(url:string)=>{
    const start=performance.now();
    const response=await fetch(address+url,{headers,signal:AbortSignal.timeout(10000)});
    const raw=await response.text();
    expect(response.status,raw.slice(0,300)).toBe(200);
    return {data:JSON.parse(raw).data as T,bytes:Buffer.byteLength(raw),ms:performance.now()-start};
  };
  async function paired(observed:boolean){
    const main=fauxProvider({provider:"scale-main"});
    const models=createModels();models.setProvider(main.provider);
    const model={provider:main.getModel().provider,modelId:main.getModel().id};
    const sourceModel={...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">;
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    let base="",liveRequests=0,liveBytes=0,signalBytes=0,signals=0;
    const livePageMs:number[]=[],liveDetailMs:number[]=[];
    const initialMemory=memory(),samples=[initialMemory];
    main.setResponses(Array.from({length:cycles+1},(_,i)=>async()=>{
      if(i===0){entered.resolve();await release.promise;}
      if(observed&&i%6===0){
        const page=await measure<Page>(base+"?limit=40");
        expect(page.data.source).toBe("live");
        liveRequests++;liveBytes+=page.bytes;livePageMs.push(page.ms);
        const row=page.data.rows.find(r=>r.kind==="tool"&&r.status==="completed");
        if(row){
          const detail=await measure<Detail>(base+"/rows/"+row.id+"?conversationId=1");
          liveRequests++;liveBytes+=detail.bytes;liveDetailMs.push(detail.ms);
          expect(detail.data.result.preview).toHaveLength(4096);
          expect(detail.data.result.truncated).toBe(true);
        }
      }
      samples.push(memory());
      return i===cycles?fauxAssistantMessage("Scale complete."):turn(call("scale-"+i,"read",{path:"large.txt"}));
    }));
    const thread=threadService.createThread({userId:1,title:"Scale fixture"});
    const parent=threadService.createMessage(thread.id,1,{role:"user",content:"Read fixture repeatedly",parts:[{type:"text",text:"Read fixture repeatedly"}]});
    const beforeCalls=spy.mock.calls.length;
    const run=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:crypto.randomUUID(),parentId:parent.id,goalText:"Scale fixture",runtimeInput:{messages:[{role:"user",content:"Read fixture repeatedly"}],workspaceRoot:root}},(input,options)=>
      openPreparedDurableMain(input,{...options,child:false,skills:false},{models,model,sourceModel},async()=>({toolExposure:exposure(["read"],["read"])})));
    run.stream.resume();base="/threads/"+thread.id+"/trajectory/runs/"+run.run.id;
    const controller=new AbortController();
    let consume:Promise<void>|undefined;
    try{
      await entered.promise;
      for(let i=0;i<100&&!activeTrajectorySource(run.run);i++)await new Promise(r=>setTimeout(r,10));
      expect(activeTrajectorySource(run.run)).toBeTruthy();
      if(observed){
        const response=await fetch(address+base+"/events",{headers,signal:controller.signal});
        expect(response.status).toBe(200);
        const reader=response.body!.getReader(),decoder=new TextDecoder();
        const first=await reader.read();
        expect(decoder.decode(first.value)).toContain('"kind":"ready"');
        signalBytes+=first.value!.byteLength;signals++;
        consume=(async()=>{
          try{while(true){const result=await reader.read();if(result.done)break;signalBytes+=result.value.byteLength;signals+=(decoder.decode(result.value).match(/data: /g)??[]).length;}}
          finally{reader.releaseLock();}
        })();
      }
      const started=performance.now();
      release.resolve();await run.settled;await consume;
      const executionMs=performance.now()-started;
      expect(agentRunStore.get(run.run.id)?.status).toBe("completed");
      expect(main.state.callCount).toBe(cycles+1);
      expect(spy.mock.calls.length-beforeCalls).toBe(cycles);
      const rows:Row[]=[],pageMs:number[]=[],payloads:number[]=[];
      let after:number|undefined;
      do{
        const page=await measure<Page>(base+"?limit=40"+(after===undefined?"":"&after="+after));
        expect(page.data.source).toBe("history");expect(page.data.rows.length).toBeLessThanOrEqual(40);
        expect(page.data.nextAfter===undefined||page.data.nextAfter>(after??0)).toBe(true);
        rows.push(...page.data.rows);pageMs.push(page.ms);payloads.push(page.bytes);after=page.data.nextAfter;
        expect(pageMs.length).toBeLessThan(100);
      }while(after!==undefined);
      expect(new Set(rows.map(r=>r.id)).size).toBe(rows.length);
      expect(rows.map(r=>r.order)).toEqual(rows.map(r=>r.order).sort((a,b)=>a-b));
      const reads=rows.filter(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="completed");
      expect(reads).toHaveLength(cycles);
      expect(rows.some(r=>r.textPreview==="Scale complete.")).toBe(true);
      const msg=threadService.getMessageById(run.run.assistantMessageId!,1)!;
      const chatReads=msg.parts.filter(p=>p.type==="data"&&p.name==="durable-activity"&&(p.value as {kind?:string;toolId?:string}).kind==="tool"&&(p.value as {toolId?:string}).toolId==="read");
      expect(chatReads).toHaveLength(cycles);
      const file=path.join(root,"durable-chat-candidate",createHash("sha256").update(JSON.stringify([1,run.run.id])).digest("hex")+".sqlite");
      const originalHash=createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      const details=[];
      for(const row of [reads[0],reads[Math.floor(reads.length/2)],reads.at(-1)!]){
        const target=await measure<Page>(base+"?limit=40&after="+(row.order-1));
        expect(target.data.rows[0]).toEqual(row);
        const d=await measure<Detail>(base+"/rows/"+row.id+"?conversationId=1");
        expect(d.data.result.preview).toContain("0123456789abcdef");
        expect(d.data.result.preview).toHaveLength(4096);expect(d.data.result.truncated).toBe(true);
        details.push({position:row.order,seekMs:target.ms,seekBytes:target.bytes,ms:d.ms,bytes:d.bytes});
      }
      // Repeat independent history opens to probe retention/file release.
      for(let i=0;i<12;i++)await measure<Detail>(base+"/rows/"+reads.at(-1)!.id+"?conversationId=1");
      expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(originalHash);
      expect(main.state.callCount).toBe(cycles+1);
      expect(spy.mock.calls.length-beforeCalls).toBe(cycles);
      const missing=file+".isolated-missing";
      fs.renameSync(file,missing);
      try{
        const response=await fetch(address+base,{headers});
        expect(response.status).toBe(409);await response.text();
        expect(fs.existsSync(file)).toBe(false);
      }finally{fs.renameSync(missing,file);}
      const peak=Object.fromEntries(Object.keys(initialMemory).map(k=>[k,Math.max(...samples.map(m=>m[k as keyof typeof m]))]));
      return {observed,executionMs,modelCalls:main.state.callCount,readCalls:cycles,fixtureBytes:Buffer.byteLength(contents),
        nativeBytes:fs.statSync(file).size,rows:rows.length,pages:pageMs.length,pageMs,payloads,details,
        liveRequests,liveBytes,livePageMs,liveDetailMs,signalBytes,signals,initialMemory,peak,afterMemory:memory()};
    }finally{
      release.resolve();controller.abort();await consume?.catch(()=>{});
      if(agentRunStore.get(run.run.id)?.status==="running")await cancelDurableChat(run.run,1).catch(()=>{});
      await run.settled.catch(()=>{});
    }
  }
  try{
    const closed=await paired(false),opened=await paired(true);
    expect(opened.rows).toBe(closed.rows);expect(opened.modelCalls).toBe(closed.modelCalls);
    expect(opened.readCalls).toBe(closed.readCalls);expect(opened.liveRequests).toBeGreaterThan(0);
    console.log("DSK-045 paired scale "+JSON.stringify({closed,opened}));
  }finally{
    await app.close();title.mockRestore();spy.mockRestore();
    if(previous===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=previous;
    if(previousRoot===undefined)delete process.env.UI_CHAT_DATABASE_DIR;else process.env.UI_CHAT_DATABASE_DIR=previousRoot;
  }
},120000);
