import { validateRequestBudget, type RequestBudgetPolicy } from "./policy";

export const AGENT_EXECUTION_STRENGTHS = ["low", "medium", "high"] as const;
export type AgentExecutionStrength = typeof AGENT_EXECUTION_STRENGTHS[number];
export const DEFAULT_AGENT_EXECUTION_STRENGTH: AgentExecutionStrength = "medium";

// Calibration remains explicit and server-owned. All agents in a Run use
// the same policy, independently accounted. Existing snapshots never change.
const SOFT_REQUESTS = { low: 100, medium: 200, high: 400 } as const;
export function requestBudgetForStrength(strength: AgentExecutionStrength) {
  const softRequests = SOFT_REQUESTS[strength];
  const policy = { softRequests, reportAt: Math.ceil(softRequests * 1.5), graceRequests: 5 };
  validateRequestBudget(policy);
  return { version: 1 as const, policy };
}
export const HOST_REQUEST_BUDGET = requestBudgetForStrength(DEFAULT_AGENT_EXECUTION_STRENGTH);

export function frozenRequestBudget(value: unknown): RequestBudgetPolicy {
  const snapshot = value as { version?: unknown; policy?: RequestBudgetPolicy } | null;
  if (snapshot?.version !== 1 || !snapshot.policy)
    throw Error("Missing supported frozen request budget.");
  validateRequestBudget(snapshot.policy);
  return { ...snapshot.policy };
}
