import { wenshuConnector } from "@/wenshu/builtin";
import { projectDurableExposure } from "./capability-projection";
import { discoverNativeSkills, verifySkillReads } from "./skill";
import { writeTool } from "@/tools/native/write.tool";
import { terminalTool } from "@/tools/native/terminal-session.tool";
import { EventEmitter } from "node:events";
import { createLocalLoginAccessToken, verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { userRepository } from "@/db/repositories/user.repository";
import { browserSettingsRepository } from "@/db/repositories/browser-settings.repository";
import { withLocalChujieAuthority, resolveChujieReadiness } from "@/services/chujie-observation.service";
import { chujieActTool } from "@/tools/native/chujie-act.tool";
import { chujieLookTool } from "@/tools/native/chujie-look.tool";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { createModels } from "pi-ai-durable";
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import { clearHarnessRegistry, registerTool, unregisterTool } from "@/harness/registry";
import { clearHarnessInvocations } from "@/harness/invocations";
import { readTool } from "@/tools/native/read.tool";
import { listTool } from "@/tools/native/list.tool";
import { editTool } from "@/tools/native/edit.tool";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { assertModelSend } from "@/language-models/request-guard";
import { getBoundRole, readRoleGrant, setRoleEnabled } from "@/db/role-lifecycle";
import { roleService } from "@/services/role.service";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients, getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { agentRunStore, configureAgentRunPersistence } from "../run-store";
import { startAgentRunControlLease, finishAgentRunControl } from "../run-control";
import { createAgentGoal } from "../run-goal";
import { openPreparedDurableMain } from "./candidate";
import { openDurableCandidate } from "./session";
import { ToolResultEntry, type HookApi, type ToolExecutionApi, type ToolHookCall } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createInvocationInputHash } from "../approval-fingerprint";
import { gateBeforeTool, executeGatedTool } from "./approval-gate";
import { createDurableHostContext } from "./host-context";
import { registerToolRuntimeReadiness, unregisterToolRuntimeReadiness } from "@/harness/runtime-readiness";
import type { AgentToolExposureState } from "../types";
import type { Model } from "pi-ai-durable";

let root: string;
const priorDb = process.env.DATABASE_URL;
const tools = [readTool, listTool, editTool];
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
const toolResults = (result: Awaited<ReturnType<Awaited<ReturnType<typeof openPreparedDurableMain>>["wait"]>>) =>
  result.entries.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");


const args = {path:"note.txt", edits:[{oldText:marker,newText:"APPROVED"}]};
async function fixture(responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],deferEdit=false,overrideView?:AgentToolExposureState, skills=false, roleId?: string) {
  const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses);
  const binding = {models, model:{provider:"faux",modelId:"faux-1"},
    sourceModel:{...faux.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">};
  const messages=[{role:"user" as const,content:"Edit note.txt."}];
  const thread=threadService.createThread({userId:1,title:"Approval fixture",roleId});
  const role = roleId && getBoundRole(1, thread.id, roleId);
  const roleBinding = role && roleId ? {
    roleId, grant: readRoleGrant(1, roleId)!, revisionId: role.revisionId, name: role.name, avatarId: role.avatarId,
  } : undefined;
  const goal=createAgentGoal(messages[0].content);
  const owner=agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,workspaceRoot:root,...(roleBinding && {roleBinding})}});
  agentRunStore.update(owner.id,{status:"running"});
  const lease=startAgentRunControlLease(owner.id);
  const input={runId:owner.id,runControlLeaseId:lease.leaseId,userId:1,threadId:thread.id,goal,messages,workspaceRoot:root};
  const prepare=async()=>({toolExposure:overrideView??exposure(["edit","read"],deferEdit?["read"]:["edit","read"])});
  const open=(approval:"start"|"resume")=>openPreparedDurableMain(input,{storageRoot:path.join(root,"durable"),maxTurns:8,approval,skills},binding,prepare);
  return {open, owner, faux, finish:()=>finishAgentRunControl(owner.id,lease.leaseId)};
}
type Opened=Awaited<ReturnType<typeof openPreparedDurableMain>>;
async function pending(h:Opened, other?:number) {
  for (let i=0;i<200;i++) {
    const p=(await h.pending()).find(x=>x.identity.taskId!==other);
    if(p)return p;
    await new Promise(r=>setTimeout(r,10));
  }
  throw new Error("Approval wait not observed");
}
test("a persona revoked at provider dispatch blocks the send and its retries", async () => {
  const role = roleService.createRole({ userId: 1, status: "active", name: "Original" });
  let sends = 0;
  const f = await fixture([
    (_context, options) => {
      setRoleEnabled(1, role.id, role.generation, false);
      assertModelSend(options);
      sends++;
      return fauxAssistantMessage("Unexpected provider response");
    },
  ], false, undefined, false, role.id);
  const handle = await f.open("start");
  try {
    expect(await handle.wait()).toMatchObject({ status: "blocked", blockedReason: expect.stringContaining("人格") });
    expect(f.faux.state.callCount).toBe(1);
    expect(sends).toBe(0);
  } finally {
    await handle.close();
    f.finish();
  }
}, 15000);

