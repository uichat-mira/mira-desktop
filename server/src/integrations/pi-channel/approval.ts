import { officeGrantMatches } from "../wecom-office/service";
import { approvalSummary, officePrefix } from "../wecom-office/operations";
import { officeGrantMatches as feishuOfficeGrantMatches } from "../feishu-office/service";
import { approvalSummary as feishuApprovalSummary, officePrefix as feishuOfficePrefix } from "../feishu-office/operations";
import { describeSend } from "./delivery-tools";
import { randomBytes } from "node:crypto";
import type { AgentApprovalRequest, AgentRun } from "@/agent/types";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { activeTrajectorySource, decideDurableChat, isDurableChatRun, readDurableChatRun } from "@/agent/durable-runtime/chat-transport";
import { nativeInvocationPolicy } from "@/agent/durable-runtime/invocation";
import { sanitizeModelText } from "@/agent/durable-runtime/model-text";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { getToolImplementation } from "@/harness/registry";
import { currentConversationRoot, remoteApprovalGrant, resolveBinding, type Binding } from "./bindings";
import { parseApplyPatch } from "@/tools/file-mutation/apply-patch-parser";
import { menuLifetimeMs, menuSession, option } from "./commands";
import type { ChannelResult } from "./host";
import type { inboundEvent } from "./inbox";

// Menu memory contains a reference, never arguments or an executable grant.
// Only the host can read the frozen request and commit its signal.
export type Decision = {
  runId: string; approvalId: string; fingerprint: string; grant: string;
  expires: number; code: string; allow: boolean;
};

function authority(user: number, binding: Binding, run: AgentRun, signal: AbortSignal) {
  const source = run.runtimeInput?.channelAccess;
  if (signal.aborted || run.userId !== user || run.threadId !== binding.threadId ||
      !isDurableChatRun(run) || binding.audience !== "owner" || binding.kind !== "direct" ||
      (source && (source.id !== binding.id || source.audience !== "owner")) ||
      resolveBinding(user,binding)?.id !== binding.id ||
      currentConversationRoot(user,binding.threadId,binding) !== run.runtimeInput?.workspaceRoot) return;
  return remoteApprovalGrant(user,binding);
}

function relativeTarget(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value === value.trim() &&
    !/(?:^(?:[/\\~]|[a-z]:)|(?:^|[/\\])\.\.(?:[/\\]|$))/i.test(value);
}

function localSummary(toolId: string, input: Record<string, unknown>) {
  const {path, destinationPath} = input;
  if (toolId === "generate_image") return "向已配置的生图服务发送提示词，生成一张图片，可能产生费用";
  if (toolId === "apply_patch" && typeof input.patchText === "string") {
    const {hunks} = parseApplyPatch(input.patchText);
    const changes: string[] = [];
    for (const hunk of hunks) {
      if (!relativeTarget(hunk.path)) return;
      if (hunk.type === "update" && hunk.movePath) {
        if (!relativeTarget(hunk.movePath)) return;
        changes.push("修改并移动 "+hunk.path+" → "+hunk.movePath);
      } else {
        const effect = {add:"新建",update:"修改",delete:"删除"}[hunk.type];
        changes.push(effect+" "+hunk.path);
      }
    }
    return changes.join("、");
  }
  if (!relativeTarget(path)) return;
  switch (toolId) {
    case "edit": return Array.isArray(input.edits) ? "修改 "+input.edits.length+" 处文本 · "+path : undefined;
    case "write": return (input.overwrite ? "写入并允许覆盖" : "新建文件")+" · "+path;
    case "move": return relativeTarget(destinationPath)
      ? (input.overwrite ? "移动并允许覆盖" : "移动")+" · "+path+" → "+destinationPath : undefined;
    case "delete": return (input.recursive ? "递归删除全部内容" : "删除")+" · "+path;
  }
}

