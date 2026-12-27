import type { Relation, RelationCase } from "./cases.ts";

export type Score = "pass" | "fail" | "unmeasured" | "na";
export type Evidence = Readonly<{ prefix?: string; required: readonly string[]; forbidden: readonly string[] }>;
type Observed = {
  admitted?: boolean;
  candidates?: readonly string[]; // IDs actually presented, after truncation
  decision?: { relation: Relation; targets: readonly string[] };
};

function compare(value: boolean): Score {
  return value ? "pass" : "fail";
}

// Independent stages: offline ranking can be measured even if the live gate
// blocked an example. A correct rank never supplies a missing model decision.
export function scoreCase(item: RelationCase, { admitted, candidates, decision }: Observed) {
  const admission = admitted === undefined ? "unmeasured" : compare(admitted === item.admit);
  const gateError = admission === "fail" ? (admitted ? "leak" : "miss") : undefined;
  const presented = new Set(candidates);
  const valid = candidates !== undefined && presented.size === candidates.length &&
    candidates.every(id => item.history.some(memory => memory.id === id));
  const covered = valid && item.targets.every(id => presented.has(id));
  const recall: Score = !item.targets.length ? "na"
    : candidates === undefined ? "unmeasured" : compare(covered);

  let judgment: Score;
  if (!item.admit) judgment = decision === undefined ? "na" : "fail";
  else if (decision === undefined || candidates === undefined) judgment = "unmeasured";
  else judgment = compare(covered && decision.relation === item.relation &&
    Array.isArray(decision.targets) && decision.targets.length === item.targets.length &&
    item.targets.every(id => decision.targets.includes(id)));
  return { admission, gateError, recall, judgment };
}

// Match only the captured field for the given stage. A missing capture is
// different from a captured empty field, including for exclusion-only rules.
export function scoreEvidence(expected: Evidence, actual?: string): Score {
  const { prefix, required, forbidden } = expected;
  if (actual === undefined || (!prefix && !required.length && !forbidden.length)) return "unmeasured";
  return compare((!prefix || actual.startsWith(prefix)) &&
    required.every(text => actual.includes(text)) &&
    forbidden.every(text => !actual.includes(text)));
}
