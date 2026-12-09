/**
 * 旧执行器在退役完成前保留的拒绝路径；不执行检索。
 */
import { emitStepNode, getTraceAttemptMeta } from "../node-runtime";
import {
  createObservation,
} from "./shared";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";

export const retrieveNode = async (
  state: AgentNodeState,
  emit?: EmitAgentExecutionNode,
): Promise<Partial<AgentNodeState>> => {
  const traceAttemptMeta = getTraceAttemptMeta("agent-retrieve", state);
  await emitStepNode(emit, {
    runId: state.runId,
    nodeId: "agent-retrieve",
    ...traceAttemptMeta,
    nodeType: "retrieve",
    phase: "start",
    label: "检索上下文",
    summary: "旧知识库检索已退役",
    details: {
      knowledgeBaseId: state.knowledgeBaseId ?? null,
    },
  });

  if (!state.knowledgeBaseId) {
    const observation = createObservation({
      runId: state.runId,
      stepId: "retrieve",
      status: "partial",
      facts: ["旧知识库检索已退役，请使用可用的连接器。"],
    });
    await emitStepNode(emit, {
      runId: state.runId,
      nodeId: "agent-retrieve",
      ...traceAttemptMeta,
      nodeType: "retrieve",
      phase: "done",
      label: "检索上下文",
      summary: "旧检索能力已退役",
      details: {
        retrievedCount: 0,
      },
    });
    return {
      retrievedChunks: [],
      observations: [...(state.observations ?? []), observation],
      pendingEvidenceObservation: observation,
      pendingRetrievalEvidence: undefined,
      iterationCount: (state.iterationCount ?? 0) + 1,
    };
  }

  throw new Error("Legacy knowledge-base execution has been retired");
};
