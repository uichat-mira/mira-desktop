import type { Models, Message } from "pi-ai-durable";
import { createRegistry, section, type ModelRef, type Cursor } from "@earendil-works/pi-durable";
import { durableSkillDiscovery, preparedSkillContext, hasPreparedSkillFlow, resolveDurableSkill } from "./skill";
import { createDurableBudget, nativeRunAccounting, DurableBudgetDoc, type DurableBudgetLimits } from "./budget";
import { openPublicEvents, type DurablePublicSink } from "./public-events";
import { createDurableDelegation } from "./delegation";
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
import { DurableNotAdmittedError } from "./admission";
import { createDurableGovernance, isUncertainToolResult } from "./governance";
import { listDurableApprovals, resolveDurableApproval, type DurableApprovalIdentity } from "./approval-gate";
import { getToolImplementation } from "@/harness/registry";
import { createInvocationInputHash } from "../approval-fingerprint";
import type { JsonValue } from "@earendil-works/chord/json";

type Binding = ReturnType<typeof resolveDurableMainModel>;
// Do not spend provider calls outside the native generation budget. Existing
// deterministic disclosure keeps the eligible metadata discoverable; the Main
// model can request a schema in its ordinary governed native round.
const prepareDurableContext = (state: AgentNodeState, emit?: AgentGraphInput["onExecutionNode"]) =>
  basePrepareContextNode(state, emit, { maxSemanticCalls: 0 });
type CandidateOptions = {
  storageRoot: string;
  maxTurns: number;
  approval?: "start" | "resume";
  child?: boolean;
  skills?: boolean;
  budget?: DurableBudgetLimits;
  onPublicEvent?: DurablePublicSink;
};

export async function runConfiguredDurableMain(input: AgentGraphInput, options: CandidateOptions) {
  const binding = resolveDurableMainModel(options.child, options.approval ? agentRunStore.get(input.runId)?.runtimeInput?.params : input.params);
  return runPreparedDurableMain(input, options, binding, prepareDurableContext);
}

/** Explicit candidate only. Prepared-state and transport seams allow T2 to
 * exercise the real registry/normalization/policy/invocation/evidence chain.
 * No durable approval continuation or existing run adoption in AGT-078.
 */
