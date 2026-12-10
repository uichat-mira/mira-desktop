import { get, put } from "../lib/request";

export const agentExecutionStrengths = ["low", "medium", "high"] as const;
export type AgentExecutionStrength = typeof agentExecutionStrengths[number];
export function isAgentExecutionStrength(value: unknown): value is AgentExecutionStrength {
  return agentExecutionStrengths.some(strength => strength === value);
}
export const AGENT_EXECUTION_SETTINGS_UPDATED = "mira:agent-execution-settings-updated";
export type AgentExecutionSettings = {strength: AgentExecutionStrength; legacyUnmapped: boolean};
export const getAgentExecutionSettings = () => get<AgentExecutionSettings>("/agent-execution-settings");
export async function setAgentExecutionSettings(strength: AgentExecutionStrength) {
  const result = await put<AgentExecutionSettings>("/agent-execution-settings", { strength });
  window.dispatchEvent(new Event(AGENT_EXECUTION_SETTINGS_UPDATED));
  return result;
}