test("a disabled and re-enabled persona cannot execute the pending edit after SQLite reopen", async () => {
  const role = roleService.createRole({ userId: 1, status: "active", name: "Original" });
  const fixtureRun = await fixture([
    turn(call("edit", "edit", args)), fauxAssistantMessage("Must not send"),
  ], false, undefined, false, role.id);
  let handle = await fixtureRun.open("start");
  try {
    const first = await pending(handle);
    const submission = handle.submissionId;
    await handle.close();
    agentRunStore.evictCachedRun(fixtureRun.owner.id);
    resetDatabaseClients();
    expect(setRoleEnabled(1, role.id, role.generation, false)).toBe(true);
    expect(setRoleEnabled(1, role.id, role.generation + 1, true)).toBe(true);
    handle = await fixtureRun.open("resume");
    expect(handle.submissionId).toBe(submission);
    expect(await handle.decide(1, first.identity, true)).not.toBe("delivered");
    expect(await handle.wait()).toMatchObject({ status: "blocked", blockedReason: expect.stringContaining("人格") });
    expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe(marker);
    await handle.close();
    handle = await fixtureRun.open("resume");
    expect(await handle.wait()).toMatchObject({ status: "blocked", blockedReason: expect.stringContaining("人格") });
    expect(fixtureRun.faux.state.callCount).toBe(1);
  } finally {
    await handle.close();
    fixtureRun.finish();
  }
}, 15000);

test("native approvals follow the tool definition, not a domain or network side effect",async()=>{
  let calls=0;
  const definition={...readTool.definition,id:"network_contract_probe",domain:"github",title:"Network contract probe",description:"Fixture for tool-owned approval",inputSchema:{type:"object",properties:{},additionalProperties:false},outputSchema:undefined,capabilities:{sideEffect:"network" as const,requiresApproval:false}};
  registerTool({definition,execute:context=>{calls++;expect(context.approval?.granted).toBe(false);return {structuredContent:{observed:true}};}});
  const defs=[definition,editTool.definition];
  const view:AgentToolExposureState={eligibleTools:defs.map(d=>d.id),exposedTools:defs.map(d=>d.id),toolMeta:defs.map(d=>({toolId:d.id,title:d.title,description:d.description,domain:d.domain,source:d.source,capabilities:d.capabilities,inputSchema:d.inputSchema}))};
  const f=await fixture([turn(call("network","network_contract_probe",{})),turn(call("edit","edit",args)),fauxAssistantMessage("Done.")],false,view);
  const h=await f.open("start");
  try {
    const p=await pending(h);
    expect(p.identity.toolId).toBe("edit");
    expect(calls).toBe(1);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    expect(await h.decide(1,p.identity,true)).toBe("delivered");
    const r=await h.wait();
    expect(r.status).toBe("answered");
    expect(toolResults(r).map(m=>[m.toolName,m.isError])).toEqual([["network_contract_probe",false],["edit",false]]);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
  }finally{await h.close();f.finish();}
},20000);

