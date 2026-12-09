import {
  createRegistry, defineExtension, defineTool, GenerationTask, ToolTask, hook,
  ToolResultEntry, type EntryRecord, type Cursor, type ToolRegistration, type PromptSection,
} from "@earendil-works/pi-durable";
import { createToolSearchTool, TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import { createNativeToolNameMap } from "@/mcp/external-tool-adapter";
import { currentChujieProfileBinding, captureLocalChujieAuthority, type LocalChujieAuthorityBinding } from "@/services/chujie-observation.service";
import { externalMcpBindingFingerprint } from "@/mcp/external";
import { getToolImplementation } from "@/harness/registry";
import { getHarnessInvocation } from "@/harness/invocations";
import { resolveToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { createProviderVisibleInputSchema } from "@/tools/core/provider-visible-schema";
import type { AgentNodeState } from "../node-runtime";
import type { DurableHostContext, DurableHostRequest } from "./host-context";
import { createInvocationInputHash } from "../approval-fingerprint";
import { getEvidencePayload } from "../evidence";
import { agentRunStore } from "../run-store";
import { isAgentRunCancellationRequested } from "../run-control";
import { executeGovernedNativeAction, type GovernedNativeActionResult } from "../native-loop/governed-action";

import { skillReadScope, parseSkillPath, type SkillReadScope, type SkillReadInvocation } from "@/skills/native-read";
import type { DurableBudget } from "./budget";
import { projectNativeResult } from "./native-images";
import { gateBeforeTool, executeGatedTool } from "./approval-gate";
import { createDurableCapabilitySections } from "./capability-projection";

/** Native diagnostics survive even when restart-limit handling skips afterTool. */
export function isUncertainToolResult(entry: EntryRecord | undefined): boolean {
  return ToolResultEntry.is(entry) && (
    entry.data.diagnostics.some(d => d.code === "interrupted" || d.code === "restart_limit") ||
    Boolean(entry.model?.some(m => m.role === "toolResult" &&
      (m.details as {status?: string} | undefined)?.status === "uncertain"))
  );
}

type ReconciliationReceipt = {toolId:string;argsHash:string};
const isReadOnlyObservation=(id:string)=>{
  const d=getToolImplementation(id)?.definition;
  return d?.source==="internal"&&d.behavior?.readOnly===true&&d.capabilities.sideEffect==="none";
};
function reconciliationOf(entry:EntryRecord|undefined):ReconciliationReceipt|undefined {
  if(!ToolResultEntry.is(entry)||entry.data.diagnostics.some(d=>d.code==="interrupted"||d.code==="restart_limit"))return undefined;
  const result=entry.model?.find(m=>m.role==="toolResult"&&m.isError);
  const details=(result?.role==="toolResult"?result.details:undefined) as {status?:string;reconciliation?:ReconciliationReceipt}|undefined;
  const r=details?.reconciliation;
  return details?.status==="uncertain"&&typeof r?.toolId==="string"&&typeof r.argsHash==="string"&&isReadOnlyObservation(r.toolId)?r:undefined;
}
/** No generic restart or ambiguous dispatch can acquire a recovery grant. */
export function isHardUncertainToolResult(entry:EntryRecord|undefined) {
  return isUncertainToolResult(entry)&&!reconciliationOf(entry);
}

// The existing eligible view remains the sole authorization envelope. The
// native conversation owns disclosure: initial non-deferred registrations
// and later modelTools.add entries. No additional disclosure ledger.
const fingerprint=(id:string)=>{
  const d=getToolImplementation(id)?.definition;
  if(!d)return undefined;
  const browser=id==="chujie_look"||id==="chujie_act";
  const binding=d.source==="external"?externalMcpBindingFingerprint(id):browser?currentChujieProfileBinding():undefined;
  if((d.source==="external"||browser)&&!binding)return undefined;
  return createInvocationInputHash({id:d.id,source:d.source,domain:d.domain,capabilities:d.capabilities,
    inputSchema:d.inputSchemaByExposure?.agent_intent??d.inputSchema,binding:binding??null});
};
export const nativeToolScopeFingerprints = (state: DurableHostContext):Record<string,string> => Object.fromEntries(
  (state.toolExposure?.toolMeta??[]).filter(m=>state.toolExposure?.eligibleTools?.includes(m.toolId)).flatMap(m=>{
    const hash=fingerprint(m.toolId);
    return hash?[[m.toolId,hash]]:[];
  })
);

/** A run-local projection of Mira's already prepared capability view. The
 * Durable registry is only the model/tool transport; it grants no authority.
 * Native sequential rounds own execution order, not a second scheduler.
 */
export function createDurableGovernance(state: DurableHostContext, emit?: DurableHostRequest["onExecutionNode"], durableApproval = false, initialOffered?: string[], registry = createRegistry(), options: {
  extensionName?: string;
  skillScope?: SkillReadScope;
  parentAllows?: (name: string) => boolean;
  delegation?: ToolRegistration;
  sections?: readonly PromptSection[];
  budget?: DurableBudget;
  fingerprints?: Record<string,string>;
  browserAuthority?:LocalChujieAuthorityBinding;
  vision?:boolean;
} = {}) {
  const withAuthority=options.browserAuthority??captureLocalChujieAuthority();
  const guardUncertain = durableApproval || Boolean(options.parentAllows || options.delegation);
  let stopped = false;
  const names=createNativeToolNameMap([...(state.toolExposure?.toolMeta??[]).map(m=>m.toolId),...(options.delegation?[options.delegation.name]:[])]);
  const fingerprints=options.fingerprints??withAuthority(()=>nativeToolScopeFingerprints(state));
  // On resume, the initial non-deferred set is immutable. Pi owns all
  // subsequent loads through the persisted modelTools filter.
  const initial=new Set(initialOffered??state.toolExposure?.exposedTools??[]);
  for(const id of [...initial])if(getToolImplementation(id)?.definition.source==="external")initial.delete(id);
  const canonicalId=(name:string)=>names.id(name);
  const revoked=new Set<string>();
  const allowed = (name: string) => withAuthority(()=>{
    if(revoked.has(name))return false;
    if (options.parentAllows && !options.parentAllows(name)) return false;
    if (options.delegation?.name === name) return true;
    const exposure = state.toolExposure;
    const eligible=Boolean(exposure?.eligibleTools?.includes(name) &&
      exposure.toolMeta.some(meta => meta.toolId === name) &&
      getToolImplementation(name) &&
      !!fingerprints[name] && fingerprints[name] === fingerprint(name) &&
      resolveToolRuntimeReadiness(name).state !== "unavailable");
    if(!eligible)revoked.add(name);
    return eligible;
  });
  const blocked = () => {
    const run = agentRunStore.get(state.runId);
    return stopped || isAgentRunCancellationRequested(state.runId, state.runControlLeaseId) ||
      run?.status !== "running" || run.userId !== state.userId || run.threadId !== state.threadId;
  };
  // Canonical normalization still expects a materialized schema. Supply it
  // only for a tool that Pi has resolved from the request's offered set.
  // This is an invocation-local adapter, not model visibility state.
  const invocationExposure=(id:string)=>{
    const view=state.toolExposure!;
    const d=getToolImplementation(id)!.definition;
    return {...view,exposedTools:[...new Set([...view.exposedTools,id])],
      toolMeta:view.toolMeta.map(m=>m.toolId===id?{...m,inputSchema:d.inputSchemaByExposure?.agent_intent??d.inputSchema}:m)};
  };
  // AGT-088 phase 3 removes the legacy node adapter. Do not carry Planner
  // control state across native ToolTasks; preserve only result evidence.
  const invocationState=(id:string):AgentNodeState=>({
    runId:state.runId,runControlLeaseId:state.runControlLeaseId,
    threadId:state.threadId,userId:state.userId,goal:state.goal,
    messages:state.messages,workspaceRoot:state.workspaceRoot,
    toolExposure:invocationExposure(id),evidence:state.evidence,
    observations:state.evidence?.observations,
    lastToolExecution:state.evidence?.toolExecutions.at(-1),
  });
  let lastPolicyDecision: AgentNodeState["policyDecision"];
  const nativeSearch=createToolSearchTool();
  const search=defineTool({...nativeSearch,executionMode:"sequential",
    async execute(args,api,context){
      // Use upstream search/ranking/control.addTools unchanged; only clamp
      // the native search input to live authorization and readiness.
      const scoped=Object.create(api) as typeof api;
      Object.defineProperty(scoped,"agent",{value:async(c:typeof context)=>{
        const agent=await api.agent(c);
        return {...agent,deferred:agent.deferred.filter(tool=>{
          const id=canonicalId(tool.name);
          return !!id&&allowed(id)&&!blocked();
        })};
      }});
      return nativeSearch.execute(args,scoped,context);
    }
  });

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
            if (isHardUncertainToolResult(await api.entry(id, context))) {
              stopped = true;
              break;
            }
          }
        }
        publish();
        return undefined;
      },
    }),
    hook(ToolTask, {
      async beforeTool(call, api, context) {
        return withAuthority(async()=>{
        const id=canonicalId(call.name);
        const discovery=call.name===TOOL_SEARCH_TOOL_NAME;
        if (blocked() || (!discovery && (!id || !allowed(id)))) return { block: "Tool is unavailable in the current governed scope." };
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
            for(const entry of page.items.filter(isUncertainToolResult)) {
              const reconciliation=reconciliationOf(entry);
              if(!reconciliation) {
                stopped=true;
                return {block:"Prior tool effects are uncertain; reconcile before retrying."};
              }
              if(id!==reconciliation.toolId||createInvocationInputHash(call.arguments)!==reconciliation.argsHash)
                return {block:"Prior effects are uncertain; only the exact authorized read-only observation may run. Do not repeat or change the action."};
            }
            cursor = page.next;
          } while (cursor !== undefined);
          if (discovery || id===options.delegation?.name) return undefined;
          if (durableApproval && id) {
            return gateBeforeTool(invocationState(id), {...call,name:id}, api, context, emit);
          }
        }
        return undefined;
        });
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

  // Tool registrations are immutable for the life of the run. Native
  // selection/modelTools persist by tool name, so a stable registration keeps
  // the persisted identity while avoiding a full re-projection every round.
  const toolMeta = state.toolExposure?.toolMeta ?? [];
  const registrations = new Map<string, ToolRegistration>();
  const registrationFor = (meta: (typeof toolMeta)[number]): ToolRegistration => {
    const cached = registrations.get(meta.toolId);
    if (cached) return cached;
    const definition=getToolImplementation(meta.toolId)!.definition;
    const registration = defineTool({
        name: names.name(meta.toolId)!,
        description: meta.description,
        parameters: createProviderVisibleInputSchema(definition.inputSchemaByExposure?.agent_intent??definition.inputSchema),
        ...(!initial.has(meta.toolId)?{deferred:true as const}:{}),
        executionMode: "sequential",
        replay: "unsafe",
        callers: ["model"],
        async execute(args, api, context) {
          return withAuthority(async()=>{
          const skillRead: SkillReadInvocation = {scope: options.skillScope ?? new Map()};
          let result: GovernedNativeActionResult;
          if (blocked() || context.abortSignal?.aborted || !allowed(meta.toolId)) {
            result = { status: "blocked", text: "Tool is unavailable in the current governed scope.", stop: true };
          } else if (options.budget&&!(await options.budget.toolAllowed())) {
            result={status:"blocked",text:"Global Durable run budget exhausted.",stop:true};
          } else if (!args || typeof args !== "object" || Array.isArray(args)) {
            result = { status: "failed", text: "Tool arguments must be an object.", stop: false };
          } else {
            const local=invocationState(meta.toolId);
            result = await skillReadScope.run(skillRead, async () => durableApproval
              ? await executeGatedTool(local, meta.toolId, args as Record<string, unknown>, api, context, emit)
              : await executeGovernedNativeAction(local, { toolId: meta.toolId, args: args as Record<string, unknown> }, emit, "reject", context.abortSignal));
            state.evidence=local.evidence;
            lastPolicyDecision=local.policyDecision;
          }
          const execution = result.frozenCallId
            ? getEvidencePayload(state).toolExecutions.find(item => item.toolCallId === result.frozenCallId)
            : undefined;
          // Only the actual owned invocation can supply a check. Persist the
          // exact argument hash in Pi's receipt; model arguments never grant it.
          const invocation=execution?.invocationId?getHarnessInvocation(execution.invocationId):undefined;
          const check=invocation?.error?.reconciliation;
          const uncertain=execution?.failureCode==="external_mcp_outcome_uncertain"||execution?.failureCode==="chujie_outcome_uncertain";
          const reconciliation=guardUncertain&&uncertain&&result.stop&&!context.abortSignal?.aborted&&
            definition.source==="internal"&&invocation?.userId===state.userId&&invocation.threadId===state.threadId&&
            invocation.toolId===meta.toolId&&check&&allowed(check.toolId)&&isReadOnlyObservation(check.toolId)
            ? {toolId:check.toolId,argsHash:createInvocationInputHash(check.args)} : undefined;
          if(result.stop&&!reconciliation)stopped=true;
          const projected=await projectNativeResult(result.text,result.images??[],options.vision===true,context.abortSignal);
          const details = {
            runId: state.runId, nativeCallId: api.callId, nativeTaskId: api.taskId,
            toolId: meta.toolId, status: uncertain?"uncertain":result.status,
            ...(reconciliation?{reconciliation}:{}),
            ...(projected.imageError?{imageProjection:"withheld"}:{}),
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
            output: projected.output,
            details,
            isError: result.status !== "completed" || projected.imageError,
            ...(reconciliation?{control:{addTools:[names.name(reconciliation.toolId)!]}}:result.stop?{control:{terminate:true}}:{}),
          };
          });
        },
      }) satisfies ToolRegistration;
    registrations.set(meta.toolId, registration);
    return registration;
  };
  // The published tool set may only shrink: eligibility is checked against a
  // frozen fingerprint, and a failed check revokes the tool for this run.
  // Reuse the extension and its registrations unless that set actually
  // changes; Pi resolves selection/modelTools by name, not by object.
  const sections = [...createDurableCapabilitySections(state, allowed), ...(options.sections ?? [])];
  let extension = defineExtension({
    name: options.extensionName ?? "mira.governed-main", hooks, sections, tools: [],
  });
  let publishedScope = "";
  let published = false;
  const publish = () => {
    const allowedIds = new Set<string>();
    for (const meta of toolMeta) {
      // The delegation registration is owned by the delegation path.
      if (meta.toolId !== options.delegation?.name && allowed(meta.toolId)) allowedIds.add(meta.toolId);
    }
    const tools: ToolRegistration[] = [];
    if (options.delegation) tools.push(options.delegation);
    if (toolMeta.some(meta => !initial.has(meta.toolId) && allowedIds.has(meta.toolId))) tools.push(search);
    for (const meta of toolMeta) {
      if (meta.toolId !== options.delegation?.name && allowedIds.has(meta.toolId)) tools.push(registrationFor(meta));
    }
    const scope = tools.map(tool => tool.name).join("\u0000");
    if (published && scope === publishedScope) return;
    extension = defineExtension({ name: extension.name, hooks, sections, tools });
    publishedScope = scope;
    published = true;
    registry.install(extension);
  };
  publish();
  return { registry, extension, canonicalId, allowed, initialOffered:[...initial], fingerprints, lastPolicyDecision:()=>lastPolicyDecision, stopped: () => stopped, stop: () => { stopped = true; } };
}
