import fs from "node:fs";
import path from "node:path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { createModels } from "pi-ai-durable";
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import { clearHarnessRegistry, registerTool } from "@/harness/registry";
import { clearHarnessInvocations } from "@/harness/invocations";
import { readTool } from "@/mcp/tools/read.tool";
import { listTool } from "@/mcp/tools/list.tool";
import { editTool } from "@/mcp/tools/edit.tool";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { agentRunStore, configureAgentRunPersistence } from "../run-store";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../run-control";
import { createAgentGoal } from "../nodes/goal-plan";
import { openPreparedDurableMain } from "./candidate";
import type { NativeLoopConnection } from "../native-loop/engine";
import { openDurableCandidate } from "./session";
import type { AgentToolExposureState } from "../types";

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
async function fixture(view:AgentToolExposureState, parentResponses:Responses, childResponses:Responses) {
  const main=fauxProvider({provider:"fixture-llm"});
  const child=fauxProvider({provider:"fixture-agentTask"});
  const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
  main.setResponses(parentResponses);child.setResponses(childResponses);
  const model={provider:"fixture-llm",modelId:main.getModel().id};
  const childModel={provider:"fixture-agentTask",modelId:child.getModel().id};
  const sourceModel={...main.getModel(),api:"openai-completions",input:["text"]} as NativeLoopConnection["model"];
  const messages=[{role:"user" as const,content:"PRIVATE-PARENT-HISTORY"},{role:"assistant" as const,content:"Understood."},{role:"user" as const,content:"Delegate a bounded workspace task."}];
  const thread=threadService.createThread({userId:1,title:"Native child fixture"});
  const goal=createAgentGoal(messages.at(-1)!.content);
  const owner=agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,workspaceRoot:root}});
  agentRunStore.update(owner.id,{status:"running"});
  const lease=startAgentRunControlLease(owner.id);
  const storageRoot=path.join(root,"durable");
  const handle=await openPreparedDurableMain({runId:owner.id,runControlLeaseId:lease.leaseId,userId:1,threadId:thread.id,goal,messages,workspaceRoot:root},
    {storageRoot,maxTurns:8,child:true},{models,model,sourceModel,childModel},async()=>({toolExposure:view}));
  return {handle,owner,lease,models,model,storageRoot};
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
  expect(r.result.evidence.toolExecutions).toHaveLength(0);
  expect(r.result.evidence.observations).toHaveLength(1);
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
