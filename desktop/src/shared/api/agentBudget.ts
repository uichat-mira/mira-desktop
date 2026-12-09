import { get, put } from "@/shared/lib/request";
export type AgentBudgetSettings = { maxRequests: number; maxWallSeconds: number };
export type AgentBudgetSnapshot = { settings: AgentBudgetSettings; defaults: AgentBudgetSettings; limits: AgentBudgetSettings };
export const getAgentBudgetSettings = () => get<AgentBudgetSnapshot>("/agent-budget-settings");
export const updateAgentBudgetSettings = (settings: AgentBudgetSettings) => put<AgentBudgetSnapshot>("/agent-budget-settings", settings);
