import { validateRequestBudget, type RequestBudgetPolicy } from "./policy";

// G09-C fixed reference policy until G09-D owns product configuration.
// Persist its value at Run admission; never re-read this default on recovery.
export const HOST_REQUEST_BUDGET = Object.freeze({
  version: 1 as const,
  policy: Object.freeze({ softRequests: 200, reportAt: 300, graceRequests: 5 }),
});

export function frozenRequestBudget(value: unknown): RequestBudgetPolicy {
  const snapshot = value as { version?: unknown; policy?: RequestBudgetPolicy } | null;
  if (snapshot?.version !== 1 || !snapshot.policy)
    throw Error("Missing supported frozen request budget.");
  validateRequestBudget(snapshot.policy);
  return { ...snapshot.policy };
}
