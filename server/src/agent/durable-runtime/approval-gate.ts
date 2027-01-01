import { cloudTurn, cloudFingerprint, invokeCloudTool, isCloudTool } from "./cloud-turn";
import { defineSignal, SubmissionSettled, type Harness, type HookApi, type TaskId, type ConversationId, type ToolHookCall, type ToolExecutionApi, type Tx, type EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT as ctx, type Context } from "@earendil-works/chord/context";
import { obj, bool } from "@earendil-works/pi-schema";
import type { JsonValue } from "@earendil-works/chord/json";
import { getToolImplementation } from "@/harness/registry";
import { createInvocationInputHash } from "../approval-fingerprint";
import type { DurableHostContext } from "./host-context";
import type { AgentApprovalRequest } from "../types";
import { agentRunStore } from "../run-store";
import { GENERIC_TASK_DELEGATE_TOOL_ID } from "../delegation/contract";
import { freezeNativeCall, nativeInvocationPolicy, invokeFrozenNativeCall, isScheduleRead, type FrozenNativeCall } from "./invocation";
import { assertScheduleAuthority } from "@/schedules/authority";

const approvalSignal = defineSignal({ name: "mira.main.approval", version: 1, schema: obj({ allow: bool() }) });
const memoName = "mira.main.frozen-approval.v1";
type Boundary = {
  userId: number; threadId: string; runId: string; taskId: TaskId; conversationId: ConversationId;
  nativeCallId: string; rawHash: string; definitionHash: string; workspaceRoot: string | null;
  frozen: FrozenNativeCall; approval: AgentApprovalRequest | null;
};
export type ApprovalCheck = (approval: AgentApprovalRequest) => boolean;
export type DurableApprovalIdentity = {
  userId: number; threadId: string; runId: string; taskId: TaskId; conversationId: ConversationId;
  nativeCallId: string; approvalId: string; frozenCallId: string; toolId: string; inputHash: string;
};
import { currentChujieProfileBinding } from "@/services/chujie-observation.service";
import { externalMcpBindingFingerprint } from "@/mcp/external";
const definitionHash = (name: string, state: DurableHostContext) => {
  if (isCloudTool(name)) return cloudFingerprint(state, name);
  const d = getToolImplementation(name)?.definition;
  const browser=name==="chujie_look"||name==="chujie_act";
  const binding=d?.source==="external"?externalMcpBindingFingerprint(name, state):browser?currentChujieProfileBinding():undefined;
  return d && ((d.source!=="external"&&!browser) || binding) && createInvocationInputHash({ id: d.id, source: d.source, domain: d.domain, capabilities: d.capabilities, inputSchema: d.inputSchema,...(binding?{binding}:{}) });
};
// Pi checkpoints only the generated call ID and hashes for an operation
// derived from private data. Resolve its input solely on the original driver.
function localInput(state: DurableHostContext, b: Boundary): Boundary {
  const input = cloudTurn(state)?.inputs.get(b.nativeCallId);
  if (!input || input.toolId !== b.frozen.toolId) return b;
  return { ...b, frozen: { ...b.frozen, args: input.args },
    approval: b.approval && { ...b.approval, input: input.args } };
}

