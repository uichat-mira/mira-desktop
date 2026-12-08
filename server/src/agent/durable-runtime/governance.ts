import {
  createRegistry, defineExtension, defineTool, GenerationTask, ToolTask, hook,
  ToolResultEntry, type EntryRecord, type Cursor, type ToolRegistration, type PromptSection,
} from "@earendil-works/pi-durable";
import { createNativeToolNameMap } from "@/mcp/external-tool-adapter";
import { externalMcpBindingFingerprint } from "@/mcp/external";
import { getToolImplementation } from "@/harness/registry";
import { resolveToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { createProviderVisibleInputSchema } from "@/mcp/core/provider-visible-schema";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";
import { getEvidencePayload } from "../evidence";
import { agentRunStore } from "../run-store";
import { isAgentRunCancellationRequested } from "../run-control";
import { executeGovernedNativeAction, type GovernedNativeActionResult } from "../native-loop/governed-action";

import { skillReadScope, parseSkillPath, type SkillReadScope, type SkillReadInvocation } from "@/skills/native-read";
import type { DurableBudget } from "./budget";
import { gateBeforeTool, executeGatedTool } from "./approval-gate";

/** Native diagnostics survive even when restart-limit handling skips afterTool. */
export function isUncertainToolResult(entry: EntryRecord | undefined): boolean {
  return ToolResultEntry.is(entry) && (
    entry.data.diagnostics.some(d => d.code === "interrupted" || d.code === "restart_limit") ||
    Boolean(entry.model?.some(m => m.role === "toolResult" &&
      (m.details as {status?: string} | undefined)?.status === "uncertain"))
  );
}

const emptySchema = { type: "object", properties: {}, additionalProperties: false };

/** A run-local projection of Mira's already prepared capability view. The
 * Durable registry is only the model/tool transport; it grants no authority.
 * Native sequential rounds own execution order, not a second scheduler.
 */
export function createDurableGovernance(state: AgentNodeState, emit?: EmitAgentExecutionNode, durableApproval = false, initialOffered?: string[], registry = createRegistry(), options: {
  extensionName?: string;
  skillScope?: SkillReadScope;
  parentAllows?: (name: string) => boolean;
  delegation?: ToolRegistration;
  sections?: readonly PromptSection[];
  budget?: DurableBudget;
} = {}) {
  const guardUncertain = durableApproval || Boolean(options.parentAllows || options.delegation);
  let stopped = false;
  const names=createNativeToolNameMap([...(state.toolExposure?.toolMeta??[]).map(m=>m.toolId),...(options.delegation?[options.delegation.name]:[])]);
  const externalBindings=new Map((state.toolExposure?.toolMeta??[]).filter(m=>m.source==="external")
    .map(m=>[m.toolId,externalMcpBindingFingerprint(m.toolId)]));
  const canonicalId=(name:string)=>names.id(name);
  const allowed = (name: string) => {
    if (options.parentAllows && !options.parentAllows(name)) return false;
    if (options.delegation?.name === name) return true;
    const exposure = state.toolExposure;
    return Boolean(exposure?.eligibleTools?.includes(name) &&
      exposure.toolMeta.some(meta => meta.toolId === name) &&
      getToolImplementation(name) &&
      (!externalBindings.has(name) || !!externalBindings.get(name) && externalBindings.get(name)===externalMcpBindingFingerprint(name)) &&
      resolveToolRuntimeReadiness(name).state !== "unavailable");
  };
  const blocked = () => {
    const run = agentRunStore.get(state.runId);
    return stopped || isAgentRunCancellationRequested(state.runId, state.runControlLeaseId) ||
      run?.status !== "running" || run.userId !== state.userId || run.threadId !== state.threadId;
  };
  let offeredSchemas = new Set<string>();
  const hooks = [
    hook(GenerationTask, {
      async beforeRequest(_request,api,context) {
        if(options.budget&&blocked())throw Error("Run no longer active.");
        await options.budget?.admit(api,context);
        return undefined;
      },
      async afterTools(_assistant, results, api, context) {
        if (guardUncertain && !stopped) {
          for (const id of results) {
            if (isUncertainToolResult(await api.entry(id, context))) {
              stopped = true;
              break;
            }
          }
        }
        registry.install(project());
        return undefined;
      },
    }),
    hook(ToolTask, {
      async beforeTool(call, api, context) {
        const id=canonicalId(call.name);
        if (blocked() || !id || !allowed(id)) return { block: "Tool is unavailable in the current governed scope." };
        if (call.name === "read" && typeof call.arguments.path === "string" && call.arguments.path.trim().startsWith("skill:/")) {
          try {
            const {id} = parseSkillPath(call.arguments.path.trim());
            if (!options.skillScope?.has(id)) throw Error();
          } catch {
            return {block: "Skill resource is unavailable in the current governed scope."};
          }
        }
        if(options.budget&&!(await options.budget.toolAllowed()))return {block:"Global Durable run budget exhausted."};
        if (guardUncertain) {
          // A previous sequential call may have reached the restart limit
          // without invoking its afterTool hook. Read the authoritative
          // native entries before any later tool in the same or next round.
          let cursor: Cursor | undefined;
          do {
            const page = await api.entries({order: "descending"}, 128, cursor, context);
            if (page.items.some(isUncertainToolResult)) {
              stopped = true;
              return {block: "Prior tool effects are uncertain; reconcile before retrying."};
            }
            cursor = page.next;
          } while (cursor !== undefined);
          if (durableApproval && offeredSchemas.has(id)) return gateBeforeTool(state, {...call,name:id}, api, context, emit);
        }
        return undefined;
      },
      afterTool(call, result, api) {
        if (guardUncertain && result.diagnostics?.some(d => (d.code === "interrupted" || d.code === "restart_limit"))) {
          stopped = true;
          return {...result, isError:true, details:{status:"uncertain",runId:state.runId,nativeCallId:call.id,nativeTaskId:api.taskId,toolId:canonicalId(call.name)??"unavailable_tool",reason:"Unsafe tool execution interrupted; reconcile effects before retry."}};
        }
        return undefined;
      },
    }),
  ];

  const project = (offered = state.toolExposure?.exposedTools ?? []) => {
    offeredSchemas = new Set(offered);
    return defineExtension({
    name: options.extensionName ?? "mira.governed-main",
    hooks,
    sections:options.sections,
    tools: [...(options.delegation ? [options.delegation] : []), ...(state.toolExposure?.toolMeta ?? []).filter(meta => meta.toolId !== options.delegation?.name && allowed(meta.toolId)).map(meta => {
      const ready = offeredSchemas.has(meta.toolId) && Boolean(meta.inputSchema);
      return defineTool({
        name: names.name(meta.toolId)!,
        description: meta.description + (ready ? "" : " Metadata only. Call with {} to disclose its schema; this does not execute the tool."),
        parameters: ready ? createProviderVisibleInputSchema(meta.inputSchema!) : emptySchema,
        executionMode: "sequential",
        replay: "unsafe",
        callers: ["model"],
        async execute(args, api, context) {
          const skillRead: SkillReadInvocation = {scope: options.skillScope ?? new Map()};
          let result: GovernedNativeActionResult;
          if (blocked() || context.abortSignal?.aborted || !allowed(meta.toolId)) {
            result = { status: "blocked", text: "Tool is unavailable in the current governed scope.", stop: true };
          } else if (options.budget&&!(await options.budget.toolAllowed())) {
            result={status:"blocked",text:"Global Durable run budget exhausted.",stop:true};
          } else if (!args || typeof args !== "object" || Array.isArray(args)) {
            result = { status: "failed", text: "Tool arguments must be an object.", stop: false };
          } else if (!ready && state.toolExposure!.exposedTools.includes(meta.toolId)) {
            // The round still owns the metadata-only schema. An earlier call
            // in this same batch cannot turn this call into an invocation.
            result = { status: "disclosed", text: "Schema disclosed for the next model request. No tool executed.", stop: false };
          } else {
            result = await skillReadScope.run(skillRead, async () => durableApproval && ready
              ? await executeGatedTool(state, meta.toolId, args as Record<string, unknown>, api, context, emit)
              : await executeGovernedNativeAction(state, { toolId: meta.toolId, args: args as Record<string, unknown> }, emit, "reject", context.abortSignal));
          }
          if (result.stop) stopped = true;
          const execution = result.frozenCallId
            ? getEvidencePayload(state).toolExecutions.find(item => item.toolCallId === result.frozenCallId)
            : undefined;
          const details = {
            runId: state.runId, nativeCallId: api.callId, nativeTaskId: api.taskId,
            toolId: meta.toolId, status: execution?.failureCode==="external_mcp_outcome_uncertain"?"uncertain":result.status,
            ...(execution?.status === "completed" && skillRead.receipt ? {skillRead: skillRead.receipt} : {}),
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
    })],
  });
  };
  const extension = project(initialOffered);
  registry.install(extension);
  return { registry, extension, canonicalId, stopped: () => stopped, stop: () => { stopped = true; } };
}
