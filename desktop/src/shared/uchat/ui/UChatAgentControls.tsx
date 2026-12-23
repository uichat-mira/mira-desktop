"use client";

export type UChatAgentUIController = {
  running?: boolean;
  onApprove?: (runId: string, approvalId?: string) => void | Promise<void>;
  onReject?: (runId: string, approvalId?: string) => void | Promise<void>;
};

export function resolveUChatTypingLabel({
  controller,
  agentRunningLabel,
  assistantTypingLabel,
}: {
  controller?: UChatAgentUIController;
  agentRunningLabel: string;
  assistantTypingLabel: string;
}) {
  return controller?.running ? agentRunningLabel : assistantTypingLabel;
}
