import { renderDirectory } from "./directory";
import { utilityModel } from "@/language-models/utility-model.js";
import { DEFAULT_NATIVE_EXECUTION } from "../execution-settings";
import sharp from "sharp";
import { initializeExternalMcpDatabase,createExternalMcpServer,connectExternalMcpServer,discoverExternalMcpServer,updateExternalMcpAccess,clearExternalMcpServers } from "@/mcp/external";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import { getToolImplementation } from "@/harness/registry";
import { createPublicMessageProjection, parseDurablePublicFrame, publicMessageParts, reducePublicFrame } from "@ui-chat-mira/core/durable-events";
import { assistantDurablePublicChunk } from "@/services/chat-stream-events";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test, expect, vi } from "vitest";
import { createModels } from "pi-ai-durable";
import { fauxProvider, fauxAssistantMessage, fauxText, fauxThinking } from "pi-ai-durable/providers/faux";
import { registerTool } from "@/harness/registry";
import { readTool } from "@/tools/native/read.tool";
import { editTool } from "@/tools/native/edit.tool";
import { resetDatabaseClients, getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { agentRunStore } from "../run-store";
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
import { registerToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { registerDurableFixture, exposure, call, turn, task, marker, type Responses } from "./durable-test-fixture";

let root: string;
const fixture = registerDurableFixture(value => { root = value; });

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
test("Main receives complete locations and a truncation notice for a long catalog", async () => {
  const category = path.dirname(path.dirname(skillFixture("user")));
  for (let i = 0; i < 16; i++) {
    const id = "item-" + i;
    const dir = path.join(category, id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "SKILL.md"), [
      "---", "name: " + id, "description: " + "预算".repeat(320), "---", "DO_NOT_LOAD",
    ].join("\n"));
  }
  const f = await fixture(exposure(["read"], ["read"]), [ctx => {
    const text = JSON.stringify(ctx.messages);
    expect(text).toContain("[Directory shortened]");
    expect(text).not.toContain("DO_NOT_LOAD");
    expect(text.match(/skill:\/\/item-\d+\/SKILL\.md/g)).toHaveLength(16);
    return fauxAssistantMessage("OK");
  }], [], undefined, "Inspect note.txt");
  try {
    expect((await f.handle.wait()).status).toBe("answered");
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
}, 20000);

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
test.each(["/skill:", "$"])("Main expands %s once without a read turn", async prefix => {
  skillFixture("user");
  const query = prefix + skillId + " 请检查 note.txt";
  const f = await fixture(exposure(["read"], ["read"]), [ctx => {
    const text = JSON.stringify(ctx.messages);
    expect(text.split(instructionMarker)).toHaveLength(2);
    expect(text).toContain("请检查 note.txt");
    expect(text).toContain("skill://" + skillId + "/");
    return fauxAssistantMessage("OK");
  }], [], undefined, query);
  try {
    const result = await f.handle.wait();
    expect(result.status).toBe("answered");
    expect(f.modelCalls()).toBe(1);
    expect(results(result.entries)).toEqual([]);
    expect(f.owner.runtimeInput?.messages?.at(-1)?.content).toBe(query);
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
});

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
  expect(renderDirectory([], new Set(["read"]), hidden)).not.toContain(skillId);
  const prefix="skill://"+skillId+"/";
  await expect(readScopedSkill(hidden.scope,prefix+"SKILL.md")).rejects.toThrow(/scope/);
  const explicit=await discoverNativeSkills("/skill:"+skillId+" inspect");
  expect(renderDirectory([], new Set(["read"]), explicit, true)).toContain(prefix+"SKILL.md");
  expect(renderDirectory([], new Set(["read"]), explicit, true)).not.toContain(instructionMarker);
  expect(explicit.instructions).toContain(instructionMarker);
  expect(hidden.instructions).toBe("");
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
  expect(explicit.instructions).toContain(instructionMarker);
  expect(explicit.instructions).not.toContain("USER COPY");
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
    if(f.kind==="commit"||f.kind==="live")for(const op of f.operations){if(op.op==="remove")items.delete(op.id);else items.set(op.item.id,op.item);}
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
    expect(rows.filter(x=>x.kind==="model_thinking")).toMatchObject([{text:"HIDDEN-REASONINGPRIVATE-THINK",committed:true}]);
    for(const secret of ["PRIVATE-CHILD-ANSWER","PRIVATE-PARENT-HISTORY","note.txt","acceptanceCriteria","arguments","rawHash"])expect(serialized).not.toContain(secret);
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
    v=>{frames.push(v);if(v.kind==="commit"||v.kind==="live")throw Error("presentation sink disconnected");});
  try{const r=await f.handle.wait();expect(r.status).toBe("answered");expect(r.answer).toBe("Finished.");expect(frames).toHaveLength(2);expect(publicItems(frames).filter(x=>x.kind==="text")).toEqual([]);}
  finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("native memory partials arrive before settlement and are replaced by final Entry without duplicated text",async()=>{
  const frames:DurablePublicFrame[]=[];
  const answer="This is an ordinary streamed response, with enough text to observe the actual native partial and then its final committed entry.";
  const f=await fixture(exposure([],[]),[fauxAssistantMessage(answer)],[],undefined,undefined,v=>frames.push(v),12);
  try{
    const r=await f.handle.wait();
    expect(r.status).toBe("answered");expect(r.answer).toBe(answer);
    const changes=frames.flatMap(x=>x.kind==="commit"||x.kind==="live"?x.operations:[]);
    const liveChanges=frames.flatMap(x=>x.kind==="live"?x.operations:[]);
    const interim=liveChanges.flatMap(o=>o.op==="upsert"&&o.item.kind==="text"&&!o.item.committed?[o.item]:[]);
    expect(interim.length).toBeGreaterThan(1);
    expect(frames.filter(x=>x.kind==="commit").flatMap(x=>x.operations).some(o=>o.op==="upsert"&&o.item.kind==="text"&&!o.item.committed)).toBe(false);
    expect(liveChanges.some(o=>o.op==="upsert"&&o.item.kind==="generation"&&o.item.status==="generating")).toBe(true);
    expect(publicItems(frames).some(x=>x.kind==="generation")).toBe(false);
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
    const native=await f.handle.trajectorySource.harness.commit(tx=>tx.scanTasks({conversationId:f.handle.conversationId,order:"ascending"},128),f.handle.trajectorySource.context);
    expect(native.next).toBeUndefined();
    const rootGenerations=native.items.filter(t=>t.kind==="pi.generation"&&!t.owner&&!t.background);
    expect(rootGenerations.length).toBeGreaterThan(0);
    expect(rootGenerations.every(t=>t.startedAt!==undefined&&t.endedAt!==undefined)).toBe(true);
    const exactElapsed=Math.max(...rootGenerations.map(t=>t.endedAt!))-Math.min(...rootGenerations.map(t=>t.startedAt!));
    expect(view.items.at(-1)).toMatchObject({kind:"run_outcome",elapsedMs:exactElapsed});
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
  const update=(text:string)=>({run:{taskId:7},generation:{attempt:1,message:fauxAssistantMessage(text)}}) as unknown as Parameters<typeof projector.advanceLive>[0];
  const first=projector.advanceLive(update("Checking pass"));
  expect(first).toContainEqual(expect.objectContaining({op:"upsert",item:expect.objectContaining({kind:"text",text:"Checking "})}));
  const second=projector.advanceLive(update("Checking password: example"));
  const third=projector.advanceLive(update("Checking password: example-value "));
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
  main.setResponses([()=>{calls++;return fauxAssistantMessage([fauxThinking("Local thought"),fauxText("Checking. "),call("parent","delegate_task",{goal:"Edit note",acceptanceCriteria:["Exact edit"]})],{stopReason:"toolUse"});},()=>{calls++;return fauxAssistantMessage("Finished.");}]);
  child.setResponses([()=>{calls++;return turn(call("edit-child","edit",editArgs));},()=>{calls++;return fauxAssistantMessage("Edited.");}]);
  const model={provider:"transport-main",modelId:main.getModel().id};
  const childModel={provider:"transport-child",modelId:child.getModel().id};
  const sourceModel={...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">;
  const thread=threadService.createThread({userId:1,title:"新对话"});
  const titleModel=vi.spyOn(utilityModel,"generateText").mockResolvedValue("编辑笔记");
  const auxiliaryModel=vi.spyOn(utilityModel,"streamText").mockImplementation(async function*(){throw Error("Unexpected auxiliary model");});
  const messages=[{role:"user" as const,content:"Edit the note."}];
  threadService.createMessage(thread.id,1,{id:"transport-user",role:"user",content:messages[0].content,parts:[{type:"text",text:messages[0].content}]});

  const started=startDurableChat({localReader:true,threadId:thread.id,userId:1,assistantMessageId:"transport-assistant",parentId:"transport-user",goalText:messages[0].content,runtimeInput:{messages,workspaceRoot:root}},
    (input,options)=>{
      expect(options.maxTurns).toBe(DEFAULT_NATIVE_EXECUTION.maxTurns);
      expect(options.autoCompaction).toBe(true);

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
    expect(titleModel).toHaveBeenCalledTimes(1);
    expect(threadService.getThreadSummaryById(thread.id,1)?.title).toBe("编辑笔记");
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
    expect(titleModel).toHaveBeenCalledWith(1,[{role:"user",content:expect.stringContaining("Edit the note.")}],{task:"title",signal:expect.any(AbortSignal),units:expect.any(Object)});
    expect(auxiliaryModel).not.toHaveBeenCalled();
    expect(calls).toBe(4);expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    const message=threadService.getMessageById("transport-assistant",1)!;
    expect(message.parts.filter(p=>p.type==="text").map(p=>p.text)).toEqual(["Checking. ","Finished."]);
    expect((message.metadata.agent as {status:string}).status).toBe("completed");
    expect(JSON.stringify(frames)).toContain("Local thought");
    expect(message.content).not.toContain("Local thought");
    let remote="";
    for await(const chunk of attachDurableChat(agentRunStore.get(started.run.id)!,1))remote+=String(chunk);
    expect(remote).not.toContain("Local thought");
    expect(remote).toContain("Finished.");
    const terminalFrames:DurablePublicFrame[]=[];
    for await(const chunk of attachDurableChat(agentRunStore.get(started.run.id)!,1,true)){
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
    messages:[{role:"user",content:"Inspect"}],workspaceRoot:root,durableCandidate:true,nativeExecution:DEFAULT_NATIVE_EXECUTION,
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
  await expect(recoverDurableChat(agentRunRepository.get(run.id)!,1)).rejects.toThrow(/no supported native execution policy/);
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
  const run=agentRunStore.create({threadId:thread.id,userId:1,goal:createAgentGoal(messages[0].content),assistantMessageId:"recover-assistant",assistantParentId:"recover-user",runtimeInput:{messages,workspaceRoot:root,durableCandidate:true,nativeExecution:DEFAULT_NATIVE_EXECUTION}});
  agentRunStore.update(run.id,{status:"running"});
  const lease=startAgentRunControlLease(run.id);
  const open=(input:Parameters<typeof openPreparedDurableMain>[0],options:Parameters<typeof openPreparedDurableMain>[1])=>openPreparedDurableMain(input,
    {...options,storageRoot:path.join(root,"recover-native"),skills:false},binding,async()=>({toolExposure:exposure(["edit"],["edit"])}));
  const frames:DurablePublicFrame[]=[];
  const handle=await open({...run.runtimeInput!,runId:run.id,goal:run.goal,userId:1,threadId:thread.id,runControlLeaseId:lease.leaseId},
    {storageRoot:path.join(root,"recover-native"),maxTurns:DEFAULT_NATIVE_EXECUTION.maxTurns,autoCompaction:DEFAULT_NATIVE_EXECUTION.autoCompaction,approval:"start",child:true,skills:false,onPublicEvent:f=>frames.push(f)});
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
    expect(persisted.runtimeInput?.nativeExecution).toEqual(DEFAULT_NATIVE_EXECUTION);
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
    expect(agentRunRepository.get(run.id)?.runtimeInput?.nativeExecution).toEqual(DEFAULT_NATIVE_EXECUTION);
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
    assistantMessageId:"unadmitted-assistant",assistantParentId:"unadmitted-user",runtimeInput:{messages,workspaceRoot:root,durableCandidate:true,nativeExecution:DEFAULT_NATIVE_EXECUTION}});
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

const tinyNativePolicy={version:1 as const,autoCompaction:true,maxTurns:3};
test("native Child reaches its own round limit, approved effects survive reopen, Main gets partial evidence and another Child finishes",async()=>{
  const f=await fixture(exposure(["read","edit"],["read","edit"]),[
    ctx=>{return turn(call("first-child","delegate_task",task));},
    ctx=>{

      const text=JSON.stringify(ctx.messages);
      expect(text).toContain("Child reached its native execution round limit");
      expect(text).toContain("partial finding");
      expect(text).toContain(marker);
      return turn(call("second-child","delegate_task",task));
    },
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain("Second child done");return fauxAssistantMessage("Main finished with partial findings.");},
  ],[
    ctx=>{return turn(call("read-first","read",{path:"note.txt"}));},
    ctx=>{return turn(call("edit-first","edit",editArgs));},
    ctx=>{

      return fauxAssistantMessage([fauxText("partial finding"),call("last-read","read",{path:"note.txt"})],{stopReason:"toolUse"});
    },
    ctx=>{return turn(call("read-second","read",{path:"note.txt"}));},
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain("APPROVED");return fauxAssistantMessage("Second child done");}
  ],"start",undefined,undefined,undefined,false,tinyNativePolicy);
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
    expect(childResults[0]).toMatchObject({isError:true,details:{status:"incomplete",reason:"turn_limit",evidence:expect.arrayContaining([expect.objectContaining({toolId:"read"}),expect.objectContaining({toolId:"edit"})])}});
    expect(childResults[1]).toMatchObject({isError:false,details:{status:"returned"}});
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    expect(await h.pending()).toEqual([]);
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
  const session=await openDurableCandidate({storageRoot:f.storageRoot,owner:{userId:1,runId:f.owner.id},models:f.models,model:f.model});
  try{
    const rows=(await session.harness.commit(tx=>tx.scanConversations({},20),session.context)).items;
    const counts=await Promise.all(rows.map(async c=>{
      const handle=(await session.harness.conversation(c.id,session.context))!;
      const entries=(await handle.entries({order:"ascending"},128,undefined,session.context)).items;
      return {main:!c.owner,used:entries.filter(e=>e.kind==="pi.assistant").length};
    }));
    expect(counts).toEqual(expect.arrayContaining([{main:true,used:3},{main:false,used:3},{main:false,used:2}]));
    expect((await session.harness.inspect(session.context)).tasks).toEqual([]);
  }finally{await session.close();}
},20000);

test("Main may finish naturally before the native round limit",async()=>{
  const f=await fixture(exposure(["read"],["read"]),[
    ctx=>{return turn(call("read-one","read",{path:"note.txt"}));},
    ctx=>{return turn(call("read-two","read",{path:"note.txt"}));},
    ctx=>{return fauxAssistantMessage("Final report.");}
  ],[],"start",undefined,undefined,undefined,false,tinyNativePolicy);
  try {
    const r=await f.handle.wait();
    expect(r.status).toBe("answered");expect(r.answer).toBe("Final report.");
    expect(r.accounting.committedResponses).toBe(3);
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},10000);

test("Main native limit preserves committed workspace links after approved last round; no further provider dispatch",async()=>{
  const {recoverDurableChat,attachDurableChat}=await import("./chat-transport");
  const {readWorkspaceFileView}=await import("@/services/workspace-files.service");
  const main=fauxProvider({provider:"g09c-file-main"}),child=fauxProvider({provider:"g09c-file-child"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  const model={provider:"g09c-file-main",modelId:main.getModel().id};
  const binding={models,model,childModel:{provider:"g09c-file-child",modelId:child.getModel().id},sourceModel:{...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">};
  const href="#mira-workspace/note.txt",delivered="[Note]("+href+")",prompt="Return note.";
  main.setResponses([
    fauxAssistantMessage([fauxText(delivered),call("first","read",{path:"note.txt"})],{stopReason:"toolUse"}),
    turn(call("edit-last-round","edit",editArgs)),
    ()=>{throw Error("Must not dispatch after native turn limit");},
    fauxAssistantMessage("Must never dispatch."),
  ]);
  const thread=threadService.createThread({userId:1,title:"G09-C file"});
  const messages=[{role:"user" as const,content:prompt}];
  const parentId="g09c-file-user",messageId="g09c-file-assistant";
  threadService.createMessage(thread.id,1,{id:parentId,role:"user",content:prompt,parts:[{type:"text",text:prompt}]});
  const owner=agentRunStore.create({threadId:thread.id,userId:1,goal:createAgentGoal(prompt),assistantMessageId:messageId,assistantParentId:parentId,runtimeInput:{messages,workspaceRoot:root,durableCandidate:true,nativeExecution:{...tinyNativePolicy,maxTurns:2}}});
  agentRunStore.update(owner.id,{status:"running"});
  const lease=startAgentRunControlLease(owner.id);
  const storageRoot=path.join(root,"g09c-file");
  const frames:DurablePublicFrame[]=[];
  const open=(input:Parameters<typeof openPreparedDurableMain>[0],options:Parameters<typeof openPreparedDurableMain>[1])=>openPreparedDurableMain(input,{...options,storageRoot,skills:false},binding,async()=>({toolExposure:exposure(["read","edit"],["read","edit"])}));
  const h=await open({...owner.runtimeInput!,runId:owner.id,goal:owner.goal,userId:1,threadId:thread.id,runControlLeaseId:lease.leaseId},{storageRoot,maxTurns:2,autoCompaction:true,child:true,approval:"start",onPublicEvent:f=>frames.push(f)});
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
    expect(main.state.callCount).toBe(2);
    expect(agentRunRepository.get(owner.id)?.status).toBe("failed");
    expect(agentRunRepository.get(owner.id)?.terminalReason).toBe("turn_limit");
    expect(replay.join("")).toContain("turn_limit");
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

test("elapsed duration uses only terminal root generations and omits missing or inconsistent timestamps",()=>{
  const projector=createPublicProjection(1 as ConversationId,"duration-run");
  const generation=(id:number,conversationId:number,startedAt?:number,endedAt?:number)=>({type:"task",value:{
    id,conversationId,kind:"pi.generation",background:false,state:{status:"terminal"},startedAt,endedAt
  }});
  projector.advance({seq:1,changes:[generation(1,1,1000,2000),generation(2,1,5000,39000),generation(3,2,0,90000)]} as unknown as CommitPublication);
  expect(projector.elapsedMs()).toBe(38000);
  projector.advance({seq:2,changes:[generation(4,1,40000)]} as unknown as CommitPublication);
  expect(projector.elapsedMs()).toBeUndefined();
  projector.advance({seq:3,changes:[generation(4,1,40000,39999)]} as unknown as CommitPublication);
  expect(projector.elapsedMs()).toBeUndefined();
});


test("compacted Main restores original scope and settled answer from raw native history",async()=>{
  skillFixture("user");
  const f=await fixture(exposure(["read"],["read"]),[
    ctx => {
      expect(JSON.stringify(ctx.messages).split("skill://"+skillId+"/SKILL.md")).toHaveLength(2);
      return turn(call("before-compact","read",{path:"note.txt"}));
    },
    fauxAssistantMessage("Original answer: "+marker),
    fauxAssistantMessage("Native compaction summary."),
  ],[],"start","Read note.txt");
  let h=f.handle;
  try {
    const original=await h.wait();
    expect(original.status).toBe("answered");
    const {harness,context}=h.trajectorySource;
    const conversation=(await harness.conversation(h.conversationId,context))!;
    await conversation.configure({compaction:{enabled:false,reserveTokens:512,keepRecentTokens:1,backgroundTokens:0}},context);
    const taskId=await conversation.compact("Preserve completed task facts",context);
    const completed=await harness.waitForTask(taskId,context);
    expect(completed.state.status).toBe("terminal");
    if(completed.state.status!=="terminal"||completed.state.outcome.status!=="completed")throw Error("Compaction did not complete");
    const result=completed.state.outcome.result as {submissionId?:number};
    expect(result.submissionId).toBeDefined();
    expect((await (await harness.submission(result.submissionId!,context))!.wait(context)).status).toBe("done");
    expect((await conversation.context(context)).entries.some(e=>e.kind==="pi.compaction")).toBe(true);
    expect((await conversation.context(context)).entries.some(e=>e.kind==="mira.main.approval-scope.v2")).toBe(false);
    expect((await conversation.entries({order:"ascending"},128,undefined,context)).items.some(e=>e.kind==="mira.main.approval-scope.v2")).toBe(true);
    expect(f.modelCalls()).toBe(3);
    await h.close();
    h=await f.open("resume");
    const resumed=await h.wait();
    expect(resumed.status).toBe("answered");
    expect(resumed.answer).toBe(original.answer);
    expect(results(resumed.entries).some(r=>r.toolCallId==="before-compact"&&!r.isError)).toBe(true);
    expect(f.modelCalls()).toBe(3);
    expect((await h.trajectorySource.harness.inspect(h.trajectorySource.context)).tasks).toEqual([]);
  }finally{await h.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},20000);

test("native Main and owned Child share the configured model and supported Effort on the actual OpenAI wire",async()=>{
  const {default:http}=await import("node:http");
  const {fixtureMainModel}=await import("@/test-support/language-model-fixture");
  const {resolveDurableMainModel,preflightConfiguredDurableChat}=await import("./configured-model");
  const {resolveModelEffort}=await import("@ui-chat-mira/core/agent-effort");
  const mainId="gpt-oss-120b";
  const received:Array<{model:string;reasoning_effort?:string;thinking?:unknown;messages:unknown[]}>=[];
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",chunk=>raw+=chunk);req.on("end",()=>{
      const body=JSON.parse(raw);
      received.push(body);
      const n=received.length;
      const base={id:"effort-fixture-"+received.length,object:"chat.completion.chunk",created:1,model:body.model};
      const delta=n<=2?{role:"assistant",tool_calls:[{index:0,id:n===1?"effort-delegate":"effort-read",type:"function",function:n===1?{name:"delegate_task",arguments:JSON.stringify(task)}:{name:"read",arguments:JSON.stringify({path:"note.txt"})}}]}:{role:"assistant",content:n===4?"Main verified":marker};
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const chunk=(delta:object,finish_reason:string|null)=>res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+"\n\n");
      chunk(delta,null);chunk({},n<=2?"tool_calls":"stop");
      res.write("data: "+JSON.stringify({...base,choices:[],usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r=>endpoint.listen(0,"127.0.0.1",r));
  const priorSecret=process.env.LANGUAGE_MODEL_SETTINGS_SECRET;
  process.env.LANGUAGE_MODEL_SETTINGS_SECRET="disposable-native-effort-fixture-secret";
  const endpointUrl="http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1";
  fixtureMainModel(1,endpointUrl,mainId);
  const policy={version:1 as const,autoCompaction:false,maxTurns:8};
  skillFixture("user");
  const originalText="请使用 $"+skillId+" Delegate a read.";
  const messages=[{role:"user" as const,content:originalText}];
  const thread=threadService.createThread({userId:1,title:"Effort fixture",agentExecutionStrength:"low"});
  const binding=resolveDurableMainModel(1,true);
  const preflight=await preflightConfiguredDurableChat({userId:1,messages});
  expect(binding.effort.levels).toEqual(["low","medium","high"]);
  expect(binding.childEffort).toEqual(binding.effort);
  expect(binding.childModel).toEqual(binding.model);
  expect(preflight.effortModels).toEqual({main:binding.effort,child:binding.childEffort});
  const nativeEffort={main:resolveModelEffort(binding.effort,"low","max"),child:resolveModelEffort(binding.childEffort!,"low","max")};
  expect(nativeEffort).toEqual({main:"low",child:"low"});
  const owner=agentRunStore.create({userId:1,threadId:thread.id,goal:createAgentGoal(messages[0].content),runtimeInput:{messages,workspaceRoot:root,nativeExecution:policy,nativeEffort}});
  agentRunStore.update(owner.id,{status:"running"});
  const lease=startAgentRunControlLease(owner.id);
  try{
    const handle=await openPreparedDurableMain({runId:owner.id,userId:1,threadId:thread.id,goal:owner.goal,messages,workspaceRoot:root,runControlLeaseId:lease.leaseId},{storageRoot:path.join(root,"effort-wire"),maxTurns:8,autoCompaction:false,child:true,skills:true,approval:"start"},binding,async()=>({toolExposure:exposure(["read"],["read"])}));
    try{
      const result=await handle.wait();
      expect(result.status).toBe("answered");
      expect(results(result.entries)[0]).toMatchObject({isError:false,details:{status:"returned"}});
      expect(received.map(r=>[r.model,r.reasoning_effort])).toEqual([[mainId,"low"],[mainId,"low"],[mainId,"low"],[mainId,"low"]]);
      expect(received.every(r=>r.thinking===undefined)).toBe(true);
      for (const i of [0,3]) {
        const user = received[i].messages.find(m => (m as {role:string}).role === "user");
        expect(JSON.stringify(user)).toContain(originalText);
        expect(JSON.stringify(user)).toContain("skill://"+skillId+"/");
        expect(JSON.stringify(user)).not.toContain("allowedTools:");
        expect(JSON.stringify(received[i].messages).split(instructionMarker)).toHaveLength(2);
      }
      for (const i of [1,2]) expect(JSON.stringify(received[i].messages)).not.toContain(instructionMarker);
      expect(agentRunStore.get(owner.id)?.runtimeInput?.messages).toEqual(messages);
      expect(messages[0].content).toBe(originalText);
      expect(result.accounting.committedResponses).toBe(4);
      expect((await handle.trajectorySource.harness.inspect(handle.trajectorySource.context)).tasks).toEqual([]);
    }finally{await handle.close();}
    fixtureMainModel(1,endpointUrl,"unknown-effort-fixture");
    const unknown=resolveDurableMainModel(1);
    expect(unknown.effort).toEqual({levels:[],defaultLevel:"off"});
    expect(resolveModelEffort(unknown.effort,"max","high")).toBe("off");
    // Native catalogue cannot authorize an unknown or unrelated model name.
    expect(unknown.sourceModel.reasoning).toBe(false);
    expect(unknown.sourceModel.samplingParams).not.toHaveProperty("reasoning_effort");
  }finally{if(priorSecret===undefined)delete process.env.LANGUAGE_MODEL_SETTINGS_SECRET;else process.env.LANGUAGE_MODEL_SETTINGS_SECRET=priorSecret;finishAgentRunControl(owner.id,lease.leaseId);endpoint.closeAllConnections();await new Promise<void>(r=>endpoint.close(()=>r()));}
},20000);

test("legacy effort columns upgrade atomically without changing messages, approval or execution settings",async()=>{
  const {agentExecutionSettingsRepository:repo}=await import("@/db/repositories/agent-execution-settings.repository");
  const {initializeThreadDatabase}=await import("@/db/thread.db");
  const db=getSqlite();
  const thread=threadService.createThread({userId:1,title:"Old preference",agentExecutionStrength:"high",toolApprovalThreshold:"medium"});
  const message=threadService.createMessage(thread.id,1,{role:"user",content:"Preserved",parts:[{type:"text",text:"Preserved"}]});
  // Recreate the exact pre-C constraints on disposable fixture data.
  db.exec("ALTER TABLE threads RENAME COLUMN agent_execution_strength TO temporary_strength");
  db.exec("ALTER TABLE threads ADD COLUMN agent_execution_strength TEXT CHECK (agent_execution_strength IN ('low','medium','high'))");
  db.exec("UPDATE threads SET agent_execution_strength=temporary_strength");
  db.exec("ALTER TABLE threads DROP COLUMN temporary_strength");
  db.exec("CREATE TABLE agent_execution_settings (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, strength TEXT NOT NULL CHECK(strength IN ('low','medium','high')), approval_threshold TEXT NOT NULL DEFAULT 'off', auto_compaction INTEGER NOT NULL DEFAULT 1,max_turns INTEGER NOT NULL DEFAULT 256)");
  db.exec("INSERT INTO agent_execution_settings VALUES(1,'low','high',0,43)");
  initializeThreadDatabase();
  expect(repo.getSettings(1)).toEqual({strength:"low",autoCompaction:false,maxTurns:43});
  expect(repo.getApproval(1)).toBe("high");
  expect(threadService.getThreadById(thread.id,1)).toMatchObject({agentExecutionStrength:"high",toolApprovalThreshold:"medium"});
  expect(threadService.getMessages(thread.id,1)).toEqual([message]);
  repo.setSettings(1,{strength:"max"});
  threadService.updateThread(thread.id,1,{agentExecutionStrength:"xhigh"});
  initializeThreadDatabase();
  expect(repo.getSettings(1)).toEqual({strength:"max",autoCompaction:false,maxTurns:43});
  expect(threadService.getThreadById(thread.id,1)?.agentExecutionStrength).toBe("xhigh");
  expect(repo.setSettings(1,{strength:null}).strength).toBeNull();
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA table_info(threads)").all().some((c:any)=>c.name==="retired_effort")).toBe(false);
  expect(db.prepare("PRAGMA table_info(agent_execution_settings)").all().some((c:any)=>c.name==="retired_strength")).toBe(false);
});


test.each([true,false])("joint native Main/Child compaction policy enabled=%s",async enabled=>{
  const rounds={main:0,child:0},summary={main:0,child:0},peak={main:0,child:0};
  const responses=(role:"main"|"child")=>Array.from({length:24},()=> (ctx:Parameters<Extract<Responses[number],Function>>[0])=>{
    const isSummary=ctx.messages.some(m=>m.role==="system"&&typeof m.content==="string"&&m.content.includes("context summarization assistant"));
    if(isSummary){summary[role]++;return fauxAssistantMessage("Preserve goal and completed reads: "+marker);}
    peak[role]=Math.max(peak[role],JSON.stringify(ctx.messages).length);
    const i=rounds[role]++;
    if(i<5)return fauxAssistantMessage([fauxText(("Synthetic workspace reasoning "+role+" "+i+" ").repeat(1450)),call(role+"-read-"+i,"read",{path:"note.txt"})],{stopReason:"toolUse"});
    if(role==="main"&&i===5)return turn(call("joint-delegate","delegate_task",task));
    return fauxAssistantMessage("Final "+role+": "+marker);
  }) as Responses;
  const f=await fixture(exposure(["read"],["read"]),responses("main"),responses("child"),"start",undefined,undefined,undefined,false,{version:1,autoCompaction:enabled,maxTurns:8},undefined,64000);
  try {
    const r=await f.handle.wait();
    const h=f.handle.trajectorySource.harness,ctx=f.handle.trajectorySource.context;
    const accounting=r.accounting;
    const children=accounting.perConversation.filter(c=>c.conversationId!==f.handle.conversationId);
    const main=accounting.perConversation.find(c=>c.conversationId===f.handle.conversationId)!;
    console.log("JOINT_COMPACTION",JSON.stringify({enabled,status:r.status,rounds,summary,peak,mainCompactions:main.compactionEntries,childCompactions:children.map(c=>c.compactionEntries),responses:accounting.committedResponses,usage:r.usage,active:(await h.inspect(ctx)).tasks.length}));
    expect(r.status).toBe("answered");
    expect(children).toHaveLength(1);
    expect(rounds).toEqual({main:7,child:6});
    expect(main.calls.filter(c=>c.toolId==="read"&&c.executed)).toHaveLength(5);
    expect(children[0].calls.filter(c=>c.toolId==="read"&&c.executed)).toHaveLength(5);
    if(enabled){
      expect(summary.main).toBeGreaterThan(0);expect(summary.child).toBeGreaterThan(0);
      expect(main.compactionEntries).toBeGreaterThan(0);expect(children[0].compactionEntries).toBeGreaterThan(0);
    }else{expect(summary).toEqual({main:0,child:0});expect(accounting.compactionEntries).toBe(0);}
    expect(accounting.committedResponses).toBe(13);
    expect((await h.inspect(ctx)).tasks).toEqual([]);
    const summed=accounting.perConversation.reduce((total,c)=>total+Object.values(c.usage.models).reduce((n,m)=>n+m.totalTokens,0),0);
    expect(Object.values(r.usage.models).reduce((n,m)=>n+m.totalTokens,0)).toBe(summed);
  }finally{await f.handle.close();finishAgentRunControl(f.owner.id,f.lease.leaseId);}
},30000);

test("resume checks admitted skill bytes even when browser tools are offline", async () => {
  process.env.MIRA_SKILLS_ROOT = path.resolve(import.meta.dirname, "../../skills");
  process.env.MIRA_USER_SKILLS_ROOT = path.join(root, "user-skills");
  const live = ["read", "edit"];
  const admitted = [...live, "chujie_look", "chujie_act"];
  const view = exposure(live, live, admitted);
  const query = "Edit note";
  expect((await discoverNativeSkills(query, admitted)).hash).not.toBe((await discoverNativeSkills(query, live)).hash);
  const f = await fixture(view, [turn(call("main-edit", "edit", editArgs)), fauxAssistantMessage("Edited.")], [], "start", query);
  let handle = f.handle;
  try {
    const pending = await pendingChild(handle);
    const submission = handle.submissionId;
    await handle.close();
    view.eligibleTools = live;
    handle = await f.open("resume");
    expect(handle.submissionId).toBe(submission);
    expect(await handle.pending()).toEqual([pending]);
    expect(f.modelCalls()).toBe(1);
    expect(await handle.decide(1, pending.identity, true)).toBe("delivered");
    expect((await handle.wait()).status).toBe("answered");
  } finally {
    await handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
}, 20000);