test("effect gates use native entry ranges; local read needs no history gate",async()=>{
  const definition={...readTool.definition,id:"network_range_probe",domain:"network_fixture",title:"Network range probe",description:"Fixture",inputSchema:{type:"object",properties:{},additionalProperties:false},outputSchema:undefined,capabilities:{sideEffect:"network" as const,requiresApproval:false}};
  let effects=0;registerTool({definition,execute:()=>{effects++;return {structuredContent:{observed:true}};}});
  const defs=[definition,readTool.definition];
  const view:AgentToolExposureState={eligibleTools:defs.map(d=>d.id),exposedTools:defs.map(d=>d.id),toolMeta:defs.map(d=>({toolId:d.id,title:d.title,description:d.description,domain:d.domain,source:d.source,capabilities:d.capabilities,inputSchema:d.inputSchema}))};
  const scan=vi.spyOn(SqliteStorage.prototype,"scanEntries");
  // Match the actual native range query used by the effect gate, rather than
  // mocking storage or the approval Hook. Other runtime readers still run.
  const gateQueries=()=>scan.mock.calls.filter(([q,limit])=>limit===128&&q.order==="ascending").map(([q])=>q);
  let first=0;
  try {
    const f=await fixture([
      turn(call("first","network_range_probe",{})),
      ()=>{first=gateQueries().length;expect(first).toBeGreaterThan(0);return turn(call("local","read",{path:"note.txt"}));},
      ()=>{expect(gateQueries().length).toBe(first);return turn(call("second","network_range_probe",{}));},
      ()=>{const next=gateQueries().slice(first);expect(next.length).toBeGreaterThan(0);expect(next.every(q=>q.minEntryId!==undefined&&q.minEntryId>0)).toBe(true);return fauxAssistantMessage("Done.");},
    ],false,view);
    const h=await f.open("start");
    try{const r=await h.wait();expect(r.status).toBe("answered");expect(effects).toBe(2);expect(toolResults(r).map(m=>m.isError)).toEqual([false,false,false]);}
    finally{await h.close();f.finish();}
  }finally{scan.mockRestore();}
},20000);

test("same native task reopens; exact approve executes once and duplicate cannot repeat",async()=>{
  const f=await fixture([turn(call("native-1","edit",args)),fauxAssistantMessage("Edited.")]);
  let h=await f.open("start");
  try{
    const p=await pending(h);const submission=h.submissionId;
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    expect(p.approval.input).toEqual(args);
    await h.close(); h=await f.open("resume");
    expect(h.submissionId).toBe(submission);
    expect(await h.pending()).toEqual([p]);
    await expect(h.decide(2,p.identity,true)).rejects.toThrow("identity");
    for(const field of ["runId","threadId","nativeCallId","approvalId","frozenCallId","inputHash","toolId"] as const) {
      const bad={...p.identity,[field]:"wrong"};
      if(field==="runId"||field==="threadId") await expect(h.decide(1,bad,true)).rejects.toThrow("owner");
      else await expect(h.decide(1,bad,true)).resolves.toBe("not_pending");
    }
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    expect(await h.decide(1,p.identity,true)).toBe("delivered");
    expect(await h.decide(1,p.identity,true)).not.toBe("delivered");
    const r=await h.wait();
    expect(r.status).toBe("answered");expect(r.answer).toBe("Edited.");
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
    expect(toolResults(r)[0].details).toMatchObject({nativeTaskId:p.identity.taskId,frozenCallId:p.identity.frozenCallId,inputHash:p.identity.inputHash,status:"completed"});
    expect(await h.decide(1,p.identity,true)).toBe("not_pending");
  }finally{await h.close();f.finish();}
},20000);
test("MPC-11 revocation during admission rolls back the signal and leaves the original request pending", async () => {
  const f = await fixture([turn(call("remote","edit",args)),fauxAssistantMessage("Denied.")]);
  const h = await f.open("start");
  try {
    const p = await pending(h);
    let checks = 0;
    await expect(h.decide(1,p.identity,true,request => request.id === p.approval.id && ++checks === 1))
      .rejects.toThrow("Remote approval authority changed");
    expect(checks).toBe(2);
    expect(await h.pending()).toEqual([p]);
    expect(await h.decide(1,p.identity,false)).toBe("delivered");
    await h.wait();
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  } finally {
    await h.close();
    f.finish();
  }
},20000);

