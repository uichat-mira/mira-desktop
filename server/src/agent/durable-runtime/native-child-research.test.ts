import fs from "node:fs";
import path from "node:path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { createModels } from "pi-ai-durable";
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import { clearHarnessRegistry, registerTool, unregisterTool } from "@/harness/registry";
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
import { startAgentRunControlLease, finishAgentRunControl } from "../run-control";
import { createAgentGoal } from "../nodes/goal-plan";
import { createInitialAgentGraphState } from "../graph/state";
import { createDurableGovernance } from "./governance";
import { getEvidencePayload } from "../evidence";
import { openDurableCandidate } from "./session";
import { configure, defineExtension, defineTool, defineSignal, SubmissionSettled, ToolResultEntry } from "@earendil-works/pi-durable";
import { obj, str, arr } from "@earendil-works/pi-schema";
import { parseGenericTaskDelegationArgs } from "../delegation/contract";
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
// Research only: test native task ownership and the real existing Mira read
// governance. The production Child boundary remains to be designed.
test.each(["read", "cancel"] as const)("native Child %s uses isolated Conversation, result signal and ownership", async (mode) => {
  const main = fauxProvider({provider:"fixture-llm"});
  const child = fauxProvider({provider:"fixture-agentTask"});
  const models = createModels(); models.setProvider(main.provider); models.setProvider(child.provider);
  const mainModel = {provider:"fixture-llm",modelId:main.getModel().id};
  const childModel = {provider:"fixture-agentTask",modelId:child.getModel().id};
  const messages = [{role:"user" as const,content:"Delegate a bounded workspace read."}];
  const thread = threadService.createThread({userId:1,title:"Native child research"});
  const goal = createAgentGoal(messages[0].content);
  const owner = agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,workspaceRoot:root}});
  agentRunStore.update(owner.id,{status:"running"});
  const lease = startAgentRunControlLease(owner.id);
  const state = createInitialAgentGraphState({runId:owner.id,runControlLeaseId:lease.leaseId,userId:1,threadId:thread.id,goal,messages,workspaceRoot:root});
  state.toolExposure = exposure(["read"],["read"]);
  const governance = createDurableGovernance(state);
  const gate = defineSignal({name:"mira.research.child.wait",version:1,schema:obj({value:str()})});
  const waiting = defineExtension({name:"mira.research.wait",tools:[defineTool({
    name:"fixture_wait",description:"Wait for cancellation in a test fixture",parameters:obj({}),replay:"safe",
    async execute(){return {kind:"sleep",signals:[gate.key("never")]};}
  })]});
  governance.registry.install(waiting);
  const delegate = defineExtension({name:"mira.research.delegate",tools:[defineTool({
    name:"delegate_task",description:"Delegate a bounded task",parameters:obj({goal:str(),acceptanceCriteria:arr(str())}),replay:"safe",executionMode:"sequential",
    async execute(args,api,context){
      const parsed = parseGenericTaskDelegationArgs(args);
      if (!parsed.ok) return {isError:true,output:[{type:"text",text:parsed.error}]};
      const settled = await api.readSignal(SubmissionSettled,"answered",context);
      if (settled?.kind==="value"){
        if(settled.value.status!=="done"||settled.value.type==="write") return {isError:true,output:[{type:"text",text:"Child unanswered"}]};
        const answerId=settled.value.answer;
        const answer = await api.commit(tx=>tx.entry(answerId),context);
        const output = answer?.model?.flatMap(m=>m.role==="assistant"?m.content.filter(c=>c.type==="text"):[])??[];
        return {output,isError:output.length===0,details:{childAnswerEntry:settled.value.answer}};
      }
      const childId = await api.commit(async tx=>{
        const existing = (await tx.scanConversations({ownerTaskId:api.taskId},1)).items[0];
        if(existing) return existing.id;
        const created = await tx.createConversation({ownership:{kind:"task",taskId:api.taskId}});
        await configure(tx,created.id,{
          model:childModel,extensions:mode==="cancel"?[waiting]:[governance.extension],
          maxTurns:4,compaction:{enabled:false},
          instructions:"Perform the bounded task. Return only the result of the local task."
        });
        return created.id;
      },context);
      const handle = await api.conversation(childId,context);
      if(!handle) throw new Error("Missing owned child");
      await handle.submit({type:"input",content:JSON.stringify(parsed.task),requestId:"delegate:"+api.taskId,notify:{taskId:api.taskId,key:"answered"}},context);
      return {kind:"sleep",signals:[SubmissionSettled.key("answered")]};
    }
  })]});
  governance.registry.install(delegate);
  main.setResponses([
    turn(call("parent-call","delegate_task",{goal:"Read note.txt",acceptanceCriteria:["Return exact contents"]})),
    (ctx)=>{expect(JSON.stringify(ctx.messages)).toContain(marker);return fauxAssistantMessage("Parent: "+marker);}
  ]);
  child.setResponses(mode==="cancel"?[turn(call("wait","fixture_wait",{}))]:[
    (ctx)=>{expect(JSON.stringify(ctx.messages)).not.toContain("Delegate a bounded workspace read.");expect(ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name)).toEqual(["read"]);return turn(call("child-read","read",{path:"note.txt"}));},
    (ctx)=>{expect(JSON.stringify(ctx.messages)).toContain(marker);return fauxAssistantMessage(marker);}
  ]);
  const session = await openDurableCandidate({storageRoot:path.join(root,"durable"),owner:{userId:1,runId:owner.id},model:mainModel,models,registry:governance.registry});
  try{
    const {harness,conversation,context} = session;
    await conversation.configure({extensions:[delegate],maxTurns:8,compaction:{enabled:false}},context);
    const submission = await conversation.submit({type:"input",content:messages[0].content,requestId:owner.id},context);
    if(mode==="cancel"){
      let sleeping=false;
      for(let i=0;i<200;i++){
        const {tasks}=await harness.inspect(context);
        if(tasks.filter(t=>t.record.kind==="pi.tool"&&t.record.state.status==="sleeping").length===2){sleeping=true;break;}
        await new Promise(r=>setTimeout(r,10));
      }
      expect(sleeping).toBe(true);
      await conversation.abort(context);
    }
    const settled = await submission.wait(context);
    await conversation.waitForIdle(context);
    const children = await harness.commit(tx=>tx.scanConversations({},10),context);
    const childRecord=children.items.find(c=>c.owner?.conversationId===conversation.id);
    expect(childRecord).toBeDefined();
    expect(children.items).toHaveLength(2);
    const parentTask = await harness.commit(tx=>tx.task(childRecord!.owner!.taskId),context);
    expect(parentTask?.kind).toBe("pi.tool");
    const c=await harness.conversation(childRecord!.id,context);
    expect(c).toBeDefined();
    const childEntries=(await c!.entries({},50,undefined,context)).items;
    const parentEntries=(await conversation.entries({},50,undefined,context)).items;
    const childResults=childEntries.filter(ToolResultEntry.is);
    const parentResults=parentEntries.filter(ToolResultEntry.is);
    if(mode==="read"){
      if(settled.status!=="done") console.log("NATIVE RESEARCH FAILURE",JSON.stringify({settled,parent:parentEntries.map(e=>({kind:e.kind,model:e.model,data:e.data})),child:childEntries.map(e=>({kind:e.kind,model:e.model,data:e.data}))}));
      expect(settled.status).toBe("done");
      expect(childResults).toHaveLength(1);
      expect(parentResults).toHaveLength(1);
      expect(JSON.stringify(parentResults[0].model)).toContain(marker);
      expect(getEvidencePayload(state).toolExecutions.map(e=>e.toolId)).toEqual(["read"]);
      expect(childResults[0].model?.[0]).toMatchObject({role:"toolResult",toolCallId:"child-read",isError:false});
      expect(childEntries.flatMap(e=>e.model??[]).filter(m=>m.role==="assistant").every(m=>m.provider==="fixture-agentTask")).toBe(true);
      expect(parentEntries.flatMap(e=>e.model??[]).filter(m=>m.role==="assistant").every(m=>m.provider==="fixture-llm")).toBe(true);
    }else{
      expect(settled.status).not.toBe("done");
      expect(getEvidencePayload(state).toolExecutions).toHaveLength(0);
      expect((await harness.inspect(context)).tasks).toHaveLength(0);
    }
    console.log(JSON.stringify({mode,root:conversation.id,child:childRecord!.id,parentTask:childRecord!.owner!.taskId,settled:settled.status,childResults:childResults.length,parentResults:parentResults.length,evidence:getEvidencePayload(state).toolExecutions.length}));
  } finally {await session.close();finishAgentRunControl(owner.id,lease.leaseId);}
},20000);
