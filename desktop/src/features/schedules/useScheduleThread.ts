import { useNavigate } from "react-router-dom";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import { activateExistingChatWorkbenchSession } from "@/features/chat/core/workbenchScope";
import { useChatRuntime } from "@/features/chat/core/runtime";
import { revealChatMessage } from "@/features/chat/core/message-focus";
import { messageBinding } from "@/features/trajectory/identity";
import type { ChatThread } from "@/shared/uchat/core";
import { readActivity } from "@/shared/uchat/ui/durableActivityPresentation";

type Target = {
  threadId: string;
  runId: string;
  assistantMessageId?: string | null;
  approvalId?: string | null;
  toolCallId?: string | null;
};

function resolve(thread: ChatThread | null, target: Target) {
  if (!thread || thread.id !== target.threadId) throw Error("Schedule thread unavailable");
  const message = thread.messages.find((item) =>
    target.assistantMessageId
      ? item.id === target.assistantMessageId
      : messageBinding(item)?.runId === target.runId,
  );
  if (!message) return;
  const binding = messageBinding(message);
  if (!binding || binding.runId !== target.runId || binding.threadId !== thread.id)
    throw Error("Schedule run unavailable");

  const { approvalId, toolCallId } = target;
  if (!approvalId) return { ...binding };
  const agent = message.metadata?.agent as { pendingApproval?: { id?: string } };
  if (binding.status !== "waiting_approval" || agent.pendingApproval?.id !== approvalId)
    throw Error("Schedule approval expired");
  const activity =
    toolCallId &&
    message.parts
      .map(readActivity)
      .find((item) => item?.kind === "tool" && item.status === "approval_wait" && item.callId === toolCallId);
  if (toolCallId && !activity) throw Error("Schedule call unavailable");
  return { ...binding, approvalId, ...(activity && { activityId: activity.id }) };
}

export function useScheduleThread() {
  const runtime = useChatRuntime();
  const workbench = useWorkbenchRuntime();
  const navigate = useNavigate();
  return async (target: Target, signal: AbortSignal) => {
    const { threadId } = target;
    signal.throwIfAborted();
    let thread = await runtime.refreshThread(threadId);
    signal.throwIfAborted();
    while (!resolve(thread, target)) {
      if (!thread.history?.olderCount || !(await runtime.loadOlderMessages(threadId)))
        throw Error("Schedule message unavailable");
      signal.throwIfAborted();
      const current = runtime.getThread(threadId);
      if (!current) throw Error("Schedule thread unavailable");
      thread = current;
    }
    const selected = await runtime.selectThread(threadId);
    signal.throwIfAborted();
    const focus = resolve(selected, target);
    if (!focus) throw Error("Schedule message unavailable");
    // Reveal the conversation in its own workspace, leaving the previous
    // thread's auxiliary surfaces and visibility intact.
    activateExistingChatWorkbenchSession(workbench, threadId);
    workbench.setAuxiliaryVisible(false);
    revealChatMessage(runtime, focus);
    await navigate("/chat");
  };
}
