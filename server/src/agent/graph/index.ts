import { runWithAgentRunSpan } from "../observability";
import { resolveAgentRuntimeName } from "../runtime-selection";
import { runNativeCandidate, type NativeCandidateOptions } from "../native-loop/candidate";
import { piAgentLoop } from "../pi-loop";
import { agentRunStore } from "../run-store";
import {
  applyAgentRuntimeCheckpoint,
  getAgentRuntimeCheckpoint,
  persistAgentRuntimeCheckpoint,
} from "../runtime-checkpoint";
import type {
  AgentGraphInput,
  AgentGraphOutput,
  AgentRun,
} from "../types";
import { compiledAgentStateGraph } from "./build-graph";
import { mapGraphStateToOutput } from "./output";
import {
  AGENT_EMIT_CONFIG_KEY,
  createInitialAgentGraphState,
} from "./state";

export const langGraphAgent = {
  async run(input: AgentGraphInput): Promise<AgentGraphOutput> {
    return runWithAgentRunSpan({
      graphInput: input,
      run: async () => {
        const state = await compiledAgentStateGraph.invoke(createInitialAgentGraphState(input), {
          configurable: {
            [AGENT_EMIT_CONFIG_KEY]: input.onExecutionNode,
          },
        });

        return mapGraphStateToOutput(state);
      },
      summarizeResult: (result) => result,
    });
  },

  get graph() {
    return compiledAgentStateGraph;
  },
};

const restorePersistedRuntimeInput = (input: AgentGraphInput) => {
  const run = agentRunStore.get(input.runId);
  return {
    run,
    input: applyAgentRuntimeCheckpoint(
      input,
      getAgentRuntimeCheckpoint(run?.runtimeInput),
    ),
  };
};

const persistRuntimeOutput = (input: {
  runId: string;
  runtimeInput: AgentRun["runtimeInput"];
  output: AgentGraphOutput;
}) => {
  if (!input.runtimeInput) {
    return;
  }

  agentRunStore.update(input.runId, {
    runtimeInput: persistAgentRuntimeCheckpoint(input.runtimeInput, input.output),
  });
};

/**
 * Historical Agent facade. Host-selected Durable chat owns new default runs
 * and their native approval/recovery path. Historical engines are explicit
 * until AGT-088; neither is a fallback for Durable.
 */
export const agentGraph = {
  async run(input: AgentGraphInput, nativeCandidate?: NativeCandidateOptions): Promise<AgentGraphOutput> {
    if(nativeCandidate)return runNativeCandidate(input,nativeCandidate);
    const selected=resolveAgentRuntimeName();
    if(selected==="durable")throw Error("Durable Host does not admit legacy Agent execution");
    const restored = restorePersistedRuntimeInput(input);
    if(getAgentRuntimeCheckpoint(restored.run?.runtimeInput)?.nativeMain)throw Error("Native approval checkpoint requires the explicit candidate runtime.");
    const output = selected === "langgraph"
      ? await langGraphAgent.run(restored.input)
      : await piAgentLoop.run(restored.input);

    persistRuntimeOutput({
      runId: input.runId,
      runtimeInput: restored.run?.runtimeInput,
      output,
    });

    return output;
  },

  get graph() {
    return compiledAgentStateGraph;
  },
};
