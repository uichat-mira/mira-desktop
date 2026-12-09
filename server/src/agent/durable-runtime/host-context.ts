import type { AgentGoal, AgentEvidencePayload, AgentToolExposureState } from "../types";
import type { ConfiguredContextInput } from "../configured-context-window";
import type { AssistantExecutionNodeEvent } from "@/services/chat-stream-events";

/** Host request facts, not an execution state machine. Native Tasks and Entries
 * own the evolving run, including approval and tool results. */
export interface DurableHostRequest extends ConfiguredContextInput {
  runId: string;
  runControlLeaseId?: string;
  threadId: string;
  userId: number;
  goal: AgentGoal;
  workspaceRoot?: string | null;
  params?: Record<string, unknown>;
  requestedToolGroupIds?: string[];
  onExecutionNode?: (event: AssistantExecutionNodeEvent) => Promise<void> | void;
}

export interface DurableHostContext extends Omit<DurableHostRequest, "onExecutionNode"> {
  mainModelHint?: string;
  toolExposure?: AgentToolExposureState;
  /** Compatibility evidence projection, not the native execution ledger. */
  evidence?: AgentEvidencePayload;
}

export function createDurableHostContext(input: DurableHostRequest): DurableHostContext {
  return {
    runId:input.runId, runControlLeaseId:input.runControlLeaseId,
    threadId:input.threadId, userId:input.userId, goal:input.goal,
    messages:input.messages, requestContextMessages:input.requestContextMessages,
    params:input.params, workspaceRoot:input.workspaceRoot,
    requestedToolGroupIds:input.requestedToolGroupIds,
  };
}
