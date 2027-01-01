import type { TrajectoryBinding, TrajectoryRow } from "@ui-chat-mira/core/trajectory";
import type { ChatMessage } from "@/shared/uchat/core";
import { readActivity, type ActivityAnchor } from "@/shared/uchat/ui/durableActivityPresentation";

export type TrajectoryTarget = TrajectoryBinding & {
  conversationId: number;
  rowId: string;
  order: number;
  activityConversationId: number;
  taskId: number;
  callId?: string;
  requestId: number;
};
export type ChatLocation = { messageId: string; activityId?: string; textId?: string };

export function messageBinding(message: ChatMessage): (TrajectoryBinding & {status: string}) | undefined {
  const agent = message.metadata?.agent as {runtime?: unknown; runId?: unknown; status?: unknown} | undefined;
  if (message.role !== "assistant" || agent?.runtime !== "durable" || typeof agent.runId !== "string" || !agent.runId) return;
  return {threadId: message.threadId, assistantMessageId: message.id, runId: agent.runId,
    status: typeof agent.status === "string" ? agent.status : "unknown"};
}

export function sameBinding(a: TrajectoryBinding, b: TrajectoryBinding) {
  return a.threadId === b.threadId && a.assistantMessageId === b.assistantMessageId && a.runId === b.runId;
}

export function activityTarget(message: ChatMessage, activity: ActivityAnchor): Omit<TrajectoryTarget, "requestId"> | undefined {
  const binding = messageBinding(message);
  if (!binding) return;
  const actual = message.parts.map(readActivity).find(item => item?.id === activity.id);
  if (!actual || actual.kind !== activity.kind || actual.conversationId !== activity.conversationId ||
      actual.taskId !== activity.taskId || actual.parentConversationId!==activity.parentConversationId || actual.parentTaskId!==activity.parentTaskId) return;
  if (actual.kind === "tool" && (activity.kind !== "tool" || actual.callId !== activity.callId)) return;
  const order = activity.kind === "child" ? activity.conversationId : activity.taskId;
  const conversationId = activity.kind === "child" ? activity.parentConversationId : activity.conversationId;
  if (!Number.isSafeInteger(order) || order <= 0 || conversationId === undefined ||
      !Number.isSafeInteger(conversationId) || conversationId <= 0 || activity.id !== activity.kind + ":" + order) return;
  return {threadId:binding.threadId, runId:binding.runId, assistantMessageId:binding.assistantMessageId,
    conversationId, rowId:activity.id, order, activityConversationId:activity.conversationId, taskId:activity.taskId,
    ...(activity.kind==="tool"?{callId:activity.callId}:{})};
}

export function matchesTarget(row:TrajectoryRow,target:TrajectoryTarget) {
  return row.id===target.rowId && row.order===target.order && row.conversationId===target.activityConversationId &&
    row.taskId===target.taskId && (row.kind==="tool"?row.callId===target.callId:
      row.kind==="child"&&target.callId===undefined&&row.parentConversationId===target.conversationId);
}

export function chatLocation(message: ChatMessage, binding: TrajectoryBinding, row: TrajectoryRow): ChatLocation | undefined {
  const actual = messageBinding(message);
  if (!actual || !sameBinding(actual,binding)) return;
  const items = message.parts.map(readActivity);
  const activity = items.find(item => {
    if (!item || item.conversationId !== row.conversationId) return false;
    if (row.kind === "child") return item.kind === "child" && item.id === row.id &&
      item.taskId === row.taskId && item.parentTaskId === row.parentTaskId && item.parentConversationId === row.parentConversationId;
    return (row.kind === "tool" || row.kind === "receipt") && item.kind === "tool" &&
      item.id === "tool:" + row.taskId && item.taskId === row.taskId && !!row.callId && item.callId === row.callId &&
      (row.kind==="tool"?row.id===item.id:item.entryId===undefined||row.entryId===item.entryId);
  });
  if (activity) return {messageId:message.id, activityId:activity.id};
  if (row.kind === "model") {
    const text = message.parts.find(part => part.type === "text" && part.id && row.chatTextIds?.includes(part.id));
    if (text?.type === "text" && text.id) return {messageId:message.id,textId:text.id};
  }
  return {messageId:message.id};
}
