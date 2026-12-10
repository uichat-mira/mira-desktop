/** Per-agent request policy. Configuration is explicit; no product defaults,
 * engine identities, timers, provider calls or lifecycle decisions here. */
export type RequestBudgetPolicy = Readonly<{
  softRequests: number;
  reportAt: number;
  graceRequests: number;
}>;

export type RequestBudgetPhase = "normal" | "remind" | "report" | "exhausted";

export function validateRequestBudget(policy: RequestBudgetPolicy): void {
  const { softRequests, reportAt, graceRequests } = policy;
  if (![softRequests, reportAt, graceRequests].every(Number.isSafeInteger) ||
      softRequests < 1 || reportAt <= softRequests || graceRequests < 1 ||
      !Number.isSafeInteger(reportAt + graceRequests)) {
    throw new RangeError("Invalid per-agent request budget.");
  }
}

/** Phase for the next request, based on already admitted requests.
 * Report requests consume the same ledger, not a resettable second quota. */
export function requestBudgetDecision(policy: RequestBudgetPolicy, used: number) {
  validateRequestBudget(policy);
  if (!Number.isSafeInteger(used) || used < 0) throw new RangeError("Invalid admitted request count.");
  const hardLimit = policy.reportAt + policy.graceRequests;
  const phase: RequestBudgetPhase = used >= hardLimit ? "exhausted"
    : used >= policy.reportAt ? "report"
    : used >= policy.softRequests ? "remind" : "normal";
  return { phase, used, remaining: Math.max(0, hardLimit - used), hardLimit };
}
