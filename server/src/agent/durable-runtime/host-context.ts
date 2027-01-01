import type { AgentGoal, AgentRunRuntimeInput, AgentToolExposureState } from "../types";
import type { ConfiguredContextInput } from "../configured-context-window";

/** Host request facts, not an execution state machine. Native Tasks and Entries
 * own the evolving run, including approval and tool results. */
export interface DurableHostRequest extends ConfiguredContextInput {
  memoryScope?: AgentRunRuntimeInput["memoryScope"];
  channelAccess?: AgentRunRuntimeInput["channelAccess"];
  scheduleSource?: AgentRunRuntimeInput["scheduleSource"];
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
  /** Only the live check is shared with delegates, never the role or its settings. */
  roleCurrent?: () => boolean;
  /** Root-only Pi provider identity. Legacy runs have no verified budget. */
  memoryPreface?: { sessionId: string; budget?: number; shares?: import("../configured-context-window").PrefaceShares };
  toolResultRoom?: () => number | undefined;
  consumeToolResult?: (tokens: number) => void;
  mainModelHint?: string;
  toolExposure?: AgentToolExposureState;
}

export function createDurableHostContext(input: DurableHostRequest): DurableHostContext {
  return {
    contextPreferences: input.contextPreferences,
    memoryScope:input.memoryScope,
    persona:input.persona,
    channelAccess:input.channelAccess,
    scheduleSource:input.scheduleSource,
    runId:input.runId, runControlLeaseId:input.runControlLeaseId,
    threadId:input.threadId, userId:input.userId, goal:input.goal,
    messages:input.messages, requestContextMessages:input.requestContextMessages,
    params:input.params, workspaceRoot:input.workspaceRoot,
    requestedToolGroupIds:input.requestedToolGroupIds,
  };
}
