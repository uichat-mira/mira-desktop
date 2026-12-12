import { expect, test } from "vitest";
import { requestBudgetDecision, validateRequestBudget } from "./policy";

const policy = { softRequests: 200, reportAt: 300, graceRequests: 5 };
test.each([
  [0, "normal", 305],
  [199, "normal", 106],
  [200, "remind", 105],
  [299, "remind", 6],
  [300, "report", 5],
  [304, "report", 1],
  [305, "exhausted", 0],
  [306, "exhausted", 0],
])("phase before next admission at %s", (used, phase, remaining) => {
  expect(requestBudgetDecision(policy, used)).toEqual({ phase, used, remaining, hardLimit: 305 });
});

test.each([
  { softRequests: 0, reportAt: 3, graceRequests: 1 },
  { softRequests: 3, reportAt: 3, graceRequests: 1 },
  { softRequests: 1, reportAt: 3, graceRequests: 0 },
  { softRequests: 1.5, reportAt: 3, graceRequests: 1 },
  { softRequests: 1, reportAt: Number.MAX_SAFE_INTEGER, graceRequests: 1 },
])("reject invalid budget %j", (value) => {
  expect(() => validateRequestBudget(value)).toThrow(RangeError);
});

test.each([-1, 1.5, NaN, Infinity])("reject invalid counter %s", (used) => {
  expect(() => requestBudgetDecision(policy, used)).toThrow(RangeError);
});
