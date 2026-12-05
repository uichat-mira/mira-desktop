import { Agent, type AgentOptions, type AgentTool } from "@earendil-works/pi-agent-core";
import { createProviderVisibleInputSchema } from "@/mcp/core/provider-visible-schema";
import { ThinkTagFilter } from "@/services/provider-proxy.service/stream-normalizer";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";
import { getAgentRunSignal } from "../run-control";
import { finalizeRun, baseGenerateNode } from "../nodes/index";
import { GENERIC_TASK_DELEGATE_TOOL_ID } from "../delegation/contract";
import { ACTIVATE_SKILL, dispatchNativeDelegation, isDelegationVisible, visibleSummarySkills } from "./delegation";
import { COMPLETE_TASK, REQUEST_INPUT, completionSchema, proposeCompletion } from "./completion";
import { executeGovernedNativeAction } from "./governed-action";
import { createNativeEventProjector, type NativeMainAgentEvent } from "./events";

type Connection = Pick<AgentOptions, "streamFn" | "getApiKey"> & { model: NonNullable<NonNullable<AgentOptions["initialState"]>["model"]> };
export interface NativeLoopResult {
  status: "completed" | "waiting_user" | "terminal_candidate" | "waiting_approval" | "blocked" | "failed" | "cancelled" | "budget_exhausted";
  text: string;
  requests: number;
}

/** Explicit candidate entry, not the default product runtime. Accepts the
 * canonical prepared state, and deliberately refuses checkpoint replay until
 * the native resume contract is implemented. Terminal text is not acceptance.
 */
