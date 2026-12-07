import type { Models, Message } from "pi-ai-durable";
import type { ModelRef } from "@earendil-works/pi-durable";
import type { AgentGraphInput } from "../types";
import type { AgentNodeState } from "../node-runtime";
import { createInitialAgentGraphState } from "../graph/state";
import { agentRunStore } from "../run-store";
import { getAgentRuntimeCheckpoint } from "../runtime-checkpoint";
import { getAgentRunSignal, isAgentRunCancellationRequested } from "../run-control";
import { basePrepareContextNode } from "../nodes";
import { getEvidencePayload } from "../evidence";
import { projectConfiguredNativeContext } from "../native-loop/configured-context";
import { resolveDurableMainModel } from "./configured-model";
import { openDurableCandidate } from "./session";
import { createDurableGovernance } from "./governance";

type Binding = ReturnType<typeof resolveDurableMainModel>;
type CandidateOptions = {
  storageRoot: string;
  maxTurns: number;
};

export async function runConfiguredDurableMain(input: AgentGraphInput, options: CandidateOptions) {
  const binding = resolveDurableMainModel();
  return runPreparedDurableMain(input, options, binding, basePrepareContextNode);
}

/** Explicit candidate only. Prepared-state and transport seams allow T2 to
 * exercise the real registry/normalization/policy/invocation/evidence chain.
 * No durable approval continuation or existing run adoption in AGT-078.
 */
export async function runPreparedDurableMain(
  input: AgentGraphInput,
  options: CandidateOptions,
  binding: { models: Models; model: ModelRef; sourceModel: Binding["sourceModel"] },
  prepare: (state: AgentNodeState, emit?: AgentGraphInput["onExecutionNode"]) => Promise<Partial<AgentNodeState>>,
) {
  const run = agentRunStore.get(input.runId);
  const signal = getAgentRunSignal(input.runId, input.runControlLeaseId);
  if (!run?.runtimeInput || run.status !== "running" || run.threadId !== input.threadId || run.userId !== input.userId ||
      !input.runControlLeaseId || !signal || signal.aborted ||
      getAgentRuntimeCheckpoint(run.runtimeInput) ||
      run.pendingApproval || run.pendingToolCall || run.approvedInvocations?.length ||
      input.pendingToolCall || input.approvedInvocations?.length || input.policyDecision) {
    throw new Error("Durable candidate requires a fresh, owned running AgentRun without an approval boundary.");
  }
  if (!Number.isSafeInteger(options.maxTurns) || options.maxTurns < 1) throw new Error("Invalid candidate turn bound.");
  const state: AgentNodeState = createInitialAgentGraphState(input);
  state.mainModelHint = binding.sourceModel.id;
  const projected = projectConfiguredNativeContext(state, binding.sourceModel);
  Object.assign(state, await prepare(state, input.onExecutionNode));
  if (!state.toolExposure || state.errorMessage || state.pendingApproval || state.pendingToolCall) {
    throw new Error("Canonical capability preparation did not produce a fresh governed scope.");
  }
  if (isAgentRunCancellationRequested(input.runId, input.runControlLeaseId)) throw new Error("Run cancelled.");
  const governance = createDurableGovernance(state, input.onExecutionNode);
  const session = await openDurableCandidate({
    storageRoot: options.storageRoot,
    owner: { userId: input.userId, runId: input.runId },
    model: binding.model, models: binding.models, registry: governance.registry,
    settings: { toolExecution: "sequential" },
  });
  const { conversation, context: ctx } = session;
  const onAbort = () => { void conversation.abort(ctx).catch(() => {}); };
  try {
    if ((await conversation.context(ctx)).entries.length) throw new Error("AGT-078 cannot resume an existing Durable submission.");
    await conversation.configure({
      extensions: [governance.extension],
      instructions: projected.systemPrompt,
      maxTurns: options.maxTurns,
      compaction: { enabled: false },
    }, ctx);
    // Prior user/assistant text is passive native context, not additional model calls.
    for (const message of projected.history) {
      if (message.role !== "assistant" && message.role !== "user") throw new Error("Unsupported historical role.");
      // The canonical projection is deliberately text-only. Convert the legacy
      // Pi-AI 1.0 message explicitly rather than sharing incompatible types.
      const modelMessage: Message = message.role === "user"
        ? { role: "user", content: message.content as string, timestamp: message.timestamp }
        : {
            role: "assistant", content: message.content.map(block => {
              if (block.type !== "text") throw new Error("Unsupported historical block.");
              return { type: "text" as const, text: block.text };
            }), api: binding.sourceModel.api, provider: binding.model.provider,
            model: binding.model.modelId, timestamp: message.timestamp, stopReason: "stop",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          };
      await (await conversation.submit({ type: "write", entry: { kind: "mira.history", model: [modelMessage] } }, ctx)).wait(ctx);
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) throw new Error("Run cancelled.");
    const submission = await conversation.submit({ type: "input", requestId: input.runId, content: projected.prompt, whenBusy: "reject" }, ctx);
    if (signal.aborted) onAbort();
    const settlement = await submission.wait(ctx);
    await conversation.waitForIdle(ctx);
    const entries = (await conversation.context(ctx)).entries;
    const answerEntry = settlement.status === "done" && settlement.type !== "write" ? entries.find(entry => entry.id === settlement.answer) : undefined;
    const answer = answerEntry?.model?.flatMap(message => message.role === "assistant" ? message.content : [])
      .filter(block => block.type === "text").map(block => block.text).join("\n") ?? "";
    return {
      status: signal.aborted ? "cancelled" as const : governance.stopped() ? "blocked" as const :
        settlement.status === "done" && answer.trim() ? "answered" as const : "unanswered" as const,
      answer,
      evidence: getEvidencePayload(state),
      entries,
      requests: governance.requestCount(),
      usage: await session.harness.usage(ctx),
      settlement,
      exposure: state.toolExposure,
      policyDecision: state.policyDecision,
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
    await session.close();
  }
}