function validBoundary(b: Boundary, state: DurableHostContext, call: {name:string; id:string; arguments:Record<string,unknown>}, api: {taskId:TaskId;conversationId:ConversationId}) {
  return b.userId === state.userId && b.runId === state.runId && b.threadId === state.threadId &&
    b.workspaceRoot === (state.workspaceRoot ?? null) && b.taskId === api.taskId && b.conversationId === api.conversationId &&
    b.nativeCallId === call.id && b.frozen.toolId === call.name && b.rawHash === createInvocationInputHash(call.arguments) &&
    b.definitionHash === definitionHash(call.name, state) &&
    b.frozen.source === "native" &&
    b.frozen.inputHash === createInvocationInputHash({toolId: b.frozen.toolId, args: b.frozen.args, source: b.frozen.source}) &&
    (!b.approval || (b.approval.runId === b.runId && b.approval.toolCallId === b.frozen.id && b.approval.toolId === b.frozen.toolId &&
      b.approval.inputHash === b.frozen.inputHash && !!b.approval.input &&
      createInvocationInputHash(b.approval.input) === createInvocationInputHash(b.frozen.args)));
}
function identity(b: Boundary): DurableApprovalIdentity {
  if (!b.approval) throw new Error("No approval boundary.");
  return {userId:b.userId, threadId:b.threadId, runId:b.runId, taskId:b.taskId, conversationId:b.conversationId,
    nativeCallId:b.nativeCallId, approvalId:b.approval.id, frozenCallId:b.frozen.id, toolId:b.frozen.toolId,inputHash:b.frozen.inputHash};
}
const key = (b: Boundary) => createInvocationInputHash(identity(b));
function policy(state:DurableHostContext,frozen:FrozenNativeCall) {
  const decision=nativeInvocationPolicy(state,frozen);
  const approval=decision.type==="require_approval"?{
    id:crypto.randomUUID(),runId:state.runId,stepId:"approval",toolId:frozen.toolId,toolCallId:frozen.id,
    input:frozen.args,inputHash:frozen.inputHash,reason:decision.reason,createdAt:new Date().toISOString(),
  }:null;
  return {deny:decision.type==="deny",approval};
}
export async function gateBeforeTool(state:DurableHostContext, call:ToolHookCall, api:HookApi, context:Context) {
  const source = state.scheduleSource;
  if (source) {
    // Check the literal path before the workspace normalizer can rewrite aliases.
    try {
      await assertScheduleAuthority(source, state.runId, { id: call.name, args: call.arguments }, state.workspaceRoot);
    } catch {
      return { block: "This invocation is outside the scheduled task's authorization." };
    }
  }
  let b = await api.memo<JsonValue>(memoName, context) as unknown as Boundary | undefined;
  if (!b) {
    let frozen:FrozenNativeCall;
    const input = cloudTurn(state)?.inputs.get(call.id);
    if (input && input.toolId !== call.name) return { block: "Private call changed." };
    try { frozen=freezeNativeCall(call.name,input?.args ?? call.arguments,state); }
    catch(error){return {block:input ? "Invalid service arguments." : error instanceof Error?error.message:String(error)};}
    const p=policy(state,frozen);
    if (p.deny) return {block:"Current policy denies this invocation."};
    const hash = definitionHash(call.name, state);
    if (!hash) return {block:"Tool revoked."};
    const candidate:Boundary = {userId:state.userId,threadId:state.threadId,runId:state.runId,taskId:api.taskId,conversationId:api.conversationId,nativeCallId:call.id,
      rawHash:createInvocationInputHash(call.arguments),definitionHash:hash,workspaceRoot:state.workspaceRoot??null,frozen,approval:p.approval};
    if (input) {
      candidate.frozen = { ...frozen, args: {} };
      if (candidate.approval) candidate.approval = { ...candidate.approval, input: {} };
    }
    b = await api.memo(memoName,JSON.parse(JSON.stringify(candidate)) as JsonValue,context) as unknown as Boundary;
  }
  b = localInput(state, b);
  if (!validBoundary(b,state,call,api)) return {block:"Frozen approval boundary changed."};
  if (source) {
    await assertScheduleAuthority(source, state.runId, { id: b.frozen.toolId, args: b.frozen.args }, state.workspaceRoot);
    if (!isScheduleRead(b.frozen.toolId)) return { block: "Scheduled read was revoked." };
  }
  const p = policy(state,b.frozen);
  if (p.deny || (!b.approval && p.approval)) return {block:"Current policy no longer authorizes the invocation."};
  if (!b.approval) return undefined;
  const decision = await api.readSignal(approvalSignal,key(b),context);
  if (!decision) return {sleep:{signals:[approvalSignal.key(key(b))]}};
  return decision.kind === "value" && decision.value.allow ? undefined : {block:"Approval denied."};
}

export async function executeGatedTool(state:DurableHostContext, name:string,args:Record<string,unknown>,api:ToolExecutionApi,context:Context) {
  const memo = await api.memo<JsonValue>(memoName,context) as unknown as Boundary | undefined;
  const b = memo && localInput(state, memo);
  const blocked = (text:string) => ({status:"blocked" as const,text});
  if (!b || !validBoundary(b,state,{name,id:api.callId,arguments:args},api)) return blocked("Exact frozen invocation is unavailable.");
  const p = policy(state,b.frozen);
  if (p.deny || (!b.approval && p.approval)) return blocked("Policy changed before execution.");
  if (b.approval) {
    const d = await api.readSignal(approvalSignal,key(b),context);
    if (d?.kind !== "value" || !d.value.allow) return blocked("No exact approval.");
  }
  // A disable can land while reading the persisted approval signal.
  if (state.roleCurrent?.() === false) return blocked("Role revoked before execution.");
  if (isCloudTool(name)) {
    if (!b.approval) return blocked("This operation needs explicit permission.");
    return invokeCloudTool(state, b.frozen, b.nativeCallId, context.abortSignal);
  }
  return invokeFrozenNativeCall(state,b.frozen,Boolean(b.approval),context.abortSignal);
}

/** Only the root or a live, directly owned native delegate_task child
 * belongs to this approval surface. Resolve ownership and task identity
 * in the same native transaction as admission of the approval signal. */
