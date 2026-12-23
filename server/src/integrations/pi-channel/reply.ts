import type { InboundMessage } from "@ui-chat-mira/pi-channel";
import { attachDurableChat, isDurableChatRun, readDurableChatRun } from "@/agent/durable-runtime/chat-transport.js";
import { agentRunRepository } from "@/db/repositories/agent-run.repository.js";
import { finalAnswer } from "./delivery";
import type { ChannelResult, ReplyGuard } from "./host.js";

const approval = "这一步需要你回到桌面确认。";
const interrupted = "任务已中断，可发送 /恢复 继续原任务。";
const states = {
  running: "任务正在运行。", queued: "任务已排队。", waiting_approval: approval,
  waiting_user: "正在等你补充信息。", completed: "任务已完成。", cancelled: "任务已停止。",
  failed: "任务执行失败。", blocked: "任务受阻，请回桌面查看。",
};

function statusText(result: ChannelResult) {
  switch (result.outcome) {
    case "busy": return "当前线程还有任务在运行。可发送 /进度 或 /停止。";
    case "desktop_approval": return approval;
    case "idle": return "当前线程没有运行中的任务。";
    case "interrupted": return interrupted;
    case "steering": return "正在向原任务追加指令。";
    case "steered": return "已追加到原任务。";
    case "stale": return "原任务已结束或已切换，请重新查看进度。";
    case "conflict": return "桌面对话已更新，请确认后再发送。";
    case "attachment_forbidden": return "没有权限下载附件，未提交本次请求。";
    case "attachment_expired": return "附件已过期或已失效，请重新发送。";
    case "attachment_too_large": return "附件超过大小限制，未提交本次请求。";
    case "attachment_failed": return "附件下载或读取失败，请重新发送。";
    case "unsupported": return "指令或消息格式无效，请发送 /help 查看用法。";
    case "unavailable": return "暂时无法确认，请回桌面查看。";
    case "progress":
    case "settled":
      if (result.activity === "tool:running") return "正在执行工具。";
      if (result.activity === "generation:generating") return "正在生成回复。";
      return result.runStatus && states[result.runStatus];
    default: return undefined;
  }
}

// Observe the original Host run without browser authority. Never relay raw SSE,
// approval arguments, historical messages, file paths from metadata or thinking.
export async function channelReplyText(userId: number, result: ChannelResult, guard: ReplyGuard) {
  if (result.replayed || !guard.current()) return;
  if (result.interaction) return result.interaction.text;
  if (result.outcome !== "submitted" && result.outcome !== "recovered") return statusText(result);
  if (!result.runId) return;
  const run = agentRunRepository.get(result.runId);
  if (!run || run.userId !== userId || run.threadId !== guard.threadId || !isDurableChatRun(run)) return;
  const reader = attachDurableChat(run, userId, false);
  const detach = () => { reader.destroy(); };
  guard.signal.addEventListener("abort", detach, { once: true });
  try {
    for await (const chunk of reader) {
      if (guard.signal.aborted) return;
      if (String(chunk).includes("approval_wait") && guard.current()) {
        const current = await readDurableChatRun(run, userId);
        if (current.status === "waiting_approval" && guard.current()) {
          return guard.offerApproval?.(current) ?? approval;
        }
      }
    }
  } finally {
    guard.signal.removeEventListener("abort", detach);
    reader.destroy();
  }
  if (!guard.current()) return;
  const final = agentRunRepository.get(run.id);
  if (!final || final.userId !== userId || final.threadId !== guard.threadId) return;
  if (final.status === "running") return interrupted;
  if (final.status !== "completed" || !final.assistantMessageId) return states[final.status];
  return finalAnswer(final);
}

export function originalReply(message: InboundMessage, text: string) {
  return {
    deliveryId: "reply:" + message.eventId, replyTo: message.eventId, target: message.target, text,
  };
}
