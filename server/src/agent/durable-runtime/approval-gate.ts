import { defineSignal, SubmissionSettled, type Harness, type HookApi, type TaskId, type ConversationId, type ToolHookCall, type ToolExecutionApi, type Tx, type EntryId } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT as ctx, type Context } from "@earendil-works/chord/context";
import { obj, bool } from "@earendil-works/pi-schema";
import type { JsonValue } from "@earendil-works/chord/json";
import { getToolImplementation } from "@/harness/registry";
import { createHarnessEnvironmentSnapshot } from "@/harness/environment";
import { evaluateInvocationApproval } from "@/tools/core/permissions";
import { createInvocationInputHash } from "../approval-fingerprint";
import { createPendingToolInputHash } from "../nodes/tool-call-normalize";
import { normalizeAndFreezeToolCall, policyNode } from "../nodes";
import type { AgentNodeState, EmitAgentExecutionNode } from "../node-runtime";
import type { AgentApprovalRequest, PendingToolCall } from "../types";
import { agentRunStore } from "../run-store";
import { GENERIC_TASK_DELEGATE_TOOL_ID } from "../delegation/contract";
import { executeFrozenNativeAction } from "../native-loop/governed-action";

const approvalSignal = defineSignal({ name: "mira.main.approval", version: 1, schema: obj({ allow: bool() }) });
const memoName = "mira.main.frozen-approval.v1";
type Boundary = {
  userId: number; threadId: string; runId: string; taskId: TaskId; conversationId: ConversationId;
  nativeCallId: string; rawHash: string; definitionHash: string; workspaceRoot: string | null;
  frozen: PendingToolCall; approval: AgentApprovalRequest | null;
};
export type DurableApprovalIdentity = {
  userId: number; threadId: string; runId: string; taskId: TaskId; conversationId: ConversationId;
  nativeCallId: string; approvalId: string; frozenCallId: string; toolId: string; inputHash: string;
};
import { currentChujieProfileBinding } from "@/services/chujie-observation.service";
import { externalMcpBindingFingerprint } from "@/mcp/external";
const definitionHash = (name: string) => {
  const d = getToolImplementation(name)?.definition;
  const browser=name==="chujie_look"||name==="chujie_act";
  const binding=d?.source==="external"?externalMcpBindingFingerprint(name):browser?currentChujieProfileBinding():undefined;
  return d && ((d.source!=="external"&&!browser) || binding) && createInvocationInputHash({ id: d.id, source: d.source, domain: d.domain, capabilities: d.capabilities, inputSchema: d.inputSchema,...(binding?{binding}:{}) });
};
function freshState(state: AgentNodeState, frozen: PendingToolCall): AgentNodeState {
  return { ...state, pendingToolCall: frozen, pendingApproval: undefined, approvedInvocations: [], policyDecision: undefined, errorMessage: undefined };
}
function validBoundary(b: Boundary, state: AgentNodeState, call: {name:string; id:string; arguments:Record<string,unknown>}, api: {taskId:TaskId;conversationId:ConversationId}) {
  return b.userId === state.userId && b.runId === state.runId && b.threadId === state.threadId &&
    b.workspaceRoot === (state.workspaceRoot ?? null) && b.taskId === api.taskId && b.conversationId === api.conversationId &&
    b.nativeCallId === call.id && b.frozen.toolId === call.name && b.rawHash === createInvocationInputHash(call.arguments) &&
    b.definitionHash === definitionHash(call.name) &&
    b.frozen.inputHash === createPendingToolInputHash({toolId: b.frozen.toolId, args: b.frozen.args, source: b.frozen.source}) &&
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
async function policy(state: AgentNodeState, frozen: PendingToolCall, emit?: EmitAgentExecutionNode) {
  const s = freshState(state, frozen);
  Object.assign(s, await policyNode(s, emit));
  const tool = getToolImplementation(frozen.toolId);
  if (!tool || !["allow", "require_approval"].includes(s.policyDecision?.type ?? "") || s.errorMessage) return {deny:true, approval:null};
  const environment = state.workspaceRoot ? createHarnessEnvironmentSnapshot({workspace:{rootPath:state.workspaceRoot,source:"selected"}}) : undefined;
  const actual = evaluateInvocationApproval({definition:tool.definition,args:frozen.args,userId:state.userId,environment,inputHash:createInvocationInputHash(frozen.args)});
  if (actual.type === "deny") return {deny:true,approval:null};
  const approval = s.pendingApproval ?? (actual.type === "require_approval" ? {
    id:crypto.randomUUID(), runId:state.runId, stepId:"approval", toolId:frozen.toolId,toolCallId:frozen.id,
    input:frozen.args,inputHash:frozen.inputHash,reason:actual.reason ?? "Approval required",createdAt:new Date().toISOString()
  } : null);
  return {deny:false,approval};
}
export async function gateBeforeTool(state:AgentNodeState, call:ToolHookCall, api:HookApi, context:Context, emit?:EmitAgentExecutionNode) {
  let b = await api.memo<JsonValue>(memoName, context) as unknown as Boundary | undefined;
  if (!b) {
    const d = getToolImplementation(call.name)?.definition;
    if (!d) return {block:"Tool revoked."};
    // Freeze with current registered schema and capabilities, not stale risk metadata.
    const meta = state.toolExposure!.toolMeta.map(m => m.toolId === call.name ? {...m,inputSchema:d.inputSchemaByExposure?.agent_intent ?? d.inputSchema,capabilities:d.capabilities,domain:d.domain,source:d.source} : m);
    const local = {...state, toolExposure:{...state.toolExposure!,toolMeta:meta},nextAction:{type:"use_tool" as const,toolId:call.name,args:call.arguments,reason:"Native model requested this action."}};
    const patch = await normalizeAndFreezeToolCall(local,emit);
    const frozen = patch.pendingToolCall;
    if (!frozen || frozen.source !== "planner" || patch.errorMessage || patch.schemaReplanDiagnostics) return {block:"Canonical freeze rejected tool arguments."};
    const p = await policy(state,frozen,emit);
    if (p.deny) return {block:"Current policy denies this invocation."};
    const hash = definitionHash(call.name);
    if (!hash) return {block:"Tool revoked."};
    const candidate:Boundary = {userId:state.userId,threadId:state.threadId,runId:state.runId,taskId:api.taskId,conversationId:api.conversationId,nativeCallId:call.id,
      rawHash:createInvocationInputHash(call.arguments),definitionHash:hash,workspaceRoot:state.workspaceRoot??null,frozen,approval:p.approval};
    b = await api.memo(memoName,JSON.parse(JSON.stringify(candidate)) as JsonValue,context) as unknown as Boundary;
  }
  if (!validBoundary(b,state,call,api)) return {block:"Frozen approval boundary changed."};
  const p = await policy(state,b.frozen,emit);
  if (p.deny || (!b.approval && p.approval)) return {block:"Current policy no longer authorizes the invocation."};
  if (!b.approval) return undefined;
  const decision = await api.readSignal(approvalSignal,key(b),context);
  if (!decision) return {sleep:{signals:[approvalSignal.key(key(b))]}};
  return decision.kind === "value" && decision.value.allow ? undefined : {block:"Approval denied."};
}

export async function executeGatedTool(state:AgentNodeState, name:string,args:Record<string,unknown>,api:ToolExecutionApi,context:Context,emit?:EmitAgentExecutionNode) {
  const b = await api.memo<JsonValue>(memoName,context) as unknown as Boundary | undefined;
  const blocked = (text:string) => ({status:"blocked" as const,text,stop:true});
  if (!b || !validBoundary(b,state,{name,id:api.callId,arguments:args},api)) return blocked("Exact frozen invocation is unavailable.");
  const p = await policy(state,b.frozen,emit);
  if (p.deny || (!b.approval && p.approval)) return blocked("Policy changed before execution.");
  if (b.approval) {
    const d = await api.readSignal(approvalSignal,key(b),context);
    if (d?.kind !== "value" || !d.value.allow) return blocked("No exact approval.");
  }
  // The compatibility authorization exists only inside this invocation, never
  // in the AgentRun or another ToolTask. Native unsafe intent prevents replay.
  Object.assign(state,freshState(state,b.frozen));
  if(b.approval) state.approvedInvocations = [{approvalId:b.approval.id,approvedAt:new Date().toISOString(),toolId:b.frozen.toolId,inputHash:b.frozen.inputHash,input:b.frozen.args}];
  try { return await executeFrozenNativeAction(state,b.frozen,emit,"reject",context.abortSignal); }
  finally { state.approvedInvocations = []; }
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

export async function listDurableApprovals(harness:Harness, owner:{userId:number;runId:string;threadId:string}, conversationId:ConversationId, includeChild = false) {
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
    if (await belongsToApprovalScope(tx,conversationId,record.conversationId,includeChild)) pending.push({identity:identity(b),approval:b.approval});
  }
  return pending;
  },ctx);
}