// Show the complete target and effect or defer to Desktop. Never send raw
// arguments, commands, file contents, absolute paths or tool descriptions.
function describe(run: AgentRun, request: AgentApprovalRequest, binding: Binding) {
  try {
    const {toolId, input, inputHash, toolCallId} = request;
    const d = getToolImplementation(toolId)?.definition;
    if (!run.runtimeInput || !d || !input || !inputHash || !toolCallId || request.runId !== run.id ||
        toolId === "chujie_act" || inputHash !== createInvocationInputHash({toolId,args:input,source:"native"})) return;
    const policy = nativeInvocationPolicy({...run.runtimeInput,userId:run.userId,threadId:run.threadId,
      runId:run.id,goal:run.goal}, {id:toolCallId,toolId,args:input,inputHash,source:"native",createdAt:request.createdAt});
    if (policy.type !== "require_approval") return;
    let summary: string | undefined;
    if (d.source === "internal") {
      summary = toolId === "channel_send" ? describeSend(run,input) : localSummary(toolId,input);
    } else if (d.source === "external" && toolId.startsWith(officePrefix)) {
      if (!officeGrantMatches(run.userId,binding.id)) return;
      summary = approvalSummary(toolId.slice(officePrefix.length),input);
    } else if (d.source === "external" && toolId.startsWith(feishuOfficePrefix)) {
      if (!feishuOfficeGrantMatches(run.userId,binding.id)) return;
      summary = feishuApprovalSummary(toolId.slice(feishuOfficePrefix.length),input);
    } else if (d.source === "external") {
      const action = toolId.split(":tool:").at(-1);
      const connector = d.connector?.name ?? toolId.split(":")[1];
      if (!connector || !action) return;
      const target = input.target ?? input.recipient ?? input.id ?? input.name;
      if (target !== undefined && typeof target !== "number" &&
          (typeof target !== "string" || !/^[\p{L}\p{N}_.@-]+$/u.test(target))) return;
      if (target === undefined && Object.keys(input).length) return;
      const effect = d.mcpAnnotations?.readOnlyHint ? "读取外部数据" : "可能更改外部数据";
      summary = [connector,action,target,effect].filter(v=>v!==undefined).join(" · ");
    }
    if (!summary || Array.from(summary).length > 66 || /[\p{Cc}\p{Cf}<>]|(?:https?|file):\/\//iu.test(summary) ||
        sanitizeModelText(summary,true).text !== summary) return;
    return summary;
  } catch {
    // An unreadable policy or malformed projection is not remotely actionable.
    return;
  }
}

export function offerApproval(user: number, binding: Binding, run: AgentRun, signal: AbortSignal, menuId?: string) {
  const request = run.pendingApproval;
  if (run.status !== "waiting_approval" || !request) return;
  const grant = authority(user,binding,run,signal);
  if (!grant) return;
  const summary = describe(run,request,binding);
  if (!summary) return;
  const code = randomBytes(5).toString("hex");
  const ref = {runId:run.id,approvalId:request.id,grant,code,expires:Date.now()+menuLifetimeMs,
    fingerprint:createInvocationInputHash({...request,summary})};
  const session = menuSession(user,binding,signal);
  return session.show("审批 · "+code,summary+"\n仅此操作一次 · 10 分钟内有效",[
    option("status",{label:"批准一次",decision:{...ref,allow:true}}),
    option("status",{label:"拒绝",decision:{...ref,allow:false}}),
  ],menuId);
}

export async function submitDecision(user: number, binding: Binding, event: ReturnType<typeof inboundEvent>,
  signal: AbortSignal, decision: Decision): Promise<ChannelResult> {
  const {runId,approvalId,allow} = decision;
  const run = agentRunRepository.get(runId);
  const stale = "审批已处理或失效，请发送 /进度 查看原任务。";
  if (!run || run.userId !== user || run.threadId !== binding.threadId ||
      !event.record(binding,"deciding",runId)) return {outcome:"ignored"};
  function finish(outcome:"approved"|"rejected"|"stale"|"unavailable", text:string): ChannelResult {
    event.finish(outcome);
    return {outcome,runId,interaction:{text}};
  }
  const current = (request: AgentApprovalRequest) => {
    if (request.id !== approvalId || Date.now() >= decision.expires ||
        authority(user,binding,run,signal) !== decision.grant) return false;
    const summary = describe(run,request,binding);
    return !!summary && createInvocationInputHash({...request,summary}) === decision.fingerprint;
  };
  try {
    if (run.status !== "running" || authority(user,binding,run,signal) !== decision.grant) return finish("stale",stale);
    await decideDurableChat(run,user,approvalId,allow,undefined,current);
    return finish(allow ? "approved" : "rejected",
      (allow ? "已批准一次" : "已拒绝")+" · "+decision.code+"。发送 /进度 查状态，/历史 看回复。");
  } catch {
    // A competing desktop decision or lost acknowledgement must not retry
    // the action. Reconcile only this run and the original approval ID.
    try {
      const original = agentRunRepository.get(runId);
      if (!original || original.userId !== user || original.threadId !== binding.threadId ||
          (original.status === "running" && !activeTrajectorySource(original))) {
        return finish("unavailable","暂时无法核实原审批，请回桌面查看。");
      }
      const pending = original.status === "running" ? (await readDurableChatRun(original,user)).pendingApproval : undefined;
      if (pending?.id !== approvalId)
        return finish("stale","原审批已不再等待确认。发送 /进度 查状态，/历史 看回复。");
      if ((pending.toolId.startsWith(officePrefix) || pending.toolId.startsWith(feishuOfficePrefix)) && !current(pending))
        return finish("stale",stale);
    } catch {
      return finish("unavailable","暂时无法核实原审批，请回桌面查看。");
    }
    return finish("unavailable","原操作尚待确认，请发送 /进度 或回桌面查看。");
  }
}
