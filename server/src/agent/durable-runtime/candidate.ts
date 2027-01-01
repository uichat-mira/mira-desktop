import { instructionsStillAllowed } from "@/db/repositories/general-instructions";
import { readRoleGrant } from "@/db/role-lifecycle";
import { readPreferenceGrant } from "@/db/repositories/role-preferences";
import { badRequest } from "@/utils/route-errors";
import { prepareCloudTurn } from "./cloud-turn";
import { cloudModels } from "./cloud-models";
import { restrictMemoryTools } from "./memory-authority";
import type { AgentEffort, ModelEffort } from "@ui-chat-mira/core/agent-effort";
import type { Models } from "pi-ai-durable";
import { scheduledModels, type CurrentModel } from "./schedule-models";
import { createRegistry, ProviderDoc, type ModelRef } from "@earendil-works/pi-durable";
import { isSharedAudience, privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { discoverNativeSkills, verifySkillReads } from "./skill";
import { hasRetiredSkillDirective } from "./retired-skill-directive";
import { frozenNativeExecution } from "../execution-settings";
import { nativeRunAccounting } from "./accounting";
import { openPublicEvents, type DurablePublicSink } from "./public-events";
import { createDurableDelegation } from "./delegation";
import { createDurableHostContext, type DurableHostContext, type DurableHostRequest } from "./host-context";
import { agentRunStore } from "../run-store";
import { getAgentRunSignal, isAgentRunCancellationRequested } from "../run-control";
import { prepareDurableContext } from "./capability-projection";
import { readNativeAnswer } from "./native-answer";
import { messageText, type PrefaceShares } from "../configured-context-window";
import { trimHistoricalAttachmentsForProvider } from "@/services/chat-attachment-history";
import type { ProjectedInputs } from "@/language-models/context-receipt";
import { durableCompaction } from "./context-reserve";
import { historyUnits, messageCost } from "@/services/context-budget/allocation";
import { hasMemoryPreface, memoryModels, projectMemoryContext } from "./memory-models";
import { isOutputBudgetFailure } from "@/language-models/output-budget";
import { resolveDurableMainModel } from "./configured-model";
import { openDurableCandidate, readNativeEntries } from "./session";
import { DurableNotAdmittedError } from "./admission";
import { createDurableGovernance, isUncertainToolResult, nativeToolScopeFingerprints, projectScheduleExposure } from "./governance";
import { assertScheduleAuthority } from "@/schedules/authority";
import { listDurableApprovals, resolveDurableApproval, type ApprovalCheck, type DurableApprovalIdentity } from "./approval-gate";
import { createInvocationInputHash } from "../approval-fingerprint";
import { createTerminalDevRuntimeFacts } from "@/tools/terminal/dev-runtime-facts";
import type { JsonValue } from "@earendil-works/chord/json";

const revokedRoleMessage = "原任务的人格、相处设置或通用指令已不可用。请先核对已执行的操作，再继续未完成的任务。";
type Binding = ReturnType<typeof resolveDurableMainModel>;
type CandidateOptions = {
  storageRoot: string;
  maxTurns: number | null;
  autoCompaction?: boolean;
  approval?: "start" | "resume";
  child?: boolean;
  skills?: boolean;
  onPublicEvent?: DurablePublicSink;
  onLocalAnswer?: (delta: string | null) => void;
};

function configuredBinding(input: DurableHostRequest, options: CandidateOptions) {
  const request = options.approval ? agentRunStore.get(input.runId)?.runtimeInput : input;
  const resolve = (guard?: Binding["outputGuard"]) =>
    resolveDurableMainModel(input.userId, request?.scheduleSource ? false : options.child, request?.params, guard);
  const binding = resolve();
  // Credentials are refreshed on every scheduled dispatch. The model's
  // provider fingerprint is rechecked before using this run's numeric plan.
  return request?.scheduleSource ? { ...binding, resolveCurrent: () => resolve(binding.outputGuard) } : binding;
}

export async function runConfiguredDurableMain(input: DurableHostRequest, options: CandidateOptions) {
  return runPreparedDurableMain(input, options, configuredBinding(input, options), prepareDurableContext);
}

/** Open the native execution owner. The injected preparation/model seams
 * let tests exercise the real Durable runtime without external providers. */
export async function openPreparedDurableMain(
  input: DurableHostRequest,
  options: CandidateOptions,
  binding: { models: Models; model: ModelRef; sourceModel: Binding["sourceModel"]; outputGuard?: Binding["outputGuard"]; childModel?: ModelRef;effort?:ModelEffort;childEffort?:ModelEffort;resolveCurrent?: CurrentModel },
  prepare: (state: DurableHostContext) => Promise<Partial<DurableHostContext>>,
) {
  const run = agentRunStore.get(input.runId);
  if (run?.runtimeInput?.nativeModelProvider && run.runtimeInput.nativeModelProvider !== binding.model.provider) throw Error("Durable candidate model binding changed.");
  const signal = getAgentRunSignal(input.runId, input.runControlLeaseId);
  const recoverCancelled=Boolean(options.approval==="resume"&&run?.status==="cancelled");
  if (!run?.runtimeInput || (run.status !== "running"&&!recoverCancelled) || run.threadId !== input.threadId || run.userId !== input.userId ||
      !input.runControlLeaseId || !signal || (signal.aborted && options.approval !== "start") ||
      ("checkpoint" in run.runtimeInput && Boolean(run.runtimeInput.checkpoint)) ||
      run.pendingApproval || run.pendingToolCall || run.approvedInvocations?.length ||
      ("pendingToolCall" in input && Boolean(input.pendingToolCall)) ||
      ("approvedInvocations" in input && Array.isArray(input.approvedInvocations) && input.approvedInvocations.length > 0) ||
      ("policyDecision" in input && Boolean(input.policyDecision))) {
    throw new Error("Durable candidate requires a fresh, owned running AgentRun without an approval boundary.");
  }
  // Freeze user configuration at admission; the runtime owns actual rounds
  // and compaction. Explicit test candidates may supply their own bound.
  const frozen = run.runtimeInput.nativeExecution === undefined ? undefined : frozenNativeExecution(run.runtimeInput.nativeExecution);
  if (frozen && (frozen.maxTurns !== options.maxTurns || frozen.autoCompaction !== (options.autoCompaction ?? true)))
    throw Error("Native execution policy does not match the frozen Run.");
  if (!Number.isSafeInteger(options.maxTurns) || options.maxTurns! < 1)
    throw Error("Invalid native turn bound.");
  // In the approval candidate the persisted AgentRun is the canonical request
  // owner, not caller-supplied workspace or messages on resume.
  const source = run.runtimeInput.scheduleSource;
  if ((source && !options.approval) || (input.scheduleSource && !source))
    throw Error("Scheduled execution requires a trusted native Run.");
  if (options.approval) input = { ...run.runtimeInput, runId: run.id, userId: run.userId, threadId: run.threadId,
    goal: run.goal, runControlLeaseId: input.runControlLeaseId };
  // A scheduled request is owned exclusively by the persisted Run. Never
  // inherit a conversation, attachments, channel, skill or delegation scope.
  if (source) {
    const message = run.runtimeInput.messages.at(-1);
    if (message?.role !== "user" || !message.content.trim()) throw Error("Scheduled instructions are missing.");
    options = { ...options, child: false, skills: false };
    input = {
      ...input, messages: [{ role: "user", content: message.content }],
      requestContextMessages: undefined, requestedToolGroupIds: undefined, channelAccess: undefined,
    };
  }
  const effective=(policy:ModelEffort|undefined,requested:AgentEffort|undefined):AgentEffort=>{
    if(requested!==undefined&&policy&&requested!==policy.defaultLevel&&!policy.levels.includes(requested))
      throw Error("Original native model effort is no longer supported.");
    return requested??policy?.defaultLevel??"off";
  };
  const mainEffort=effective(binding.effort,run.runtimeInput.nativeEffort?.main);
  const childEffort=effective(binding.childEffort,run.runtimeInput.nativeEffort?.child);
  const state: DurableHostContext = createDurableHostContext({
    ...input, memoryScope: source ? undefined : run.runtimeInput.memoryScope,
    persona: source ? undefined : run.runtimeInput.persona,
  });
  // The original grant survives a rename, update or thread switch. Never
  // look up a replacement from the current thread when resuming a Run.
  const role = source ? undefined : run.runtimeInput.roleBinding;
  const { persona, memoryScope: scope } = state;
  const hasRoleGrant = () => {
    if (role && (!role.grant || readRoleGrant(run.userId, role.roleId) !== role.grant)) return false;
    if (!persona) return true; // Legacy Runs and owner IM retain their original context.
    // A personal expression is independent of memory being switched on.
    // Check both the original audience and current ownership at dispatch.
    if (scope?.userId !== run.userId || scope.audience !== "desktop" ||
        scope.temporary || scope.child || scope.scheduled || scope.knowledgeBaseId ||
        run.runtimeInput?.knowledgeBaseId || run.runtimeInput?.channelAccess ||
        privateMemoryAudience(run.userId, run.threadId) !== "desktop") return false;
    if (persona.instructionRevision !== undefined &&
        !instructionsStillAllowed(run.userId, persona.instructionRevision)) return false;
    // An unbound desktop chat may carry only the owner's general instructions.
    if (!role) return persona.instructionRevision !== undefined &&
      persona.preferenceRevision === undefined && persona.preferenceGrant === undefined;
    return persona.preferenceGrant === undefined ||
      readPreferenceGrant(role.roleId, run.userId) === persona.preferenceGrant;
  };
  let roleRevoked = false;
  if (role || persona) state.roleCurrent = hasRoleGrant;
  // One run owns one Terminal environment fact source: Main and its delegated
  // Child share a single probe, and a new run probes again so installation,
  // workspace or PATH changes are visible without a separate cache service.
  const devRuntime = createTerminalDevRuntimeFacts();
  state.mainModelHint = binding.sourceModel.id;
  if (options.approval && !source) prepareCloudTurn(state);
  const registry = createRegistry();
  const { contextWindow } = binding.sourceModel;
  const latest = state.messages.at(-1);
  const { thread, account } = state.contextPreferences ?? { thread: {}, account: {} };
  state.toolResultRoom = () => binding.outputGuard?.toolResultRoom;
  state.consumeToolResult = binding.outputGuard?.consume;
  const compaction = durableCompaction(binding, options.autoCompaction ?? true, {
    recentTokens: historyUnits(trimHistoricalAttachmentsForProvider(state.messages).slice(0, -1)).find(turn =>
      turn.items[0]?.role === "user" && turn.items.at(-1)?.role === "assistant")?.cost,
    growthTokens: latest && messageCost(latest),
    preferAnswer: thread.preferAnswer ?? account.preferAnswer,
  });
  const session = await openDurableCandidate({
    storageRoot: options.storageRoot,
    owner: { userId: input.userId, runId: input.runId },
    model: binding.model, models: memoryModels(state, cloudModels(state, scheduledModels(state, binding.models, binding.resolveCurrent), options.onLocalAnswer)), registry,
    settings: { toolExecution: "sequential", compaction },
  });
  const { conversation, context: ctx } = session;
  let startQueued: (() => void) | undefined;
  let activeGovernance:ReturnType<typeof createDurableGovernance>|undefined;
  let submission: Awaited<ReturnType<typeof conversation.submit>>;
  const scopeKind = "mira.main.approval-scope.v2";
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
    startQueued?.();
    signal.removeEventListener("abort", onAbort);
    try{await abortOperation;}finally{await session.close();}
  };
  const onAbort = () => {
    cancelled=true;
    abortOperation??=conversation.abort(ctx);
    void abortOperation.catch(()=>{ /* propagated by wait/close */ });
  };
  if (role || persona) state.roleCurrent = () => {
    if (!roleRevoked && hasRoleGrant()) return true;
    roleRevoked = true;
    // Let Pi settle the original submission and preserve its tool receipts.
    onAbort();
    return false;
  };
  try {
    // Check the native admission before preparation (which can call a model)
    // or scope reconstruction. No other driver can submit while this
    // session owns the lock. Never infer absence from a failed lookup.
    const original = options.approval === "resume"
      ? await conversation.commit(tx => tx.submissionByRequest(conversation.id, input.runId), ctx)
      : undefined;
    if (options.approval === "resume" && !original) throw new DurableNotAdmittedError();
    if(options.approval==="resume"&&(await conversation.agent(ctx)).thinkingLevel!==mainEffort)throw Error("Native Main effort binding changed.");
    if (options.approval === "start" && signal.aborted) throw new Error("Run cancelled before admission.");
    const entries = await conversation.commit(tx => readNativeEntries(tx, conversation.id), ctx);
    const privatePreface = hasMemoryPreface(state);
    if (privatePreface || binding.outputGuard) {
      // Provider identity is conversation-scoped. Pi gives every Child and
      // fork its own identity even when Main and Child use the same model.
      const root = await session.harness.snapshot(ProviderDoc, conversation.id, ctx);
      if (root) {
        if (privatePreface) state.memoryPreface = { sessionId: root.sessionId };
        binding.outputGuard?.trackRoot(root.sessionId, thread.preferAnswer ?? account.preferAnswer);
      }
    }
    // A terminal native receipt needs no capability or Skill reconstruction
    // when its owned task tree is already idle. It survives app projection
    // failure or process death between native settlement and app settlement.
    const settledResume=Boolean(original&&(original.status==="done"||original.status==="unanswered")&&
      (await session.harness.inspect(ctx)).tasks.length===0);
    // A crash can occur after Pi aborts the work but before the host saves
    // the blocked projection. Do not reclassify an already completed answer.
    roleRevoked = !!original && !recoverCancelled &&
      (!settledResume || (original.status === "unanswered" && original.reason === "aborted")) &&
      !hasRoleGrant();
    const terminalResume=settledResume||recoverCancelled||roleRevoked;
    if(terminalResume){
      // Verify the immutable owner/request and native original submission
      // before cleanup. Do not prepare capabilities or install executable
      // extensions for an already stopped task.
      const manifest=entries.find(e=>e.kind===scopeKind)?.data as {requestHash?:string;maxTurns?:number|null;childModelHash?:string;skills?:boolean}|undefined;
      if(!manifest||manifest.requestHash!==requestHash||manifest.maxTurns!==options.maxTurns||
        manifest.childModelHash!==(options.child?createInvocationInputHash(binding.childModel!):undefined)||
        Boolean(manifest.skills)!==Boolean(options.skills))throw Error("Durable approval scope or request binding mismatch.");
      const handle=original&&await session.harness.submission(original.id,ctx);
      if(!handle)throw Error("Original Durable submission cannot be reopened.");
      submission=handle;
      await attachPublicEvents();
      if((recoverCancelled || roleRevoked) && !settledResume){onAbort();await abortOperation;}
    }else{
      if (source) {
        await assertScheduleAuthority(source, run.id, undefined, state.workspaceRoot);
        const { toolExposure } = await prepare(state);
        if (toolExposure) state.toolExposure = projectScheduleExposure(source, toolExposure);
      } else {
        Object.assign(state, await prepare(state));
      }
      if (!state.toolExposure) {
        throw new Error("Canonical capability preparation did not produce a fresh governed scope.");
      }
      state.toolExposure = restrictMemoryTools(state, state.toolExposure);
      if (isAgentRunCancellationRequested(input.runId, input.runControlLeaseId)) throw new Error("Run cancelled.");
      if (options.child && !binding.childModel) {
        throw new Error("Child candidate requires a configured Main model.");
      }
      if (hasRetiredSkillDirective(state.requestContextMessages)) throw Error("This skill flow has been retired.");
      const latest = state.messages.filter(m => m.requestContextScope !== "agent-execution").at(-1);
      const query = latest?.role === "user" ? messageText(latest) : "";
      const discover = (eligible: readonly string[]) => discoverNativeSkills(query, eligible, isSharedAudience(state.channelAccess));
      let catalog: Awaited<ReturnType<typeof discoverNativeSkills>> | undefined;
      let originalOffered:string[]|undefined;
      let fingerprints:Record<string,string>|undefined;
      if(options.approval==="resume"){
        const manifest=entries.find(e=>e.kind===scopeKind)?.data as unknown as
          {requestHash:string;maxTurns:number|null;eligible:string[];offered:string[];visible:string[];fingerprints:Record<string,string>;childModelHash?:string;skills?:boolean;skillHash?:string;prefaceBudget?:number;prefaceShares?:PrefaceShares;allocation?:ProjectedInputs}|undefined;
        // Bind package bytes to the original offer. Connector readiness can
        // change across restarts without changing a single installed skill.
        if (!manifest || !Array.isArray(manifest.eligible)) throw Error("Durable approval scope or request binding mismatch.");
        const originalCatalog = options.skills ? await discover(manifest.eligible) : undefined;
        if(manifest.requestHash!==requestHash||manifest.maxTurns!==options.maxTurns||
          manifest.childModelHash!==(options.child?createInvocationInputHash(binding.childModel!):undefined)||
          Boolean(manifest.skills)!==Boolean(options.skills)||manifest.skillHash!==originalCatalog?.hash||!manifest.fingerprints)
          throw Error("Durable approval scope or request binding mismatch.");
        if (manifest.allocation) binding.outputGuard?.setPlan(manifest.allocation);
        if (state.memoryPreface) {
          state.memoryPreface.budget = manifest.prefaceBudget;
          state.memoryPreface.shares = manifest.prefaceShares;
        }
        await verifySkillReads(originalCatalog,entries);
        const view=state.toolExposure;
        const current=nativeToolScopeFingerprints(state);
        fingerprints=manifest.fingerprints;
        const eligible=(view.eligibleTools??[]).filter(id=>manifest.eligible.includes(id)&&!!fingerprints![id]&&current[id]===fingerprints![id]);
        const meta=view.toolMeta.filter(m=>eligible.includes(m.toolId)&&manifest.visible.includes(m.toolId));
        originalOffered=manifest.offered;
        state.toolExposure={...view,eligibleTools:eligible,exposedTools:originalOffered.filter(id=>eligible.includes(id)),toolMeta:meta};
        if (originalCatalog) {
          // Recompute disclosure only for the intersection of original and
          // currently authorized tools. Never re-enable a missing capability.
          catalog = eligible.length === manifest.eligible.length ? originalCatalog : await discover(eligible);
          for (const [name,binding] of catalog.scope) {
            const originalBinding = originalCatalog.scope.get(name);
            if (!originalBinding || createInvocationInputHash({binding}) !== createInvocationInputHash({binding:originalBinding}))
              throw Error("Durable Skill binding changed.");
          }
        }
      } else if (options.skills) {
        catalog = await discover(state.toolExposure.eligibleTools ?? []);
      }
      if (catalog?.instructions && !state.toolExposure.eligibleTools?.includes("read")) throw Error("Explicit Skill requires read access.");
      const delegation=options.child&&binding.childModel?createDurableDelegation({
        parent:state,registry,model:binding.childModel,thinkingLevel:childEffort,maxTurns:options.maxTurns,durableApproval:Boolean(options.approval),catalog,
        parentAllows:id=>activeGovernance?.allowed(id)===true,
        parentVision:binding.sourceModel.input.includes("image"),
        bindRoom: binding.outputGuard?.trackChild,
        childModel:binding.models.getModel(binding.childModel.provider,binding.childModel.modelId),
        devRuntime,
      }):undefined;
      startQueued = delegation?.startQueued;
      const governance=createDurableGovernance(state,Boolean(options.approval),originalOffered,registry,
        {delegation:delegation?.tool,afterDelegation:startQueued,queueOpenCode:delegation?.queueOpenCode,teamInstructions:delegation?.teamInstructions,catalog,contextWindow,fingerprints,vision:binding.sourceModel.input.includes("image"),devRuntime});
      activeGovernance=governance;
      if(options.approval==="resume"){
        if(delegation)await delegation.restore(session.harness,conversation.id,ctx);
      if (!original) throw new Error("Original Durable submission is missing.");
      const handle = await session.harness.submission(original.id, ctx);
      if (!handle) throw new Error("Original Durable submission cannot be reopened.");
      submission = handle;
      await attachPublicEvents();
    } else {
    if (entries.length) throw new Error("Cannot start an existing Durable submission.");
    const projected = projectMemoryContext(state, binding.sourceModel, catalog?.instructions);
    binding.outputGuard?.setPlan(projected.allocation);
    if (state.memoryPreface) {
      state.memoryPreface.budget = projected.prefaceBudget;
      state.memoryPreface.shares = projected.prefaceShares;
    }
    await attachPublicEvents();
    await conversation.configure({
      extensions: [governance.extension],
      instructions: projected.systemPrompt,
      maxTurns: options.maxTurns,
      thinkingLevel:mainEffort,
    }, ctx);
    if (options.approval) {
      const view = state.toolExposure;
      await (await conversation.submit({type:"write",entry:{kind:scopeKind,data:{
        requestHash, allocation: projected.allocation, maxTurns:options.maxTurns, eligible:view.eligibleTools ?? [],
        ...(state.memoryPreface ? { prefaceBudget: projected.prefaceBudget, prefaceShares: projected.prefaceShares } : {}),
        offered:governance.initialOffered, visible:view.toolMeta.map(m => m.toolId),fingerprints:governance.fingerprints,
        ...(options.child?{childModelHash:createInvocationInputHash(binding.childModel!)}:{}),
        ...(options.skills?{skills:true,skillHash:catalog?.hash}:{}),
      } as JsonValue}},ctx)).wait(ctx);
    }
    // Prior user/assistant text is passive native context, not additional model calls.
    for (const message of projected.history) {
      if (message.role !== "assistant" && message.role !== "user") throw new Error("Unsupported historical role.");
      await (await conversation.submit({ type: "write", entry: { kind: "mira.history", model: [message] } }, ctx)).wait(ctx);
    }
    if (signal.aborted) throw new Error("Run cancelled.");
    submission = await conversation.submit({ type: "input", requestId: input.runId, content: projected.prompt, whenBusy: "reject" }, ctx);
    }
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    const wait = async () => {
    const settlement = await submission.wait(ctx);
    await conversation.waitForIdle(ctx);
    await abortOperation;
    const entries = await conversation.commit(tx => readNativeEntries(tx, conversation.id), ctx);
    const answerEntry = settlement.status === "done" && settlement.type !== "write" ? entries.find(entry => entry.id === settlement.answer) : undefined;
    const {text: answer, outputLimited} = readNativeAnswer(answerEntry);
    const accounting=await nativeRunAccounting(session.harness,ctx);
    const uncertain=entries.some(isUncertainToolResult)||accounting.effectsUncertain;
    const wasCancelled=settlement.status==="unanswered"&&(signal.aborted||cancelled||recoverCancelled||settlement.reason==="aborted");
    const last = answerEntry?.model?.find(m => m.role === "assistant");
    const contextReceipt = !source && !state.channelAccess && !roleRevoked
      ? binding.outputGuard?.receipt(last?.role === "assistant" ? last.usage : undefined) : undefined;
    const budgetBlocked = !wasCancelled && !uncertain && isOutputBudgetFailure(settlement);
    const status = roleRevoked || budgetBlocked ? "blocked" as const : wasCancelled ? "cancelled" as const : uncertain ? "blocked" as const :
      settlement.status === "done" && !outputLimited && answer.trim() ? "answered" as const : "unanswered" as const;
    const reason = status === "unanswered" ? (outputLimited ? "output_limit" as const : settlement.status==="unanswered"&&settlement.reason==="turn_limit" ? "turn_limit" as const : undefined) : undefined;
    const outcome = {
      status,
      ...(reason ? {reason} : {}),
      ...(roleRevoked && { blockedReason: revokedRoleMessage }),
      ...(budgetBlocked && !roleRevoked && {
        blockedReason: (contextReceipt?.deficit ? `还差 ${contextReceipt.deficit} 个估算 token。` : "") +
          (contextReceipt?.reduction === "tools" ? "工具返回合计超出上限，请检查上下文分配中的工具返回上限。"
            : "本轮可用回答空间不足或输出设置冲突。请缩短内容，或检查模型窗口和输出设置。"),
      }),
      answer: uncertain&&!answer.trim()
        ? "Tool execution was interrupted; its external effects are uncertain. Reconcile before retrying." : answer,
      entries,
      accounting,effectsUncertain:uncertain,
      usage: await session.harness.usage(ctx),
      settlement,
      exposure: state.toolExposure,
    };
    const outputLimit = binding.outputGuard?.reply?.wire;
    const truncated = answerEntry?.model?.find(m => m.role === "assistant" && m.stopReason === "length");
    publicEvents?.terminal({kind:"run_outcome",status:outcome.status,effectsUncertain:uncertain,
      ...(contextReceipt && { contextReceipt }),
      ...(reason === "output_limit" && truncated?.role === "assistant" ? {
        outputTokens: truncated.usage.output, ...(outputLimit ? { outputLimit } : {}),
      } : {}),...(reason?{reason}:{}),...(outcome.status==="answered"&&answerEntry?{answerEntryId:answerEntry.id}:{})});
    return outcome;
    };
    return {
      conversationId: conversation.id, submissionId: submission.id,
      // Pi can remain busy after answering, while its afterRun tasks finish.
      // Check the original input inside the same commit as admission. Otherwise
      // a late steer at that boundary could start a second native run.
      steer: (requestId: string, content: string, current: () => boolean) =>
        conversation.commit(async tx => {
          const original = await tx.submissionByRequest(conversation.id, run.id);
          if (source || original?.status !== "placed" || original.id !== submission.id ||
              closed || cancelled || signal.aborted || !current()) return false;
          await conversation.admit(tx, {
            type: "input", requestId, content, whenBusy: "steer", whenIdle: "reject",
          });
          if (!current()) throw Error("Steering authority changed during admission");
          return true;
        }, ctx),
      trajectorySource: {harness:session.harness, context:ctx},
      pending: async () => (closed||cancelled||signal.aborted||recoverCancelled) ? [] : listDurableApprovals(session.harness, owner, conversation.id, Boolean(options.child && options.approval), state),
      decide: async (actor:number, request:DurableApprovalIdentity, allow:boolean,
        current?: ApprovalCheck) => {
        if (closed || cancelled || signal.aborted || recoverCancelled) return "not_pending" as const;
        if (actor !== owner.userId ||
            request.runId !== owner.runId || request.threadId !== owner.threadId)
          throw new Error("Approval owner identity mismatch.");
        if (allow && state.roleCurrent?.() === false) throw badRequest(revokedRoleMessage);
        if (source && allow && !activeGovernance?.allowed(request.toolId)) return "not_pending" as const;
        return resolveDurableApproval(session.harness, actor, request, allow, conversation.id, Boolean(options.child && options.approval),current);
      },
      cancel: async () => { onAbort();await abortOperation; },
      wait, close,
    };
  } catch (error) {
    // A failed preparation or submit acknowledgement is not itself proof
    // that the input was never admitted. Query while the driver lock is held.
    let absent = false;
    if(options.approval==="start"){
      try {
        const submission = await conversation.commit(
          tx => tx.submissionByRequest(conversation.id, input.runId), ctx,
        );
        absent = !submission;
      }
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

export function openConfiguredDurableApprovalMain(input:DurableHostRequest, options:CandidateOptions & {approval:"start"|"resume"}) {
  const runtimeInput=agentRunStore.get(input.runId)?.runtimeInput;
  const native=frozenNativeExecution(runtimeInput?.nativeExecution);
  return openPreparedDurableMain(input,{...options,maxTurns:native.maxTurns,autoCompaction:native.autoCompaction},configuredBinding(input, options),prepareDurableContext);
}
