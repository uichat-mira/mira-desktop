import { describe, expect, it } from "vitest";
import { HOST_REQUEST_BUDGET, frozenRequestBudget } from "./host-policy";

describe("frozenRequestBudget", () => {
  it("returns the policy from a supported snapshot", () => {
    expect(frozenRequestBudget(HOST_REQUEST_BUDGET)).toEqual(HOST_REQUEST_BUDGET.policy);
  });

  it("rejects missing and legacy snapshots", () => {
    expect(() => frozenRequestBudget(undefined)).toThrow(/Missing supported frozen request budget/);
    expect(() => frozenRequestBudget({ version: 0, policy: HOST_REQUEST_BUDGET.policy })).toThrow(/Missing supported frozen request budget/);
    expect(() => frozenRequestBudget({ version: 1 })).toThrow(/Missing supported frozen request budget/);
  });

  it("rejects an invalid frozen policy", () => {
    expect(() => frozenRequestBudget({ version: 1, policy: { softRequests: 0, reportAt: 1, graceRequests: 1 } }))
      .toThrow(/Invalid per-agent request budget/);
  });
});