export async function openPreparedDurableMain(
  input: AgentGraphInput,
  options: CandidateOptions,
  binding: { models: Models; model: ModelRef; sourceModel: Binding["sourceModel"]; childModel?: ModelRef },
  prepare: (state: AgentNodeState, emit?: AgentGraphInput["onExecutionNode"]) => Promise<Partial<AgentNodeState>>,
) {
  const run = agentRunStore.get(input.runId);
  const signal = getAgentRunSignal(input.runId, input.runControlLeaseId);
  const recoverCancelled=Boolean(options.budget&&options.approval==="resume"&&run?.status==="cancelled");
  if (!run?.runtimeInput || (run.status !== "running"&&!recoverCancelled) || run.threadId !== input.threadId || run.userId !== input.userId ||
      !input.runControlLeaseId || !signal || (signal.aborted && options.approval !== "start") ||
      getAgentRuntimeCheckpoint(run.runtimeInput) ||
      run.pendingApproval || run.pendingToolCall || run.approvedInvocations?.length ||
      input.pendingToolCall || input.approvedInvocations?.length || input.policyDecision) {
    throw new Error("Durable candidate requires a fresh, owned running AgentRun without an approval boundary.");
  }
  if (!Number.isSafeInteger(options.maxTurns) || options.maxTurns < 1) throw new Error("Invalid candidate turn bound.");
  // In the approval candidate the persisted AgentRun is the canonical request
  // owner, not caller-supplied workspace or messages on resume.
  if (options.approval) input = { ...run.runtimeInput, runId: run.id, userId: run.userId, threadId: run.threadId,
    goal: run.goal, runControlLeaseId: input.runControlLeaseId, onExecutionNode: input.onExecutionNode };
  const state: AgentNodeState = createInitialAgentGraphState(input);
  state.mainModelHint = binding.sourceModel.id;
  const projected = projectConfiguredNativeContext(state, binding.sourceModel);
  const budget=options.budget?createDurableBudget(options.budget,input.runId):undefined;
  const registry = createRegistry();
  const session = await openDurableCandidate({
    storageRoot: options.storageRoot,
    owner: { userId: input.userId, runId: input.runId },
    model: binding.model, models: budget?budget.wrapModels(binding.models):binding.models, registry,
    settings: { toolExecution: "sequential" },
  });
  const { conversation, context: ctx } = session;
  let activeGovernance:ReturnType<typeof createDurableGovernance>|undefined;
  let submission: Awaited<ReturnType<typeof conversation.submit>>;
  const scopeKind = "mira.main.approval-scope.v1";
  const requestHash = createInvocationInputHash({ runtimeInput: run.runtimeInput, goal: run.goal });
  const owner = { userId: run.userId, threadId: run.threadId, runId: run.id };
  let closed = false;
  let cancelled = false;
  let abortOperation:Promise<void>|undefined;
  let publicEvents:Awaited<ReturnType<typeof openPublicEvents>>|undefined;
  const attachPublicEvents=async()=>{
    if(options.onPublicEvent&&!publicEvents)publicEvents=await openPublicEvents(session.harness,conversation.id,ctx,owner,options.onPublicEvent);
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    publicEvents?.close();
    signal.removeEventListener("abort", onAbort);
    budget?.clearTimer();
    try{await abortOperation;await budget?.settle();}finally{budget?.disarm();await session.close();}
  };
  const onAbort = () => {
    cancelled=true;
    abortOperation??=budget?budget.stop("cancelled"):conversation.abort(ctx);
    void abortOperation.catch(()=>{ /* propagated by wait/close */ });
  };
  try {
    // Check the native admission before preparation (which can call a model)
    // or budget/scope reconstruction. No other driver can submit while this
    // session owns the lock. Never infer absence from a failed lookup.
    const original = options.approval === "resume"
      ? await conversation.commit(tx => tx.submissionByRequest(conversation.id, input.runId), ctx)
      : undefined;
    if (options.approval === "resume" && !original) throw new DurableNotAdmittedError();
    if (options.approval === "start" && signal.aborted) throw new Error("Run cancelled before admission.");
    const entries = (await conversation.context(ctx)).entries;
    if(budget)await budget.attach(session.harness,conversation,ctx,options.approval==="resume");
    else if(await session.harness.snapshot(DurableBudgetDoc,ctx))throw Error("Durable budget binding missing on resume.");
    const persistedBudget=await budget?.state();
    // A terminal native receipt needs no capability or Skill reconstruction
    // when its owned task tree is already idle. It survives app projection
    // failure or process death between native settlement and app settlement.
    const settledResume=Boolean(original&&(original.status==="done"||original.status==="unanswered")&&
      (await session.harness.inspect(ctx)).tasks.length===0);
    const terminalResume=settledResume||Boolean(options.approval==="resume"&&budget&&(
      recoverCancelled||persistedBudget?.stop||
      (persistedBudget?.deadlineAt!=null&&Date.now()>=persistedBudget.deadlineAt)));
    if(terminalResume){
      // Verify the immutable owner/request and native original submission
      // before cleanup. Do not prepare capabilities or install executable
      // extensions for an already stopped task.
      const manifest=entries.find(e=>e.kind===scopeKind)?.data as {requestHash?:string;maxTurns?:number;childModelHash?:string;skills?:boolean}|undefined;
      if(!manifest||manifest.requestHash!==requestHash||manifest.maxTurns!==options.maxTurns||
        manifest.childModelHash!==(options.child?createInvocationInputHash(binding.childModel!):undefined)||
        Boolean(manifest.skills)!==Boolean(options.skills))throw Error("Durable approval scope or request binding mismatch.");
      const handle=original&&await session.harness.submission(original.id,ctx);
      if(!handle)throw Error("Original Durable submission cannot be reopened.");
      submission=handle;
      await attachPublicEvents();
      if(!settledResume){
        if(recoverCancelled){cancelled=true;await budget!.stop("cancelled");}
        else await budget!.arm();
      }
    }else{
      Object.assign(state, await prepare(state, input.onExecutionNode));
      if (!state.toolExposure || state.errorMessage || state.pendingApproval || state.pendingToolCall) {
        throw new Error("Canonical capability preparation did not produce a fresh governed scope.");
      }
      if (isAgentRunCancellationRequested(input.runId, input.runControlLeaseId)) throw new Error("Run cancelled.");
      if (options.child && !binding.childModel) {
        throw new Error("Child candidate requires an explicit agentTask binding.");
      }
      if(options.skills&&!options.child)throw Error("Skill candidate requires native Child.");
      const selected=options.skills?preparedSkillContext(state)?.primary:undefined;
      if(options.skills&&hasPreparedSkillFlow(state))throw Error("Stateful Skill Flow is not migrated.");
      const skillBinding=selected?await resolveDurableSkill(state,selected.id):undefined;
      // Preserve the specialist boundary: Main retains the parent authority
      // projection for delegation but may not directly execute specialist tools.
      const parentAllows=selected?(name:string)=>name==="delegate_task":undefined;
      const discovery=options.skills?await durableSkillDiscovery(state):"";
      const sections=discovery?[section("skills",()=>discovery)]:undefined;
      const delegation = options.child && binding.childModel ? createDurableDelegation({
        parent: state, registry, model: binding.childModel, maxTurns: options.maxTurns, durableApproval: Boolean(options.approval), skills:options.skills,budget,
      }) : undefined;
      const governance = createDurableGovernance(state, input.onExecutionNode, Boolean(options.approval), undefined, registry,
        { delegation: delegation?.tool,parentAllows,sections,budget });

    activeGovernance=governance;
    if (options.approval === "resume") {
      const manifest = entries.find(e => e.kind === scopeKind)?.data as unknown as
        { requestHash:string; maxTurns:number; eligible:string[]; offered:string[]; visible:string[]; childModelHash?:string; skills?:boolean; skillHash?:string } | undefined;
      if (!manifest || manifest.requestHash !== requestHash || manifest.maxTurns !== options.maxTurns ||
          manifest.childModelHash !== (options.child ? createInvocationInputHash(binding.childModel!) : undefined) ||
          Boolean(manifest.skills)!==Boolean(options.skills)||manifest.skillHash!==skillBinding?.hash)
        throw new Error("Durable approval scope or request binding mismatch.");
      const view = state.toolExposure;
      const eligible = (view.eligibleTools ?? []).filter(id => manifest.eligible.includes(id));
      const meta = view.toolMeta.filter(m => eligible.includes(m.toolId) && manifest.visible.includes(m.toolId));
      const disclosed = new Set(manifest.offered);
      let beforeLatestBatch = new Set(disclosed);
      for (const entry of entries) for (const message of entry.model ?? []) {
        if (message.role === "assistant" && message.content.some(c => c.type === "toolCall")) beforeLatestBatch = new Set(disclosed);
        if (message.role === "toolResult") {
          const d = message.details as {status?:string;toolId?:string} | undefined;
          if (d?.status === "disclosed" && d.toolId) disclosed.add(d.toolId);
        }
      }
      const inspection = await session.harness.inspect(ctx);
      const activeToolBatch = inspection.tasks.some(t => t.record.kind === "pi.tool" && t.record.conversationId === conversation.id);
      state.toolExposure = {
        ...view, eligibleTools: eligible, exposedTools: [...disclosed].filter(id => meta.some(m => m.toolId === id)),
        toolMeta: meta.map(m => {
          const d = getToolImplementation(m.toolId)?.definition;
          return {...m, inputSchema: disclosed.has(m.toolId) ? d?.inputSchemaByExposure?.agent_intent ?? d?.inputSchema : undefined};
        }),
      };
      activeGovernance = createDurableGovernance(state, input.onExecutionNode, true,
        activeToolBatch ? [...beforeLatestBatch] : [...disclosed], governance.registry,{delegation:delegation?.tool,parentAllows,sections,budget});
      // The original registry belongs to the open Harness. Install the
      // reconstructed projection before enabling scheduling.
      governance.registry.install(activeGovernance.extension);
      if (entries.some(isUncertainToolResult)) activeGovernance.stop();
      if(delegation)await delegation.restore(session.harness,conversation.id,ctx);
      if (!original) throw new Error("Original Durable submission is missing.");
      const handle = await session.harness.submission(original.id, ctx);
      if (!handle) throw new Error("Original Durable submission cannot be reopened.");
      submission = handle;
      await attachPublicEvents();
    } else {
    if (entries.length) throw new Error("Cannot start an existing Durable submission.");
    await attachPublicEvents();
    await conversation.configure({
      extensions: [governance.extension],
      instructions: projected.systemPrompt,
      maxTurns: options.maxTurns,
      compaction: { enabled: false },
    }, ctx);
    if (options.approval) {
      const view = state.toolExposure;
      await (await conversation.submit({type:"write",entry:{kind:scopeKind,data:{
        requestHash, maxTurns:options.maxTurns, eligible:view.eligibleTools ?? [],
        offered:view.exposedTools, visible:view.toolMeta.map(m => m.toolId),
        ...(options.child?{childModelHash:createInvocationInputHash(binding.childModel!)}:{}),
        ...(options.skills?{skills:true,...(skillBinding?{skillHash:skillBinding.hash}:{})}:{}),
      } as JsonValue}},ctx)).wait(ctx);
    }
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
    if (signal.aborted) throw new Error("Run cancelled.");
    submission = await conversation.submit({ type: "input", requestId: input.runId, content: projected.prompt, whenBusy: "reject" }, ctx);
    }
    await budget?.arm();
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    const wait = async () => {
    const settlement = await submission.wait(ctx);
    await conversation.waitForIdle(ctx);
    budget?.clearTimer();
    await abortOperation;
    await budget?.settle();
    const budgetState=await budget?.state();
    const entries = (await conversation.context(ctx)).entries;
    const answerEntry = settlement.status === "done" && settlement.type !== "write" ? entries.find(entry => entry.id === settlement.answer) : undefined;
    const answer = answerEntry?.model?.flatMap(message => message.role === "assistant" ? message.content : [])
      .filter(block => block.type === "text").map(block => block.text).join("\n") ?? "";
    const accounting=await nativeRunAccounting(session.harness,ctx,budgetState?.admissions.length);
    const uncertain=Boolean((options.approval||options.child)&&entries.some(isUncertainToolResult))||accounting.effectsUncertain;
    // Native ToolTask terminal receipts retain the tool's termination
    // decision even after the in-memory governance extension is gone.
    const nativeStopped=await session.harness.commit(async tx=>{
      let cursor:Cursor|undefined;
      do{
        const page=await tx.scanTasks({conversationId:conversation.id,kind:"pi.tool",status:"terminal"},128,cursor);
        if(page.items.some(task=>{
          if(task.state.status!=="terminal"||task.state.outcome.status!=="completed")return false;
          const result=task.state.outcome.result as {control?:{terminate?:boolean}}|null;
          return result?.control?.terminate===true;
        }))return true;
        cursor=page.next;
      }while(cursor!==undefined);
      return false;
    },ctx);
    const wasCancelled=budget?budgetState?.stop==="cancelled":settlement.status!=="done"&&(signal.aborted||cancelled);
    const outcome = {
      status: wasCancelled ? "cancelled" as const : budgetState?.stop ? "budget_exhausted" as const : uncertain || nativeStopped || activeGovernance?.stopped() ? "blocked" as const :
        settlement.status === "done" && answer.trim() ? "answered" as const : "unanswered" as const,
      answer: uncertain
        ? "Tool execution was interrupted; its external effects are uncertain. Reconcile before retrying." : answer,
      evidence: getEvidencePayload(state),
      entries,
      requests: budgetState?.admissions.length ?? accounting.committedResponses,
      budget:budgetState,accounting,effectsUncertain:uncertain,
      usage: await session.harness.usage(ctx),
      settlement,
      exposure: state.toolExposure,
      policyDecision: state.policyDecision,
    };
    publicEvents?.terminal({kind:"run_outcome",status:outcome.status,effectsUncertain:uncertain,...(outcome.status==="answered"&&answerEntry?{answerEntryId:answerEntry.id}:{})});
    return outcome;
    };
    return {
      conversationId: conversation.id, submissionId: submission.id,
      pending: async () => (await budget?.state())?.stop ? [] : listDurableApprovals(session.harness, owner, conversation.id, Boolean(options.child && options.approval)),
      decide: async (actor:number, request:DurableApprovalIdentity, allow:boolean) => {
        if (closed || cancelled || signal.aborted) return "not_pending" as const;
        if (actor !== owner.userId ||
            request.runId !== owner.runId || request.threadId !== owner.threadId)
          throw new Error("Approval owner identity mismatch.");
        if(budget&&!(await budget.permitsApproval()))return "not_pending" as const;
        return resolveDurableApproval(session.harness, actor, request, allow, conversation.id, Boolean(options.child && options.approval));
      },
      cancel: async () => { onAbort();await abortOperation;await budget?.settle(); },
      wait, close,
    };
  } catch (error) {
    // A failed preparation or submit acknowledgement is not itself proof
    // that the input was never admitted. Query while the driver lock is held.
    let absent = false;
    if(options.approval==="start"){
      try{absent=!(await conversation.commit(tx=>tx.submissionByRequest(conversation.id,input.runId),ctx));}
      catch{/* unknown native state retains the original failure */}
    }
    await close();
    if(absent)throw new DurableNotAdmittedError();
    throw error;
  }
}

export async function runPreparedDurableMain(
  ...args: Parameters<typeof openPreparedDurableMain>
) {
  const opened = await openPreparedDurableMain(...args);
  try { return await opened.wait(); }
  finally { await opened.close(); }
}

export function openConfiguredDurableApprovalMain(input:AgentGraphInput, options:CandidateOptions & {approval:"start"|"resume"}) {
  return openPreparedDurableMain(input,options,resolveDurableMainModel(options.child,agentRunStore.get(input.runId)?.runtimeInput?.params),prepareDurableContext);
}
