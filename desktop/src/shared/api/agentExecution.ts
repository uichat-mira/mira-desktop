import { get, put } from "../lib/request";

import { isAgentEffort, type AgentEffort, type ModelEffort } from "@ui-chat-mira/core/agent-effort";
export type AgentExecutionStrength=AgentEffort;
export const isAgentExecutionStrength=isAgentEffort;
export const AGENT_EXECUTION_SETTINGS_UPDATED = "mira:agent-execution-settings-updated";
export type AgentExecutionSettings = {strength: AgentExecutionStrength|null;autoCompaction:boolean;maxTurns:number;effort:ModelEffort};
export const getAgentExecutionSettings = () => get<AgentExecutionSettings>("/agent-execution-settings");
export async function updateAgentExecutionSettings(patch:Partial<Omit<AgentExecutionSettings,"effort">>) {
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
