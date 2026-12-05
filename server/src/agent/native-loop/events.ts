import type { EmitAgentExecutionNode } from "../node-runtime";
import type { NativeDelegationOutcome } from "./delegation";
import type { GovernedNativeActionResult } from "./governed-action";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { ThinkTagFilter } from "@/services/provider-proxy.service/stream-normalizer";

export interface NativeEventCursor {sequence:number;turn:number;message:number}
const CHILD_LIFECYCLE = ["subagent.started","subagent.resumed","tool.started","tool.completed","tool.failed","approval.required","input.required","subagent.completed","subagent.failed"] as const;
type ChildLifecycle = typeof CHILD_LIFECYCLE[number];
export type NativeRunOutcome = "completed"|"waiting_user"|"terminal_candidate"|"waiting_approval"|"blocked"|"failed"|"cancelled"|"budget_exhausted";
interface Identity { runId: string; agentId: string; parentAgentId?: string; sequence: number; turn: number }
export type NativeMainAgentEvent = Identity & (
  | { type: "turn_start" | "turn_end" | "agent_start" | "agent_end" }
  | { type: "text_delta"; blockId: string; delta: string }
  | { type: "tool_start" | "tool_end"; callId: string; toolName: string; isError?: boolean }
  | { type: "governed_action"; callId: string; toolName: string; status: GovernedNativeActionResult["status"]; frozenCallId?: string }
  | { type: "delegation_start"; callId:string; action:string; origin:"native_tool"|"matched_skill" }
  | { type: "delegation_result"; callId:string; action:string; childRunId?:string; evidenceRef?:string; status:NativeDelegationOutcome["status"] }
  | { type: "child_activity"; parentCallId:string; childRunId:string; childSequence:number; childEventType:ChildLifecycle; toolId?:string; childCallId?:string }
  | { type: "run_outcome"; status:NativeRunOutcome }
  | { type: "completion"; callId?: string; messageId?:string; status: "proof_frozen" | "rejected" | "delivered" }
  | { type: "message_end"; messageId: string; disposition: "activity" | "terminal_candidate"; inputTokens: number; outputTokens: number; totalTokens: number }
);
type Payload = NativeMainAgentEvent extends infer E ? E extends Identity ? Omit<E, keyof Identity> : never : never;

/** Only project ordinary text and safe lifecycle identity. Never forward Pi's
 * mutable partial object, reasoning content, tool arguments, results or errors.
 * A terminal candidate is not a completion verdict; governance owns that edge.
 */
export const createNativeEventProjector = (input: {runId: string; agentId: string; parentAgentId?: string; cursor?:NativeEventCursor; emit: (event: NativeMainAgentEvent) => void | Promise<void>}) => {
  let {sequence=0,turn=0,message=0}=input.cursor??{};
  let filter = new ThinkTagFilter();
  let lastTextIndex:number|undefined;
  const seenChildEvents = new Set<string>();
  const emit = async (payload: Payload) => input.emit({runId: input.runId, agentId: input.agentId, parentAgentId: input.parentAgentId, sequence: ++sequence, turn, ...payload} as NativeMainAgentEvent);
  const messageId = () => `${input.agentId}:${turn}:${message}`;
  const blockId = (index: number) => `${input.agentId}:${turn}:${message}:${index}`;
  const onAgentEvent = async (event: AgentEvent) => {
    switch(event.type) {
      case "agent_start": case "agent_end": case "turn_end": await emit({type:event.type}); break;
      case "turn_start": turn++; await emit({type:event.type}); break;
      case "message_start": if(event.message.role === "assistant") {message++; filter=new ThinkTagFilter(); lastTextIndex=undefined;} break;
      case "message_update": {
        const value = event.assistantMessageEvent;
        // A provider may split one think tag across adjacent text blocks.
        // Never reset the privacy filter at a content-block boundary.
        if(value.type === "text_delta") {
          lastTextIndex=value.contentIndex;
          for(const delta of filter.push(value.delta)) await emit({type:"text_delta",blockId:blockId(value.contentIndex),delta});
        }
        break;
      }
      case "message_end": if(event.message.role === "assistant") {
        if(lastTextIndex!==undefined) for(const delta of filter.finish()) await emit({type:"text_delta",blockId:blockId(lastTextIndex),delta});
        await emit({type:"message_end",messageId:messageId(),disposition:event.message.content.some(c=>c.type==="toolCall") ? "activity" : "terminal_candidate",inputTokens:event.message.usage.input,outputTokens:event.message.usage.output,totalTokens:event.message.usage.totalTokens});
      } break;
      case "tool_execution_start": await emit({type:"tool_start",callId:event.toolCallId,toolName:event.toolName}); break;
      case "tool_execution_end": await emit({type:"tool_end",callId:event.toolCallId,toolName:event.toolName,isError:event.isError}); break;
    }
  };
  const onChildActivity = async (parentCallId:string,event:Parameters<EmitAgentExecutionNode>[0]) => {
    const d=event.details;
    if(!d || d.runId!==input.runId || d.subAgentTraceEvent!==true || typeof d.subAgentRunId!=="string" || !d.subAgentRunId || typeof d.subAgentSeq!=="number" || !Number.isSafeInteger(d.subAgentSeq) || d.subAgentSeq<1 || !CHILD_LIFECYCLE.includes(d.subAgentEventType as ChildLifecycle))return;
    const identity=`${d.subAgentRunId}:${d.subAgentSeq}`;
    if(seenChildEvents.has(identity))return;
    seenChildEvents.add(identity);
    const details=d.traceDetails as Record<string,unknown>|undefined;
    // Copy only identity and lifecycle, never a Child's model-authored working
    // state, JSON completion, arguments, raw output, error string or trace title.
    await emit({type:"child_activity",parentCallId,childRunId:d.subAgentRunId,childSequence:d.subAgentSeq,childEventType:d.subAgentEventType as ChildLifecycle,...(typeof details?.toolId==="string"?{toolId:details.toolId}:{}),...(typeof details?.toolCallId==="string"?{childCallId:details.toolCallId}:{})});
  };
  return {onDelegationStart:(callId:string,action:string,origin:"native_tool"|"matched_skill")=>emit({type:"delegation_start",callId,action,origin}),onChildActivity,onOutcome:(status:NativeRunOutcome)=>emit({type:"run_outcome",status}),cursor:()=>({sequence,turn,message}),onAgentEvent, onDelegation:(callId:string,action:string,outcome:NativeDelegationOutcome)=>emit({type:"delegation_result",callId,action,childRunId:outcome.childRunId,evidenceRef:outcome.evidenceRef,status:outcome.status}), onCompletion:(callId:string|undefined,status:"proof_frozen"|"rejected"|"delivered")=>emit({type:"completion",callId,status,...(status==="delivered"?{messageId:messageId()}:{})}), onGovernedAction: (callId:string,toolName:string,outcome:GovernedNativeActionResult) => emit({type:"governed_action",callId,toolName,status:outcome.status,frozenCallId:outcome.frozenCallId})};
};