test("same-batch identical input is independently gated; denial cannot inherit approval",async()=>{
  const f=await fixture([turn(call("a","edit",args),call("b","edit",args)),fauxAssistantMessage("One approved.")]);
  const h=await f.open("start");
  try{
    const a=await pending(h);expect(await h.decide(1,a.identity,true)).toBe("delivered");
    const b=await pending(h,a.identity.taskId);
    expect(b.identity.inputHash).toBe(a.identity.inputHash);
    expect(b.identity.frozenCallId).not.toBe(a.identity.frozenCallId);
    expect(b.identity.approvalId).not.toBe(a.identity.approvalId);
    expect(await h.decide(1,a.identity,true)).not.toBe("delivered");
    expect(await h.decide(1,b.identity,false)).toBe("delivered");
    const r=await h.wait();expect(toolResults(r).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed")).toHaveLength(1);
    expect(toolResults(r).map(x=>x.isError)).toEqual([false,true]);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
  }finally{await h.close();f.finish();}
},20000);
test.each(["deny","cancel","revoke"] as const)("%s does not execute protected file edit",async decision=>{
  const f=await fixture([turn(call("a","edit",args)),fauxAssistantMessage("Not executed.")]);
  const h=await f.open("start");
  try {
    const a=await pending(h);
    if(decision==="cancel")await h.cancel();
    else {
      if(decision==="revoke")registerToolRuntimeReadiness("edit",()=>({state:"unavailable",reason:"Revoked"}));
      expect(await h.decide(1,a.identity,decision==="revoke")).toBe("delivered");
    }
    const r=await h.wait();
    expect(toolResults(r).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed")).toHaveLength(0);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    expect(await h.decide(1,a.identity,true)).not.toBe("delivered");
  }finally{await h.close();f.finish();}
},20000);

test("native denial is local: authorized read and model answer continue",async()=>{
  const f=await fixture([turn(call("denied","edit",args),call("read-after","read",{path:"note.txt"})),ctx=>{
    const results=ctx.messages.filter(m=>m.role==="toolResult");
    expect(results.map(m=>[m.toolCallId,m.isError])).toEqual([["denied",true],["read-after",false]]);
    return fauxAssistantMessage("Edit denied; file is unchanged: "+marker);
  }]);
  const h=await f.open("start");
  try{
    const p=await pending(h);expect(await h.decide(1,p.identity,false)).toBe("delivered");
    const r=await h.wait();expect(r.status).toBe("answered");expect(r.answer).toContain(marker);
    expect(toolResults(r).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed").map(m=>m.toolName)).toEqual(["read"]);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  }finally{await h.close();f.finish();}
},20000);

// Reproduce the persisted result shape produced when native restart-limit
// handling skips afterTool. The real Session and governed tool are used;
// repeated host kills are not required to exercise this recovery boundary.
test("native restart-limit on reopen blocks effects but permits independent authorized read", async () => {
  const f = await fixture([turn(call("next", "edit", args),call("inspect-file","read",{path:"note.txt"})), fauxAssistantMessage("The edit did not execute; earlier effects remain uncertain.")]);
  let h = await f.open("start");
  try {
    const p = await pending(h);
    await h.close();
    const faux = fauxProvider();
    const models = createModels(); models.setProvider(faux.provider);
    const native = await openDurableCandidate({
      storageRoot: path.join(root, "durable"), owner: {userId: 1, runId: f.owner.id},
      model: {provider: "faux", modelId: "faux-1"}, models,
    });
    try {
      await native.conversation.commit(async tx => {
        await tx.appendEntry(ToolResultEntry, native.conversation.id, {
          data: {diagnostics: [{severity: "error", code: "restart_limit", message: "Native tool interrupted too often"}]},
        });
        // More than one native page: an old unresolved effect must not vanish.
        for(let i=0;i<140;i++)await tx.appendEntry(native.conversation.id,{kind:"mira.test.history",data:{index:i}});
      }, native.context);
    } finally { await native.close(); }
    h = await f.open("resume");
    expect(await h.decide(1, p.identity, true)).toBe("delivered");
    const r = await h.wait();
    expect(r.status).toBe("blocked");
    expect(r.answer).toBe("The edit did not execute; earlier effects remain uncertain.");
    expect(r.effectsUncertain).toBe(true);
    expect(toolResults(r).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed").map(m=>m.toolName)).toEqual(["read"]);
    expect(toolResults(r).find(m=>m.toolCallId==="inspect-file")).toMatchObject({isError:false});
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  } finally { await h.close(); f.finish(); }
}, 20000);


test("native search disclosure survives actual approval reopen without another search",async()=>{
  const f=await fixture([
    turn(call("search","tool_search",{query:"edit file replace text"})),
    turn(call("edit","edit",args)),
    fauxAssistantMessage("Edited.")
  ],true);
  let h=await f.open("start");
  try{
    const p=await pending(h);expect(p.identity.toolId).toBe("edit");
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
    await h.close();h=await f.open("resume");
    expect(await h.pending()).toEqual([p]);
    expect(await h.decide(1,p.identity,true)).toBe("delivered");
    const r=await h.wait();
    expect(r.status).toBe("answered");
    expect(toolResults(r).map(m=>m.toolName)).toEqual(["tool_search","edit"]);
    expect(toolResults(r).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed")).toHaveLength(1);
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe("APPROVED");
  }finally{await h.close();f.finish();}
},20000);


test.each(["same-profile","no-authority","rotated-profile"] as const)("native browser approval reopens under %s",async(mode)=>{
  const user=userRepository.findById(1);
  assertUser(user);
  const login=()=>createLocalLoginAccessToken({id:user.id,username:user.username,role:user.role as "admin"|"user"});
  const token=login(),profile=verifyLocalBrowserProfileToken(token)!;
  browserSettingsRepository.updateApprovalMode(profile,"confirm");
  registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
  registerTool(chujieLookTool,{resolveReadiness:resolveChujieReadiness});
  const defs=[chujieLookTool.definition,chujieActTool.definition];
  const view:AgentToolExposureState={eligibleTools:defs.map(d=>d.id),exposedTools:[],toolMeta:defs.map(d=>({
    toolId:d.id,title:d.title,description:d.description,domain:d.domain,source:d.source,capabilities:d.capabilities
  }))};
  const args={tabId:"target",action:{kind:"navigate",url:"https://example.com/"}};
  const f=await fixture([
    turn(call("search","tool_search",{query:"chujie browser navigate action"})),
    turn(call("act","chujie_act",args)),
    fauxAssistantMessage("Finished.")
  ],false,view);
  let actions=0;
  const channel=Object.assign(new EventEmitter(),{connected:true,send(m:any,cb:(e:null)=>void){
    cb?.(null);
    if(m.type==="request"){
      if(m.mode==="act")actions++;
      queueMicrotask(()=>this.emit("message",{channel:m.channel,type:"result",requestId:m.requestId,ok:true,
        result:m.mode==="tabs"?{tabs:[{id:"target",status:"live"}]}:{tabId:"target",outcome:"dispatched"}}));
    }
    return true;
  }});
  const grant={token,userId:1,threadId:f.owner.threadId};
  let identity:Awaited<ReturnType<typeof pending>>["identity"];
  try{
    await withLocalChujieAuthority(grant,async()=>{
      const h=await f.open("start");
      try{
        identity=(await pending(h)).identity;
        expect(identity.toolId).toBe("chujie_act");expect(actions).toBe(0);
      }finally{await h.close();}
    },channel);
    let fresh:string|undefined=token;
    if(mode==="no-authority")fresh=undefined;
    if(mode==="rotated-profile"){
      getSqlite().prepare("DELETE FROM browser_profile_identities WHERE user_id=?").run(1);
      fresh=login();
      browserSettingsRepository.updateApprovalMode(verifyLocalBrowserProfileToken(fresh)!,"confirm");
    }
    await withLocalChujieAuthority({...grant,token:fresh},async()=>{
      const h=await f.open("resume");
      try{
        if(mode==="same-profile")expect(await h.decide(1,identity!,true)).toBe("delivered");
        else await h.decide(1,identity!,true).catch(()=>undefined);
        const r=await h.wait();
        expect(actions).toBe(mode==="same-profile"?1:0);
        const action=toolResults(r).find(x=>x.toolName==="chujie_act");
        expect(action?.isError).toBe(mode!=="same-profile");
        expect(JSON.stringify(r.entries)).not.toContain(token);
      }finally{await h.close();}
    },channel);
  }finally{f.finish();}
},20000);

function assertUser(user:ReturnType<typeof userRepository.findById>):asserts user{
  if(!user)throw Error("Fixture user is unavailable");
}


test.each(["known", "deferred", "unknown", "revoked"] as const)("uncertain browser action permits owned reconciliation and independent local reads (%s)",async(mode)=>{
  const user=userRepository.findById(1);assertUser(user);
  const token=createLocalLoginAccessToken({id:user.id,username:user.username,role:user.role as "admin"|"user"});
  browserSettingsRepository.updateApprovalMode(verifyLocalBrowserProfileToken(token)!,"auto");
  registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
  registerTool(chujieLookTool,{resolveReadiness:resolveChujieReadiness});
  const defs=[chujieActTool.definition,chujieLookTool.definition,editTool.definition,readTool.definition,listTool.definition];
  const offered=defs.filter(d=>d.id!=="list"&&(mode!=="deferred"||d.id!=="chujie_look"));
  const view:AgentToolExposureState={eligibleTools:defs.map(d=>d.id),exposedTools:offered.map(d=>d.id),toolMeta:defs.map(d=>({toolId:d.id,title:d.title,description:d.description,domain:d.domain,source:d.source,capabilities:d.capabilities,...(offered.includes(d)?{inputSchema:d.inputSchema}:{})}))};
  const action={tabId:"new",action:{kind:"navigate",url:"https://example.com/"}};
  const f=await fixture([
    turn(call("navigate","chujie_act",action)),
    ctx=>{expect(JSON.stringify(ctx.messages)).toContain(mode==="unknown"?"Target cannot be safely confirmed":"created-target");if(mode==="deferred")expect(ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name)).toContain("chujie_look");if(mode==="revoked")registerToolRuntimeReadiness("chujie_look",()=>({state:"unavailable",reason:"revoked"}));return turn(call("wrong-tab","chujie_look",{mode:"page",tabId:"foreign"}),call("replay","chujie_act",action),call("write","edit",args),call("inspect-file","read",{path:"note.txt"}),call("observe","chujie_look",{mode:"page",tabId:"created-target"}),call("discover-list","tool_search",{query:"list directory",limit:1}));},
    ctx=>{expect(ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name)).toContain("list");return turn(call("list-after","list",{path:".",includeIgnored:true}));},
    fauxAssistantMessage("Observed result; original effect is uncertain.")
  ],false,view);
  let actions=0;const reads:string[]=[];
  const channel=Object.assign(new EventEmitter(),{connected:true,send(m:any,cb:(e:null)=>void){
    cb?.(null);if(m.type==="request"){
      if(m.mode==="open")actions++;
      if(m.mode==="page")reads.push(m.tabId);
      queueMicrotask(()=>this.emit("message",{channel:m.channel,type:"result",requestId:m.requestId,ok:true,
        result:m.mode==="tabs"?{tabs:[{id:"created-target",status:"live"}],openable:true}:m.mode==="open"?{outcome:"uncertain",reason:"action_may_have_taken_effect_observe_before_retry",...(mode==="unknown"?{}:{tabId:"created-target"})}:{tabId:m.tabId,url:"https://example.com/",title:"Observed fixture"}}));
    }return true;
  }});
  try {await withLocalChujieAuthority({token,userId:1,threadId:f.owner.threadId},async()=>{
    const h=await f.open("start");try{
      const r=await h.wait();expect(r.status).toBe("blocked");expect(r.effectsUncertain).toBe(true);expect(actions).toBe(1);
      expect(reads).toEqual(mode==="known"||mode==="deferred"?["created-target"]:[]);
      expect(toolResults(r).find(m=>m.toolCallId==="inspect-file")).toMatchObject({isError:false});
      expect(toolResults(r).find(m=>m.toolCallId==="discover-list")).toMatchObject({isError:false});
      expect(toolResults(r).find(m=>m.toolCallId==="list-after")).toMatchObject({isError:false});
      expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
      if(mode==="known"||mode==="deferred"){
        expect(toolResults(r).find(m=>m.toolName==="chujie_look"&&m.toolCallId==="observe")).toMatchObject({isError:false});
        expect(r.answer).toContain("Observed result");
      }
    }finally{await h.close();}
  },channel);}finally{f.finish();}
},20000);

test("retired planner-encoded approval memos cannot authorize a native effect", async () => {
  const f = await fixture([]);
  const state = createDurableHostContext({
    runId: f.owner.id, userId: f.owner.userId, threadId: f.owner.threadId,
    goal: f.owner.goal, messages: f.owner.runtimeInput!.messages, workspaceRoot: root,
  });
  const d = editTool.definition;
  const frozen = {
    id: "old-frozen", toolId: d.id, args, source: "planner",
    inputHash: createInvocationInputHash({toolId:d.id,args,source:"planner"}),
    createdAt: new Date().toISOString(),
  };
  const taskId = 101, conversationId = 102, nativeCallId = "old-call";
  const old = {
    userId:state.userId, threadId:state.threadId, runId:state.runId, taskId, conversationId,
    nativeCallId, rawHash:createInvocationInputHash(args),
    definitionHash:createInvocationInputHash({id:d.id,source:d.source,domain:d.domain,capabilities:d.capabilities,inputSchema:d.inputSchema}),
    workspaceRoot:root, frozen,
    approval:{id:"old-approval",runId:state.runId,stepId:"approval",toolId:d.id,toolCallId:frozen.id,input:args,inputHash:frozen.inputHash,reason:"old",createdAt:frozen.createdAt},
  };
  const readSignal=vi.fn(async()=>({kind:"value",value:{allow:true}}));
  const api={taskId,conversationId,callId:nativeCallId,memo:async()=>old,readSignal};
  try {
    expect(await gateBeforeTool(state,{name:d.id,id:nativeCallId,arguments:args} as ToolHookCall,api as unknown as HookApi,BACKGROUND_CONTEXT)).toEqual({block:"Frozen approval boundary changed."});
    expect(await executeGatedTool(state,d.id,args,api as unknown as ToolExecutionApi,BACKGROUND_CONTEXT)).toMatchObject({status:"blocked",text:"Exact frozen invocation is unavailable."});
    expect(readSignal).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  } finally { f.finish(); }
});

test.runIf(process.env.WENSHU_PYTHON)("connector catalog follows the deferred scope across a parked request", async () => {
  const service = wenshuConnector(process.env.WENSHU_PYTHON!, () => ({
    threadId: "scope-fixture", userId: 1, profileId: "fixture",
  }));
  const guide = "mcp:builtin~wenshu:tool:wenshu_guide";
  const uri = "skill://wenshu-xlsx/SKILL.md";
  try {
    await service.setOwner("fixture");
    expect(service.status).toBe("ready");
    const view = projectDurableExposure(["read", "edit", guide], ["read", "edit"]);
    const f = await fixture([
      ctx => {
        expect(JSON.stringify(ctx.messages)).toContain(uri);
        return turn(call("park", "edit", args));
      },
      ctx => {
        const prompt = JSON.stringify(ctx.messages);
        expect(prompt.split(uri)).toHaveLength(2);
        expect(prompt).not.toContain("Independently reconcile one period");
        return turn(call("load", "read", {path:uri}));
      },
      fauxAssistantMessage("Done."),
    ], false, view, true);
    let h = await f.open("start");
    try {
      const request = await pending(h);
      await h.close();
      h = await f.open("resume");
      await h.decide(1, request.identity, false);
      const records = toolResults(await h.wait());
      expect(records.at(-1)).toMatchObject({toolName:"read", isError:false});
      expect(JSON.stringify(records.at(-1))).toContain("Independently reconcile one period");
    } finally { await h.close(); f.finish(); }
  } finally { await service.stop(); }
}, 20000);

function skillExposure() {
  const defs = [readTool, writeTool, terminalTool];
  registerTool(writeTool);
  registerTool(terminalTool);
  const names = defs.map(t => t.definition.id);
  return {eligibleTools:names, exposedTools:names, toolMeta:defs.map(({definition:d}) => ({
    toolId:d.id, title:d.title, description:d.description, domain:d.domain, source:d.source,
    capabilities:d.capabilities, inputSchema:d.inputSchema,
  }))};
}

const generatorUri = "skill://wechat-article-layout/scripts/build_wechat_html.py";
const generator = {path:"generator.py", skillUri:generatorUri};
const python = process.platform === "win32" ? "py -3" : "python3";
const generate = {command:python + " generator.py --input article.md --output article-wechat.html --style minimal-light"};

test("copying a Skill script never grants permission to execute it", async () => {
  const f = await fixture([
    turn(call("copy","write",generator)),
    turn(call("run","terminal",generate)),
    fauxAssistantMessage("Stopped."),
  ], false, skillExposure(), true);
  fs.writeFileSync(path.join(root,"article.md"),"This article must never be generated.");
  const h = await f.open("start");
  try {
    const copy = await pending(h);
    expect(copy.approval.input).toEqual(generator);
    expect(fs.existsSync(path.join(root, generator.path))).toBe(false);
    await h.decide(1,copy.identity,true);
    const run = await pending(h,copy.identity.taskId);
    expect(run.identity.toolId).toBe("terminal");
    expect(fs.readFileSync(path.join(root,generator.path))).toEqual(fs.readFileSync(
      path.resolve(import.meta.dirname, "../../skills/content/wechat-article-layout/scripts/build_wechat_html.py")));
    await h.decide(1,run.identity,false);
    const results = toolResults(await h.wait());
    expect(results[0].details).toMatchObject({skillRead:{uri:generatorUri}});
    expect(JSON.stringify(results[0])).not.toContain("import argparse");
    expect(results[1].isError).toBe(true);
    expect(fs.existsSync(path.join(root,"article-wechat.html"))).toBe(false);
  } finally { await h.close(); f.finish(); }
},20000);

test.each(["traversal", "no read"])("Skill copy blocks %s before write approval", async mode => {
  const view = skillExposure();
  if (mode === "no read") view.eligibleTools = ["write","terminal"];
  const f = await fixture([
    turn(call("bad","write",mode === "no read" ? generator : {...generator,skillUri:"skill://wechat-article-layout/../other.py"})),
    fauxAssistantMessage("Blocked."),
  ],false,view,true);
  const h = await f.open("start");
  try {
    const results = toolResults(await h.wait());
    expect(JSON.stringify(results)).toContain("Skill resource is unavailable");
    expect(fs.existsSync(path.join(root,generator.path))).toBe(false);
  } finally { await h.close(); f.finish(); }
},20000);

test("approved Skill template copy preserves opaque bytes without exposing them in the result", async () => {
  const user = path.join(root,"skills");
  const dir = path.join(user,"examples","report-demo");
  fs.mkdirSync(path.join(dir,"assets"),{recursive:true});
  fs.writeFileSync(path.join(dir,"SKILL.md"),"---\nname: report-demo\ndescription: Copy a report\n---\nUse the template.");
  const template = Buffer.from([0,255,128,10,13,0]);
  fs.writeFileSync(path.join(dir,"assets","report.bin"),template);
  vi.stubEnv("MIRA_USER_SKILLS_ROOT",user);
  const input = {skillUri:"skill://report-demo/assets/report.bin",path:"template.bin"};
  const f = await fixture([turn(call("template","write",input)),fauxAssistantMessage("Copied.")], false, skillExposure(), true);
  const h = await f.open("start");
  try {
    const copy = await pending(h);
    await h.decide(1,copy.identity,true);
    const completed = await h.wait();
    const results = toolResults(completed);
    expect(results[0].isError).toBe(false);
    expect(fs.readFileSync(path.join(root,input.path))).toEqual(template);
    const catalog = await discoverNativeSkills("");
    await verifySkillReads(catalog,completed.entries);
    fs.writeFileSync(path.join(dir,"assets","report.bin"),"changed");
    await expect(verifySkillReads(catalog,completed.entries)).rejects.toThrow("binding changed");
  } finally { vi.unstubAllEnvs(); await h.close(); f.finish(); }
},20000);

test.runIf(process.env.MIRA_SKILL_PYTHON_SMOKE === "1")("approved terminal renders a WeChat article and surfaces missing Python dependencies", async () => {
  fs.writeFileSync(path.join(root,"article.md"),"# 给未来的信\n\n十二月的广州，木棉树下还有人读书。\n\n## 写在重逢之间\n\n> 慢一点，再慢一点。\n\n- 翻开书页\n- 写下今天\n");
  const f = await fixture([
    turn(call("copy","write",generator)),
    turn(call("generate","terminal",generate)),
    turn(call("missing","terminal",{command:python+' -c "import mira_missing_skill_fixture"'})),
    fauxAssistantMessage("Checked."),
  ], false, skillExposure(), true);
  const h = await f.open("start");
  try {
    let last: number | undefined;
    for (const id of ["write","terminal","terminal"]) {
      const item = await pending(h,last);
      expect(item.identity.toolId).toBe(id);
      await h.decide(1,item.identity,true);
      last = item.identity.taskId;
    }
    const results = toolResults(await h.wait());
    expect(JSON.stringify(results[2].content)).toContain("ModuleNotFoundError");
    expect(JSON.stringify(results[2].content)).toContain("mira_missing_skill_fixture");
    const html = fs.readFileSync(path.join(root,"article-wechat.html"),"utf8");
    for (const part of ["<section>", "十二月的广州", "写在重逢之间", "慢一点", "翻开书页", "写下今天"]) expect(html).toContain(part);
    expect(html).not.toMatch(/<script/i);
  } finally { await h.close(); f.finish(); }
},30000);
