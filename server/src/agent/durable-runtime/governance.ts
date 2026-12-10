import {
  createRegistry, defineExtension, defineTool, GenerationTask, ToolTask, hook,
  ToolResultEntry, type EntryRecord, type EntryId, type Cursor, type ToolRegistration, type PromptSection,
} from "@earendil-works/pi-durable";
import { createToolSearchTool, TOOL_SEARCH_TOOL_NAME } from "@earendil-works/pi-durable/tool-search";
import { createNativeToolNameMap } from "@/mcp/external-tool-adapter";
import { currentChujieProfileBinding, captureLocalChujieAuthority, type LocalChujieAuthorityBinding } from "@/services/chujie-observation.service";
import { externalMcpBindingFingerprint } from "@/mcp/external";
import { getToolImplementation } from "@/harness/registry";
import { getHarnessInvocation } from "@/harness/invocations";
import { resolveToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { createProviderVisibleInputSchema } from "@/tools/core/provider-visible-schema";
import type { AgentPolicyDecision } from "../types";
import type { DurableHostContext, DurableHostRequest } from "./host-context";
import { createInvocationInputHash } from "../approval-fingerprint";
import { getEvidencePayload } from "../evidence";
import { agentRunStore } from "../run-store";
import { isAgentRunCancellationRequested } from "../run-control";
import { freezeNativeCall, invokeFrozenNativeCall, type NativeInvocationResult } from "./invocation";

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
export function createDurableGovernance(state: DurableHostContext, _emit?: DurableHostRequest["onExecutionNode"], durableApproval = false, initialOffered?: string[], registry = createRegistry(), options: {
  extensionName?: string;
  skillScope?: SkillReadScope;
  parentAllows?: (name: string) => boolean;
  delegation?: ToolRegistration;
  sections?: readonly PromptSection[];
  budget?: DurableBudget;
  fingerprints?: Record<string,string>;
  browserAuthority?:LocalChujieAuthorityBinding;
  vision?:boolean;
  /** Recovered native unsafe owner is being aborted by Durable. */
  ownerInterrupted?:boolean;
} = {}) {
  const withAuthority=options.browserAuthority??captureLocalChujieAuthority();
  // Conversation-local read projection, rebuilt from native receipts on reopen.
  // The current native registrations are sequential, so every earlier call's
  // result is committed before the next gate. No persistent governance ledger.
  let lastCheckedEntry: EntryId | undefined;
  const uncertainEntries: EntryRecord[] = [];

  const names=createNativeToolNameMap([...(state.toolExposure?.toolMeta??[]).map(m=>m.toolId),...(options.delegation?[options.delegation.name]:[])]);
  const fingerprints=options.fingerprints??withAuthority(()=>nativeToolScopeFingerprints(state));
  // On resume, the initial non-deferred set is immutable. Pi owns all
  // subsequent loads through the persisted modelTools filter.
  const initial=new Set(initialOffered??state.toolExposure?.exposedTools??[]);
  for(const id of [...initial])if(getToolImplementation(id)?.definition.source==="external")initial.delete(id);
  const canonicalId=(name:string)=>names.id(name);
  const eligibleIds=new Set(state.toolExposure?.eligibleTools??[]);
  const visibleIds=new Set((state.toolExposure?.toolMeta??[]).map(meta=>meta.toolId));
  const revoked=new Set<string>();
  const allowed = (name: string) => withAuthority(()=>{
    if(revoked.has(name))return false;
    if (options.parentAllows && !options.parentAllows(name)) return false;
    if (options.delegation?.name === name) return true;
    const eligible=Boolean(eligibleIds.has(name) && visibleIds.has(name) &&
      !!fingerprints[name] && fingerprints[name] === fingerprint(name) &&
      resolveToolRuntimeReadiness(name).state !== "unavailable");
    if(!eligible)revoked.add(name);
    return eligible;
  });
  const blocked = () => {
    const run = agentRunStore.get(state.runId);
    return options.ownerInterrupted === true || isAgentRunCancellationRequested(state.runId, state.runControlLeaseId) ||
      run?.status !== "running" || run.userId !== state.userId || run.threadId !== state.threadId;
  };
  let lastPolicyDecision:AgentPolicyDecision|undefined;
  const nativeSearch=createToolSearchTool();
  const search=defineTool({...nativeSearch,executionMode:"sequential",
    async execute(args,api,context){
      // Use upstream search/ranking/control.addTools unchanged; only clamp
      // the native search input to live authorization and readiness.
      const scoped=Object.create(api) as typeof api;
      Object.defineProperty(scoped,"agent",{value:async(c:typeof context)=>{
        const agent=await api.agent(c);
        return {...agent,deferred:blocked()?[]:agent.deferred.filter(tool=>{
          const id=canonicalId(tool.name);
          return !!id&&allowed(id);
        })};
      }});
      return nativeSearch.execute(args,scoped,context);
    }
  });

  const hooks = [
    hook(GenerationTask, {
      async beforeRequest(_request,api,context) {
        if(blocked())throw Error("Run no longer active.");
        await options.budget?.admit(api,context);
        return undefined;
      },
      afterTools() {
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
        // Discovery does not dispatch a tool. Closed-world internal read-only
        // tools cannot repeat an external or mutating effect; their own live
        // scope and approval contract still apply. Observations of external
        // state retain the exact owned-target constraint below.
        const definition=id?getToolImplementation(id)?.definition:undefined;
        const localRead=definition?.source==="internal"&&definition.behavior?.readOnly===true&&
          definition.behavior.openWorld===false&&definition.capabilities.sideEffect==="none";
        if (!discovery && !localRead) {
          // Only scan the new native entry range, including restart-limit
          // receipts which did not reach afterTool. Never infer resolution
          // from a successful observation; it does not prove the prior effect.
          const range={order:"ascending" as const,...(lastCheckedEntry===undefined?{}:{minEntryId:(lastCheckedEntry+1) as EntryId})};
          let cursor: Cursor | undefined;
          do {
            const page=await api.entries(range,128,cursor,context);
            for(const entry of page.items) {
              if(isUncertainToolResult(entry))uncertainEntries.push(entry);
              lastCheckedEntry=entry.id;
            }
            cursor=page.next;
          }while(cursor!==undefined);
          for(const entry of uncertainEntries) {
            const reconciliation=reconciliationOf(entry);
            if(!reconciliation)return {block:"Prior tool effects are uncertain; reconcile before retrying."};
            if(id!==reconciliation.toolId||createInvocationInputHash(call.arguments)!==reconciliation.argsHash)
              return {block:"Prior effects are uncertain; only the exact authorized read-only observation may run. Do not repeat or change the action."};
          }
        }
        if (discovery || id===options.delegation?.name) return undefined;
        if (durableApproval && id) return gateBeforeTool(state, {...call,name:id}, api, context);
        return undefined;
        });
      },
      afterTool(call, result, api) {
        if (result.diagnostics?.some(d => (d.code === "interrupted" || d.code === "restart_limit"))) {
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
          let result: NativeInvocationResult;
          if (blocked() || context.abortSignal?.aborted || !allowed(meta.toolId)) {
            result = { status: "blocked", text: "Tool is unavailable in the current governed scope." };
          } else if (options.budget&&!(await options.budget.toolAllowed())) {
            result={status:"blocked",text:"Global Durable run budget exhausted."};
          } else if (!args || typeof args !== "object" || Array.isArray(args)) {
            result = { status: "failed", text: "Tool arguments must be an object." };
          } else {
            result=await skillReadScope.run(skillRead,async()=>{
              if(durableApproval)return executeGatedTool(state,meta.toolId,args as Record<string,unknown>,api,context);
              let frozen;
              try{frozen=freezeNativeCall(meta.toolId,args as Record<string,unknown>);}
              catch(error){return {status:"failed" as const,text:error instanceof Error?error.message:String(error)};}
              return invokeFrozenNativeCall(state,frozen,false,context.abortSignal);
            });
            lastPolicyDecision=result.policyDecision;
          }
          const execution = result.frozenCallId
            ? getEvidencePayload(state).toolExecutions.find(item => item.toolCallId === result.frozenCallId)
            : undefined;
          // Only the actual owned invocation can supply a check. Persist the
          // exact argument hash in Pi's receipt; model arguments never grant it.
          const invocation=execution?.invocationId?getHarnessInvocation(execution.invocationId):undefined;
          const check=invocation?.error?.reconciliation;
          const uncertain=execution?.failureCode==="external_mcp_outcome_uncertain"||execution?.failureCode==="chujie_outcome_uncertain";
          const reconciliation=uncertain&&!context.abortSignal?.aborted&&
            definition.source==="internal"&&invocation?.userId===state.userId&&invocation.threadId===state.threadId&&
            invocation.toolId===meta.toolId&&check&&allowed(check.toolId)&&isReadOnlyObservation(check.toolId)
            ? {toolId:check.toolId,argsHash:createInvocationInputHash(check.args)} : undefined;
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
            ...(execution?.failureCode?{failureCode:execution.failureCode}:{}),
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
            ...(reconciliation?{control:{addTools:[names.name(reconciliation.toolId)!]}}:{}),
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
  const sections = [...createDurableCapabilitySections(state, canonicalId), ...(options.sections ?? [])];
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
  return { registry, extension, canonicalId, allowed, initialOffered:[...initial], fingerprints, lastPolicyDecision:()=>lastPolicyDecision };
}
