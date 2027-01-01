import type { ChatMessage } from "@/shared/uchat/core";
import { readActivity } from "@/shared/uchat/ui/durableActivityPresentation";
import { Button } from "@/shared/ui/Button";
import { useTranslation } from "react-i18next";
import { messageBinding } from "@/features/trajectory/identity";
import { openScheduleProposal, type ProposalTarget } from "@/features/schedules/proposal-events";

// Keep the original activity in its native position. Its follow-up action
// remains accessible even when UChat folds the completed turn's process.
export function ScheduleProposalOutput({ message }: { message: ChatMessage }) {
  const owner = messageBinding(message);
  if (!owner) return null;
  const proposals = new Map<number, ProposalTarget>();
  for (const part of message.parts) {
    const event = readActivity(part);
    if (
      event?.kind !== "tool" ||
      event.toolId !== "schedule_proposal" ||
      event.status !== "completed" ||
      event.parentConversationId !== undefined ||
      event.parentTaskId !== undefined ||
      event.taskId <= 0 ||
      event.id !== "tool:" + event.taskId ||
      !/^[a-f0-9]{64}$/.test(event.callId)
    ) continue;
    proposals.set(event.taskId, {
      threadId: owner.threadId,
      runId: owner.runId,
      taskId: event.taskId,
      callId: event.callId,
    });
  }
  return proposals.size ? <ProposalButtons targets={Array.from(proposals.values())} /> : null;
}

function ProposalButtons({ targets }: { targets: ProposalTarget[] }) {
  const { i18n } = useTranslation();
  const label = i18n.language?.startsWith("en") ? "View scheduled task" : "查看定时计划";
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {targets.map((target, index) => (
        <Button key={target.taskId} size="sm" onClick={() => openScheduleProposal(target)}>
          {label}{targets.length > 1 && " " + (index + 1)}
        </Button>
      ))}
    </div>
  );
}
