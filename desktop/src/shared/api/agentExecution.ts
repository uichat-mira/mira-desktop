import { get, put } from "../lib/request";

export const agentExecutionStrengths = ["low", "medium", "high"] as const;
export type AgentExecutionStrength = typeof agentExecutionStrengths[number];
export function isAgentExecutionStrength(value: unknown): value is AgentExecutionStrength {
  return agentExecutionStrengths.some(strength => strength === value);
}
export const AGENT_EXECUTION_SETTINGS_UPDATED = "mira:agent-execution-settings-updated";
export type AgentExecutionSettings = {strength: AgentExecutionStrength;autoCompaction:boolean;maxTurns:number};
export const getAgentExecutionSettings = () => get<AgentExecutionSettings>("/agent-execution-settings");
export async function setAgentExecutionSettings(strength: AgentExecutionStrength) {
  return updateAgentExecutionSettings({strength});
}
export async function updateAgentExecutionSettings(patch:Partial<AgentExecutionSettings>) {
  const result = await put<AgentExecutionSettings>("/agent-execution-settings", patch);
  window.dispatchEvent(new Event(AGENT_EXECUTION_SETTINGS_UPDATED));
  return result;
}

import type { ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
export const AGENT_APPROVAL_SETTINGS_UPDATED = "mira:agent-approval-settings-updated";
export const getAgentApprovalSettings = () => get<{threshold: ToolApprovalThreshold}>("/agent-approval-settings");
export async function setAgentApprovalSettings(threshold: ToolApprovalThreshold) {
  const result = await put<{threshold: ToolApprovalThreshold}>("/agent-approval-settings", { threshold });
  window.dispatchEvent(new Event(AGENT_APPROVAL_SETTINGS_UPDATED));
  return result;
}