/** Internal authenticated caller supplies actor separately from the requested
 * identity. No public raw-signal endpoint, no caller-chosen signal key. */
export async function resolveDurableApproval(harness:Harness, actorUserId:number, request:DurableApprovalIdentity, allow:boolean, conversationId:ConversationId, includeChild = false) {
  if (actorUserId !== request.userId || typeof allow !== "boolean" || (!includeChild && conversationId !== request.conversationId)) throw new Error("Approval identity mismatch.");
  const run = agentRunStore.get(request.runId);
  if (!run || run.userId !== actorUserId || run.threadId !== request.threadId || run.status !== "running")
    throw new Error("Approval owner mismatch.");
  const result = await harness.commit(async tx => {
    const record = await tx.task(request.taskId);
    const b = record?.memos?.[memoName] as unknown as Boundary | undefined;
    if (!record || record.kind !== "pi.tool" || !b?.approval || record.abortRequested ||
        record.state.status !== "sleeping" ||
        b.taskId !== record.id || b.conversationId !== record.conversationId ||
        createInvocationInputHash(identity(b)) !== createInvocationInputHash(request) ||
        !record.state.signals?.some(s => s.signal === approvalSignal.name && s.key === key(b))) return "not_pending" as const;
    if (!(await belongsToApprovalScope(tx,conversationId,record.conversationId,includeChild))) return "not_pending" as const;
    return tx.signal(record.id, approvalSignal, key(b), {allow});
  }, ctx);
  // Resume only after a validated signal has been durably admitted.
  if (result === "delivered") harness.resume();
  return result;
}
