import { Agent, type AgentOptions, type AgentTool } from "@earendil-works/pi-agent-core";
import { createProviderVisibleInputSchema } from "@/mcp/core/provider-visible-schema";
import { ThinkTagFilter } from "@/services/provider-proxy.service/stream-normalizer";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";
import { getAgentRunSignal } from "../run-control";
import { executeGovernedNativeAction } from "./governed-action";
import { createNativeEventProjector, type NativeMainAgentEvent } from "./events";

type Connection = Pick<AgentOptions, "streamFn" | "getApiKey"> & { model: NonNullable<NonNullable<AgentOptions["initialState"]>["model"]> };
export interface NativeLoopResult {
  status: "terminal_candidate" | "waiting_approval" | "blocked" | "failed" | "cancelled" | "budget_exhausted";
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
  onEvent: (event: NativeMainAgentEvent) => void | Promise<void>;
  onExecutionNode?: EmitAgentExecutionNode;
}): Promise<NativeLoopResult> {
  const { state, connection } = input;
  let requests = 0, terminalText = "", stop: NativeLoopResult["status"] | undefined;
  let budgetExceeded = false;
  const result = (status: NativeLoopResult["status"]): NativeLoopResult => ({ status, text: terminalText, requests });
  if (!Number.isSafeInteger(input.maxRequests) || input.maxRequests < 1) throw new Error("Invalid native request budget.");
  if (state.pendingToolCall || state.pendingApproval || state.approvedInvocations?.length || state.errorMessage || !state.toolExposure) return result("blocked");
  const signal = getAgentRunSignal(state.runId, state.runControlLeaseId);
  if (signal?.aborted) return result("cancelled");
  const projector=createNativeEventProjector({runId:state.runId,agentId:input.agentId,parentAgentId:input.parentAgentId,emit:input.onEvent});
  // Direct governed Tool actions only in this first integration slice. Parent
  // delegation and Skill activation have separate owners, not direct MCP calls.
  const buildTools = (): AgentTool<any>[] => (state.toolExposure?.toolMeta ?? [])
    .filter(meta => meta.toolId !== "delegate_task" && (state.toolExposure!.exposedTools.includes(meta.toolId) || state.toolExposure!.eligibleTools?.includes(meta.toolId)))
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
  const agent = new Agent({
    initialState:{model:connection.model,thinkingLevel:"off",systemPrompt:input.systemPrompt,tools:buildTools()},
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
      if(stop || signal?.aborted) return {block:true,reason:"Run stopped.",terminate:true};
    },
    prepareNextTurnWithContext: turn => ({ context: {...turn.context,tools:buildTools()} }),
    finishTurn: turn => {
      if (stop || signal?.aborted) return {action:"end"};
      if (turn.message.stopReason === "stop" && !turn.message.content.some(c=>c.type==="toolCall")) {
        const filter = new ThinkTagFilter();
        terminalText=turn.message.content.filter(c=>c.type==="text").flatMap(c=>filter.push(c.text)).concat(filter.finish()).join("");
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
