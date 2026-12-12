import type { AgentGoal, AgentToolExposureState } from "../types";
import type { ConfiguredContextInput } from "../configured-context-window";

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
}

export interface DurableHostContext extends DurableHostRequest {
  mainModelHint?: string;
  toolExposure?: AgentToolExposureState;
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
