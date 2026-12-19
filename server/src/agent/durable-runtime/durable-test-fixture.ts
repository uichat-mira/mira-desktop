import fs from "node:fs";
import path from "node:path";
import { beforeEach, afterEach } from "vitest";
import { createModels, type Model } from "pi-ai-durable";
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import { clearHarnessRegistry, registerTool } from "@/harness/registry";
import { clearHarnessInvocations } from "@/harness/invocations";
import { unregisterToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { grepTool } from "@/tools/native/grep.tool";
import { readTool } from "@/tools/native/read.tool";
import { listTool } from "@/tools/native/list.tool";
import { editTool } from "@/tools/native/edit.tool";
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
import { startAgentRunControlLease } from "../run-control";
import { createAgentGoal } from "../run-goal";
import type { AgentToolExposureState } from "../types";
import type { NativeExecutionPolicy } from "../execution-settings";
import type { DurablePublicSink } from "./public-events";
import { openPreparedDurableMain } from "./candidate";

const tools = [readTool, listTool, editTool, grepTool];
export const marker = "MIRA-078-FIXTURE";

export function exposure(visible: string[], ready: string[], eligible = visible): AgentToolExposureState {
  return {
    exposedTools: ready, eligibleTools: eligible,
    toolMeta: tools.filter(t => visible.includes(t.definition.id)).map(({ definition: d }) => ({
      toolId: d.id, title: d.title, description: d.description, domain: d.domain,
      source: d.source, capabilities: d.capabilities,
      ...(ready.includes(d.id) ? { inputSchema: d.inputSchema } : {}),
    })),
  };
}
export const call = (id: string, name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxToolCall(name, args, { id });
export const turn = (...calls: ReturnType<typeof call>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });

export const task = {goal:"Read note.txt",acceptanceCriteria:["Return exact contents"]};
export type Responses=Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0];

/** Register the same isolated native fixture lifecycle for each owning suite. */
export function registerDurableFixture(onRoot: (root: string) => void) {
  let root: string;
  const priorDb = process.env.DATABASE_URL;
  beforeEach(() => {
    root = createTimestampedTestArtifactPath("durable", "governance");
    onRoot(root);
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
  const defaultPolicy = (): NativeExecutionPolicy => ({ version: 1, autoCompaction: true, maxTurns: 8 });
  async function fixture(view:AgentToolExposureState, parentResponses:Responses, childResponses:Responses,approval?:"start"|"resume",skillQuery?:string,onPublicEvent?:DurablePublicSink, tokensPerSecond?:number,vision=false,nativeExecution:NativeExecutionPolicy=defaultPolicy(),approvalThreshold?:import("@ui-chat-mira/core/tool-risk").ToolApprovalThreshold, modelWindow?:number) {
    const main=fauxProvider({provider:"fixture-llm",tokensPerSecond,models:[{id:"faux-1",...(modelWindow?{contextWindow:modelWindow,maxTokens:16384}:{}),input:vision?["text","image"]:["text"]}]});
    const child=fauxProvider({provider:"fixture-agentTask",models:[{id:"faux-1",...(modelWindow?{contextWindow:modelWindow,maxTokens:16384}:{}),input:vision?["text","image"]:["text"]}]});
    const models=createModels();models.setProvider(main.provider);models.setProvider(child.provider);
    main.setResponses(parentResponses);child.setResponses(childResponses);
    const model={provider:"fixture-llm",modelId:main.getModel().id};
    const childModel={provider:"fixture-agentTask",modelId:child.getModel().id};
    const sourceModel={...main.getModel(),api:"openai-completions",input:vision?["text","image"]:["text"]} as Model<"openai-completions">;
    const messages=[{role:"user" as const,content:"PRIVATE-PARENT-HISTORY"},{role:"assistant" as const,content:"Understood."},{role:"user" as const,content:skillQuery??"Delegate a bounded workspace task."}];
    const thread=threadService.createThread({userId:1,title:"Native child fixture",toolApprovalThreshold:approvalThreshold});
    const goal=createAgentGoal(messages.at(-1)!.content);
    const owner=agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,workspaceRoot:root,nativeExecution}});
    agentRunStore.update(owner.id,{status:"running"});
    const lease=startAgentRunControlLease(owner.id);
    const storageRoot=path.join(root,"durable");
    let prepareCount=0;
    const open=(approval?:"start"|"resume")=>openPreparedDurableMain({runId:owner.id,runControlLeaseId:lease.leaseId,userId:1,threadId:thread.id,goal,messages,workspaceRoot:root},
      {storageRoot,maxTurns:nativeExecution.maxTurns,autoCompaction:nativeExecution.autoCompaction,child:true,approval,skills:skillQuery!==undefined,onPublicEvent},{models,model,sourceModel,childModel},async ()=>(prepareCount++,{toolExposure:view}));
    const handle=await open(approval);
    return {handle,open,owner,lease,models,model,storageRoot,prepareCount:()=>prepareCount,modelCalls:()=>main.state.callCount+child.state.callCount};
  }
  return fixture;
}
