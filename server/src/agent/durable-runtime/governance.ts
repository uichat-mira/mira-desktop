import {
  createRegistry, defineExtension, defineTool, GenerationTask, ToolTask, hook,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { getToolImplementation } from "@/harness/registry";
import { resolveToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { createProviderVisibleInputSchema } from "@/mcp/core/provider-visible-schema";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";
import { getEvidencePayload } from "../evidence";
import { agentRunStore } from "../run-store";
import { isAgentRunCancellationRequested } from "../run-control";
import { executeGovernedNativeAction, type GovernedNativeActionResult } from "../native-loop/governed-action";

const emptySchema = { type: "object", properties: {}, additionalProperties: false };

/** A run-local projection of Mira's already prepared capability view. The
 * Durable registry is only the model/tool transport; it grants no authority.
 * Native sequential rounds own execution order, not a second scheduler.
 */
export function createDurableGovernance(state: AgentNodeState, emit?: EmitAgentExecutionNode) {
  const registry = createRegistry();
  let stopped = false;
  let requests = 0;
  const allowed = (name: string) => {
    const exposure = state.toolExposure;
    return Boolean(exposure?.eligibleTools?.includes(name) &&
      exposure.toolMeta.some(meta => meta.toolId === name) &&
      getToolImplementation(name) &&
      resolveToolRuntimeReadiness(name).state !== "unavailable");
  };
  const blocked = () => {
    const run = agentRunStore.get(state.runId);
    return stopped || isAgentRunCancellationRequested(state.runId, state.runControlLeaseId) ||
      run?.status !== "running" || run.userId !== state.userId || run.threadId !== state.threadId;
  };
  const hooks = [
    hook(GenerationTask, {
      afterResponse() { requests += 1; },
      afterTools() { registry.install(project()); return undefined; },
    }),
    hook(ToolTask, {
      beforeTool(call) {
        if (blocked() || !allowed(call.name)) return { block: "Tool is unavailable in the current governed scope." };
        return undefined;
      },
    }),
  ];

  const project = () => defineExtension({
    name: "mira.governed-main",
    hooks,
    tools: (state.toolExposure?.toolMeta ?? []).filter(meta => allowed(meta.toolId)).map(meta => {
      const ready = state.toolExposure!.exposedTools.includes(meta.toolId) && Boolean(meta.inputSchema);
      return defineTool({
        name: meta.toolId,
        description: meta.description + (ready ? "" : " Metadata only. Call with {} to disclose its schema; this does not execute the tool."),
        parameters: ready ? createProviderVisibleInputSchema(meta.inputSchema!) : emptySchema,
        executionMode: "sequential",
        replay: "unsafe",
        callers: ["model"],
        async execute(args, api, context) {
          let result: GovernedNativeActionResult;
          if (blocked() || context.abortSignal?.aborted || !allowed(meta.toolId)) {
            result = { status: "blocked", text: "Tool is unavailable in the current governed scope.", stop: true };
          } else if (!args || typeof args !== "object" || Array.isArray(args)) {
            result = { status: "failed", text: "Tool arguments must be an object.", stop: false };
          } else if (!ready && state.toolExposure!.exposedTools.includes(meta.toolId)) {
            // The round still owns the metadata-only schema. An earlier call
            // in this same batch cannot turn this call into an invocation.
            result = { status: "disclosed", text: "Schema disclosed for the next model request. No tool executed.", stop: false };
          } else {
            result = await executeGovernedNativeAction(state, { toolId: meta.toolId, args: args as Record<string, unknown> }, emit, "reject");
          }
          if (result.stop) stopped = true;
          const execution = result.frozenCallId
            ? getEvidencePayload(state).toolExecutions.find(item => item.toolCallId === result.frozenCallId)
            : undefined;
          const details = {
            runId: state.runId, nativeCallId: api.callId, nativeTaskId: api.taskId,
            toolId: meta.toolId, status: result.status,
            ...(result.frozenCallId ? { frozenCallId: result.frozenCallId } : {}),
            ...(result.inputHash ? { inputHash: result.inputHash } : {}),
            ...(execution?.invocationId ? { invocationId: execution.invocationId } : {}),
            ...(execution ? { evidence: {
              status: execution.status,
              startedAt: execution.startedAt,
              finishedAt: execution.finishedAt,
              summary: JSON.parse(JSON.stringify(execution.summary ?? null)),
            } } : {}),
          };
          // A persisted native tool result retains the canonical correlation.
          // It is not an additional execution or authorization ledger.
          return {
            output: [{ type: "text", text: result.text }],
            details,
            isError: result.status !== "completed" && result.status !== "disclosed",
            ...(result.stop ? { control: { terminate: true } } : {}),
          };
        },
      }) satisfies ToolRegistration;
    }),
  });
  const extension = project();
  registry.install(extension);
  return { registry, extension, requestCount: () => requests, stopped: () => stopped };
}
