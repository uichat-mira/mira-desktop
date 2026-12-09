import type {
  AgentEvidencePayload,
  AgentFinalizationPacket,
  AgentGraphInput,
  AgentGraphOutput,
  AgentObservation,
  AgentRun,
  AgentToolExecutionResult,
  AgentWorkspaceOutputDeclaration,
  CurrentTaskFrame,
} from "./types";
import type { RetrievedChunk } from "@/agent/legacy-retrieval-types";
import type { ProgressiveResolutionState } from "@/harness/progressive-resolution-state";

import type { NativeMainCheckpoint } from "./native-loop/checkpoint";

export interface AgentRuntimeCheckpoint {
  nativeMain?: NativeMainCheckpoint;
  currentTaskFrame?: CurrentTaskFrame;
  observations?: AgentObservation[];
  evidence?: AgentEvidencePayload;
  retrievedChunks?: RetrievedChunk[];
  lastToolExecution?: AgentToolExecutionResult;
  iterationCount?: number;
  finalizationPacket?: AgentFinalizationPacket;
  workspaceOutputs?: AgentWorkspaceOutputDeclaration[];
  progressiveResolution?: ProgressiveResolutionState;
}

type PersistedRuntimeInput = NonNullable<AgentRun["runtimeInput"]>;
type RuntimeInputWithCheckpoint = PersistedRuntimeInput & {
  checkpoint?: AgentRuntimeCheckpoint;
};

export type AgentInputWithCheckpoint = AgentGraphInput & AgentRuntimeCheckpoint;
type AgentOutputWithCheckpoint = AgentGraphOutput & {
  nativeMain?: NativeMainCheckpoint;
  iterationCount?: number;
};

export const getAgentRuntimeCheckpoint = (
  runtimeInput: AgentRun["runtimeInput"],
): AgentRuntimeCheckpoint | undefined =>
  (runtimeInput as RuntimeInputWithCheckpoint | undefined)?.checkpoint;

export const applyAgentRuntimeCheckpoint = (
  input: AgentGraphInput,
  checkpoint: AgentRuntimeCheckpoint | undefined,
): AgentInputWithCheckpoint => {
  const explicitInput = input as AgentInputWithCheckpoint;

  return {
    ...input,
    currentTaskFrame:
      explicitInput.currentTaskFrame ?? checkpoint?.currentTaskFrame,
    observations: explicitInput.observations ?? checkpoint?.observations,
    evidence: explicitInput.evidence ?? checkpoint?.evidence,
    retrievedChunks:
      explicitInput.retrievedChunks ?? checkpoint?.retrievedChunks,
    lastToolExecution:
      explicitInput.lastToolExecution ?? checkpoint?.lastToolExecution,
    iterationCount:
      explicitInput.iterationCount ?? checkpoint?.iterationCount,
    finalizationPacket:
      explicitInput.finalizationPacket ?? checkpoint?.finalizationPacket,
    workspaceOutputs:
      explicitInput.workspaceOutputs ??
      checkpoint?.workspaceOutputs,
    progressiveResolution:
      explicitInput.progressiveResolution ?? checkpoint?.progressiveResolution,
  };
};

const clearRuntimeCheckpoint = (
  runtimeInput: PersistedRuntimeInput,
): RuntimeInputWithCheckpoint => {
  const { checkpoint: _checkpoint, ...baseRuntimeInput } =
    runtimeInput as RuntimeInputWithCheckpoint;
  return baseRuntimeInput;
};

export const persistAgentRuntimeCheckpoint = (
  runtimeInput: PersistedRuntimeInput,
  output: AgentGraphOutput,
): RuntimeInputWithCheckpoint => {
  if (!output.pendingApproval) {
    return clearRuntimeCheckpoint(runtimeInput);
  }

  const checkpointOutput = output as AgentOutputWithCheckpoint;
  const derivedIterationCount =
    output.evidence.toolExecutions.length + output.evidence.retrievals.length;

  return {
    ...runtimeInput,
    checkpoint: {
      ...(checkpointOutput.nativeMain ? {nativeMain:checkpointOutput.nativeMain}:{}),
      currentTaskFrame: output.currentTaskFrame,
      observations: output.observations,
      evidence: output.evidence,
      retrievedChunks: output.retrievedChunks,
      lastToolExecution: output.lastToolExecution,
      iterationCount:
        checkpointOutput.iterationCount ?? derivedIterationCount,
      finalizationPacket: output.finalizationPacket,
      workspaceOutputs: output.workspaceOutputs,
      progressiveResolution: checkpointOutput.progressiveResolution,
    },
  };
};