async function belongsToApprovalScope(tx:Tx, root:ConversationId, target:ConversationId, includeChild:boolean) {
  if (target === root) return true;
  if (!includeChild) return false;
  const child = await tx.conversation(target);
  if (!child || child.parent || child.owner?.conversationId !== root) return false;
  const owner = await tx.task(child.owner.taskId);
  if (!owner || owner.conversationId !== root || owner.kind !== "pi.tool" || owner.abortRequested ||
      owner.state.status !== "sleeping" ||
      (owner.state.checkpoint as {phase?:string}).phase !== "parked" ||
      !owner.state.signals?.some(s=>s.signal===SubmissionSettled.name && s.key==="answered")) return false;
  const input = owner.input as {kind?:string;assistant?:EntryId;callId?:string} | null;
  if (input?.kind !== "model" || !input.assistant || !input.callId) return false;
  const entry = await tx.entry(input.assistant);
  if (entry?.conversationId !== root || !entry.model?.some(m => m.role === "assistant" &&
      m.content.some(b => b.type === "toolCall" && b.id === input.callId && b.name === GENERIC_TASK_DELEGATE_TOOL_ID))) return false;
  const submission = await tx.submissionByRequest(target, "delegate:"+owner.id);
  return submission?.type === "input" && (submission.status === "placed" || submission.status === "queued") &&
    submission.notify?.taskId === owner.id && submission.notify.key === "answered";
}

export async function listDurableApprovals(harness:Harness, owner:{userId:number;runId:string;threadId:string}, conversationId:ConversationId, includeChild = false, state?: DurableHostContext) {
  const run = agentRunStore.get(owner.runId);
  if (!run || run.userId !== owner.userId || run.threadId !== owner.threadId || run.status !== "running") throw new Error("Approval owner mismatch.");
  const {tasks} = await harness.inspect(ctx);
  return harness.commit(async tx => {
  const pending = [];
  for (const {record: observed} of tasks) {
    const record = await tx.task(observed.id);
    if (!record || record.kind !== "pi.tool") continue;
    const b = record.memos?.[memoName] as unknown as Boundary | undefined;
    if (!b?.approval || record.abortRequested || record.state.status !== "sleeping" ||
        b.taskId !== record.id || b.conversationId !== record.conversationId || b.userId !== owner.userId || b.runId !== owner.runId || b.threadId !== owner.threadId ||
        !record.state.signals?.some(s=>s.signal===approvalSignal.name && s.key===key(b))) continue;
    if (await belongsToApprovalScope(tx,conversationId,record.conversationId,includeChild)) pending.push({identity:identity(b),approval:state ? localInput(state, b).approval! : b.approval});
  }
  return pending;
  },ctx);
}

/** Internal authenticated caller supplies actor separately from the requested
 * identity. No public raw-signal endpoint, no caller-chosen signal key. */
export async function resolveDurableApproval(harness:Harness, actorUserId:number, request:DurableApprovalIdentity, allow:boolean, conversationId:ConversationId, includeChild = false,
  current?: ApprovalCheck) {
  if (actorUserId !== request.userId || typeof allow !== "boolean" || (!includeChild && conversationId !== request.conversationId)) throw new Error("Approval identity mismatch.");
  const run = agentRunStore.get(request.runId);
  if (!run || run.userId !== actorUserId || run.threadId !== request.threadId || run.status !== "running")
    throw new Error("Approval owner mismatch.");
  // Reconstruct only the scope fields the binding fingerprint needs from the
  // run that created this approval boundary.
  const approvalState = { ...(run as unknown as DurableHostContext), channelAccess: run.runtimeInput?.channelAccess };
  const result = await harness.commit(async tx => {
    const record = await tx.task(request.taskId);
    const b = record?.memos?.[memoName] as unknown as Boundary | undefined;
    if (!record || record.kind !== "pi.tool" || !b?.approval || record.abortRequested ||
        record.state.status !== "sleeping" ||
        b.taskId !== record.id || b.conversationId !== record.conversationId ||
        createInvocationInputHash(identity(b)) !== createInvocationInputHash(request) ||
        !record.state.signals?.some(s => s.signal === approvalSignal.name && s.key === key(b))) return "not_pending" as const;
    if (!(await belongsToApprovalScope(tx,conversationId,record.conversationId,includeChild))) return "not_pending" as const;
    // A remote grant can disappear while awaiting the native transaction.
    // Check the actual memo here, and roll back a revocation during signal admission.
    if (current && (b.approval.toolCallId !== b.frozen.id || b.approval.inputHash !== b.frozen.inputHash ||
        b.approval.toolId !== b.frozen.toolId || b.definitionHash !== definitionHash(b.frozen.toolId, approvalState) ||
        b.frozen.inputHash !== createInvocationInputHash({toolId:b.frozen.toolId,args:b.frozen.args,source:b.frozen.source}) ||
        !current(b.approval))) return "not_pending" as const;
    const source = run.runtimeInput?.scheduleSource;
    const checkGrant = async () => {
      if (!source || !allow) return;
      await assertScheduleAuthority(source, run.id, { id: b.frozen.toolId, args: b.frozen.args }, b.workspaceRoot);
      if (!isScheduleRead(b.frozen.toolId)) throw Error("Scheduled read was revoked.");
    };
    if (source && allow) await checkGrant();
    const delivered = await tx.signal(record.id, approvalSignal, key(b), {allow});
    if (source && allow) await checkGrant();
    if (current && !current(b.approval)) throw Error("Remote approval authority changed");
    return delivered;
  }, ctx);
  // Resume only after a validated signal has been durably admitted.
  if (result === "delivered") harness.resume();
  return result;
}