export async function runNativeLoop(input: {
  state: AgentNodeState;
  connection: Connection;
  agentId: string;
  parentAgentId?: string;
  systemPrompt: string;
  prompt: string;
  maxRequests: number;
  completionBasis?: "evidence" | "conversation";
  onEvent: (event: NativeMainAgentEvent) => void | Promise<void>;
  onExecutionNode?: EmitAgentExecutionNode;
}): Promise<NativeLoopResult> {
  const { state, connection } = input;
  let requests = 0, terminalText = "", stop: NativeLoopResult["status"] | undefined;
  let budgetExceeded = false;
  const result = (status: NativeLoopResult["status"]): NativeLoopResult => ({ status, text: terminalText, requests });
  if (!Number.isSafeInteger(input.maxRequests) || input.maxRequests < 1) throw new Error("Invalid native request budget.");
  if (state.pendingToolCall || state.pendingApproval || state.approvedInvocations?.length || state.errorMessage || state.finalizationPacket || state.terminalReason || !state.toolExposure) return result("blocked");
  const signal = getAgentRunSignal(state.runId, state.runControlLeaseId);
  if (signal?.aborted) return result("cancelled");
  const projector=createNativeEventProjector({runId:state.runId,agentId:input.agentId,parentAgentId:input.parentAgentId,emit:input.onEvent});
  // Delegation is a separate runtime action, not a Harness invocation.
  const buildDirectTools = (): AgentTool<any>[] => (state.toolExposure?.toolMeta ?? [])
    .filter(meta => meta.toolId !== GENERIC_TASK_DELEGATE_TOOL_ID && (state.toolExposure!.exposedTools.includes(meta.toolId) || state.toolExposure!.eligibleTools?.includes(meta.toolId)))
    .map(meta => {
      const schemaReady = state.toolExposure!.exposedTools.includes(meta.toolId) && Boolean(meta.inputSchema);
      return {
        name: meta.toolId, label: meta.title, description: meta.description + (schemaReady ? "" : " Metadata only: call with {} to disclose the schema; it does not execute."),
        parameters: (schemaReady ? createProviderVisibleInputSchema(meta.inputSchema!) : {type:"object",properties:{},additionalProperties:false}) as AgentTool<any>["parameters"],
        executionMode: "sequential",
        execute: async (callId, args) => {
          if (stop || signal?.aborted) return {content:[{type:"text",text:"Run stopped."}],details:undefined,isError:true,terminate:true};
          const response = await executeGovernedNativeAction(state,{toolId:meta.toolId,args:args as Record<string,unknown>},input.onExecutionNode);
          if (response.stop) stop = response.status === "waiting_approval" ? "waiting_approval" : "blocked";
          await projector.onGovernedAction(callId,meta.toolId,response);
          return {content:[{type:"text",text:response.text}],details:undefined,isError:response.status !== "completed" && response.status !== "disclosed",terminate:response.stop};
        },
      };
    });
  const buildTools = (): AgentTool<any>[] => {
    if (state.finalizationPacket || stop) return [];
    const controls: AgentTool<any>[] = [{
      name: COMPLETE_TASK, label: "Complete task", description: "Propose task completion once all criteria have been satisfied. Use exact criterion strings and successful committed evidence references. Do not call until work is complete. This is a terminal decision, not a progress report.",
      parameters: completionSchema(state) as AgentTool<any>["parameters"], executionMode: "sequential",
      execute: async (callId, args) => {
        const proposal = proposeCompletion(state,args,input.completionBasis ?? "evidence");
        if (!proposal.ok) {
          await projector.onCompletion(callId,"rejected");
          return {content:[{type:"text",text:proposal.error}],details:undefined,isError:true};
        }
        state.nextAction=proposal.packet;state.finalizationPacket=proposal.packet;
        await projector.onCompletion(callId,"proof_frozen");
        return {content:[{type:"text",text:"Completion proof frozen. Deliver the user-facing answer in ordinary text using the referenced evidence. No more tools."}],details:undefined};
      },
    },{
      name: REQUEST_INPUT,label:"Request input",description:"Stop and ask the user for essential missing information. Not a progress report.",
      parameters:{type:"object",properties:{question:{type:"string",minLength:1},reason:{type:"string",minLength:1}},required:["question","reason"],additionalProperties:false} as AgentTool<any>["parameters"],executionMode:"sequential",
      execute:async (_id,inputArgs)=>{
        const args = inputArgs as Record<string,unknown>;
        if(!args || typeof args.question!=="string"||!args.question.trim()||typeof args.reason!=="string"||!args.reason.trim())return {content:[{type:"text",text:"A nonempty question and reason are required."}],details:undefined,isError:true};
        state.nextAction={type:"ask_user",question:args.question.trim(),reason:args.reason.trim()};
        Object.assign(state,await baseGenerateNode(state,input.onExecutionNode));
        Object.assign(state,await finalizeRun(state,input.onExecutionNode));
        terminalText=state.answer??"";stop=state.terminalReason==="waiting_user"?"waiting_user":"failed";
        return {content:[{type:"text",text:"User input requested."}],details:undefined,terminate:true};
      },
    }];
    const delegate = async (name:string,callId:string,args:unknown) => {
      if(stop || signal?.aborted || state.finalizationPacket) return {content:[{type:"text" as const,text:"Run stopped."}],details:undefined,isError:true,terminate:true};
      const outcome=await dispatchNativeDelegation(state,name,args,input.onExecutionNode);
      await projector.onDelegation(callId,name,outcome);
      if(outcome.status==="waiting_user") {
        Object.assign(state,await baseGenerateNode(state,input.onExecutionNode));
        Object.assign(state,await finalizeRun(state,input.onExecutionNode));
        terminalText=state.answer??"";stop=state.terminalReason==="waiting_user"?"waiting_user":"failed";
      } else if(outcome.status!=="completed" && outcome.status!=="incomplete") stop=outcome.status;
      return {content:[{type:"text" as const,text:outcome.text+(state.finalizationPacket?"\nSpecialist proof frozen. Deliver the final answer; no more tools.":"")}],details:undefined,isError:outcome.status==="failed"||outcome.status==="incomplete",terminate:Boolean(stop)};
    };
    if(isDelegationVisible(state)) {
      const meta=state.toolExposure!.toolMeta.find(t=>t.toolId===GENERIC_TASK_DELEGATE_TOOL_ID)!;
      controls.push({name:meta.toolId,label:meta.title,description:meta.description,parameters:createProviderVisibleInputSchema(meta.inputSchema!) as AgentTool<any>["parameters"],executionMode:"sequential",execute:(id,args)=>delegate(meta.toolId,id,args)});
    }
    const skills=visibleSummarySkills(state);
    if(skills.length) controls.push({name:ACTIVATE_SKILL,label:"Activate Skill",description:"Activate an in-scope specialist only when its guidance is materially needed. The existing Skill Child owns execution. Available summaries: "+JSON.stringify(skills.map(s=>({id:s.skillId,name:s.name,description:s.description}))),parameters:{type:"object",properties:{skillId:{type:"string",enum:skills.map(s=>s.skillId)}},required:["skillId"],additionalProperties:false} as AgentTool<any>["parameters"],executionMode:"sequential",execute:(id,args)=>delegate(ACTIVATE_SKILL,id,args)});
    const tools=buildDirectTools();
    if(tools.some(t=>controls.some(c=>c.name===t.name)))throw new Error("Native terminal action name collides with governed capability.");
    return [...tools,...controls];
  };
  const agent = new Agent({
    initialState:{model:connection.model,thinkingLevel:"off",systemPrompt:input.systemPrompt+"\nFor task completion use mira_complete_task once, with the exact supplied criteria and committed evidence. If proof is missing, continue work or ask for input; do not claim completion. A plain stop without proof remains unverified. After proof is frozen, provide ordinary final text without further actions."+(input.completionBasis==="conversation"?" The caller has explicitly selected conversation-only completion; if no execution evidence is involved, use empty evidenceRefs rather than inventing evidence.":""),tools:buildTools()},
    getApiKey:connection.getApiKey,toolExecution:"sequential",
    streamFn:(model,context,options) => {
      if (requests >= input.maxRequests) {budgetExceeded = true;throw new Error("Native request budget exhausted.");}
      requests++;return connection.streamFn(model,context,options);
    },
    beforeToolCall:async ctx => {
      // Reject the entire multi-call batch before any side effect; serial
      // execution alone cannot guarantee an approval barrier across a batch.
      if (ctx.assistantMessage.content.filter(block=>block.type==="toolCall").length !== 1) {
        stop="blocked";return {block:true,reason:"Only one native action is allowed per turn in this candidate.",terminate:true};
      }
      if(stop || state.finalizationPacket || signal?.aborted) return {block:true,reason:"Run stopped.",terminate:true};
    },
    prepareNextTurnWithContext: turn => ({ context: {...turn.context,tools:buildTools()} }),
    finishTurn: async turn => {
      if (stop || signal?.aborted) return {action:"end"};
      if (turn.message.stopReason === "stop" && !turn.message.content.some(c=>c.type==="toolCall")) {
        const filter = new ThinkTagFilter();
        terminalText=turn.message.content.filter(c=>c.type==="text").flatMap(c=>filter.push(c.text)).concat(filter.finish()).join("");
        if(state.finalizationPacket && terminalText.trim()) {
          state.answer=terminalText;
          Object.assign(state,await finalizeRun(state,input.onExecutionNode));
          stop=state.terminalReason==="completed"?"completed":"failed";
          await projector.onCompletion(undefined,stop==="completed"?"delivered":"rejected");
        }
        return {action:"end"};
      }
    },
  });
  const unsubscribe=agent.subscribe(projector.onAgentEvent);
  const abort=()=>agent.abort();signal?.addEventListener("abort",abort,{once:true});
  try {
    await agent.prompt(input.prompt);await agent.waitForIdle();
  } catch {
    return result(signal?.aborted?"cancelled":budgetExceeded?"budget_exhausted":stop??"failed");
  } finally {unsubscribe();signal?.removeEventListener("abort",abort);}
  if(signal?.aborted) return result("cancelled");
  if(budgetExceeded) return result("budget_exhausted");
  if(stop) return result(stop);
  if(agent.state.errorMessage || !terminalText.trim()) return result("failed");
  return result("terminal_candidate");
}
