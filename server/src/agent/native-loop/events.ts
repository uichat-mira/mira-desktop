import type { NativeDelegationOutcome } from "./delegation";
import type { GovernedNativeActionResult } from "./governed-action";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { ThinkTagFilter } from "@/services/provider-proxy.service/stream-normalizer";

export interface NativeEventCursor {sequence:number;turn:number;message:number}
interface Identity { runId: string; agentId: string; parentAgentId?: string; sequence: number; turn: number }
export type NativeMainAgentEvent = Identity & (
  | { type: "turn_start" | "turn_end" | "agent_start" | "agent_end" }
  | { type: "text_delta"; blockId: string; delta: string }
  | { type: "tool_start" | "tool_end"; callId: string; toolName: string; isError?: boolean }
  | { type: "governed_action"; callId: string; toolName: string; status: GovernedNativeActionResult["status"]; frozenCallId?: string }
  | { type: "delegation_result"; callId:string; action:string; childRunId?:string; evidenceRef?:string; status:NativeDelegationOutcome["status"] }
  | { type: "completion"; callId?: string; status: "proof_frozen" | "rejected" | "delivered" }
  | { type: "message_end"; messageId: string; disposition: "activity" | "terminal_candidate"; inputTokens: number; outputTokens: number; totalTokens: number }
);
type Payload = NativeMainAgentEvent extends infer E ? E extends Identity ? Omit<E, keyof Identity> : never : never;

/** Only project ordinary text and safe lifecycle identity. Never forward Pi's
 * mutable partial object, reasoning content, tool arguments, results or errors.
 * A terminal candidate is not a completion verdict; governance owns that edge.
 */
export const createNativeEventProjector = (input: {runId: string; agentId: string; parentAgentId?: string; cursor?:NativeEventCursor; emit: (event: NativeMainAgentEvent) => void | Promise<void>}) => {
  let {sequence=0,turn=0,message=0}=input.cursor??{};
  const filters = new Map<number, ThinkTagFilter>();
  const emit = async (payload: Payload) => input.emit({runId: input.runId, agentId: input.agentId, parentAgentId: input.parentAgentId, sequence: ++sequence, turn, ...payload} as NativeMainAgentEvent);
  const blockId = (index: number) => `${input.agentId}:${turn}:${message}:${index}`;
  const onAgentEvent = async (event: AgentEvent) => {
    switch(event.type) {
      case "agent_start": case "agent_end": case "turn_end": await emit({type:event.type}); break;
      case "turn_start": turn++; await emit({type:event.type}); break;
      case "message_start": if(event.message.role === "assistant") {message++; filters.clear();} break;
      case "message_update": {
        const value = event.assistantMessageEvent;
        if(value.type === "text_start") filters.set(value.contentIndex, new ThinkTagFilter());
        if(value.type === "text_delta") {
          let filter = filters.get(value.contentIndex);
          if(!filter) {filter = new ThinkTagFilter(); filters.set(value.contentIndex, filter);}
          for(const delta of filter.push(value.delta)) await emit({type:"text_delta",blockId:blockId(value.contentIndex),delta});
        }
        if(value.type === "text_end") {
          const filter = filters.get(value.contentIndex);
          if(filter) for(const delta of filter.finish()) await emit({type:"text_delta",blockId:blockId(value.contentIndex),delta});
          filters.delete(value.contentIndex);
        }
        break;
      }
      case "message_end": if(event.message.role === "assistant") await emit({type:"message_end",messageId:`${input.agentId}:${turn}:${message}`,disposition:event.message.content.some(c=>c.type==="toolCall") ? "activity" : "terminal_candidate",inputTokens:event.message.usage.input,outputTokens:event.message.usage.output,totalTokens:event.message.usage.totalTokens}); break;
      case "tool_execution_start": await emit({type:"tool_start",callId:event.toolCallId,toolName:event.toolName}); break;
      case "tool_execution_end": await emit({type:"tool_end",callId:event.toolCallId,toolName:event.toolName,isError:event.isError}); break;
    }
  };
  return {cursor:()=>({sequence,turn,message}),onAgentEvent, onDelegation:(callId:string,action:string,outcome:NativeDelegationOutcome)=>emit({type:"delegation_result",callId,action,childRunId:outcome.childRunId,evidenceRef:outcome.evidenceRef,status:outcome.status}), onCompletion:(callId:string|undefined,status:"proof_frozen"|"rejected"|"delivered")=>emit({type:"completion",callId,status}), onGovernedAction: (callId:string,toolName:string,outcome:GovernedNativeActionResult) => emit({type:"governed_action",callId,toolName,status:outcome.status,frozenCallId:outcome.frozenCallId})};
};
