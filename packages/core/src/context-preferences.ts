import type { EffectiveModel } from "./language-models";

export const CONTEXT_SECTIONS = ["history", "persona", "memory", "background", "tools"] as const;
export type ContextSection = typeof CONTEXT_SECTIONS[number];

export interface ContextSectionPreference {
  priority?: "low" | "normal" | "high";
  maxTokens?: number;
  percent?: number;
}

export type ContextPreferences = Partial<Record<Exclude<ContextSection, "tools">, ContextSectionPreference>> & {
  // Tool results are measured together on the final payload, outside initial packing.
  tools?: Omit<ContextSectionPreference, "priority"> & { priority?: never };
  replyMaxTokens?: number;
  preferAnswer?: boolean;
};

export interface ContextPreferenceLayers {
  account: ContextPreferences;
  thread: ContextPreferences;
}

export interface ContextSettings extends ContextPreferenceLayers {
  model: {
    scope: "account" | "thread";
    provider: string;
    name: string;
    contextWindow?: number;
    maxTokens?: number;
    sources: Pick<EffectiveModel["sources"], "contextWindow" | "maxTokens">;
  } | null;
  personaMaxTokens: number | null;
  roleMaxTokens?: number;
}

export class ContextWindowRequiredError extends Error {
  constructor() {
    super("A percentage cap requires a known context window. Set the model window or clear the percentage cap.");
  }
}

export function hasPercentageCap(settings: ContextPreferences) {
  return CONTEXT_SECTIONS.some(key => settings[key]?.percent !== undefined);
}

const weights = { low: 0.5, normal: 1, high: 2 };

function smaller(a?: number, b?: number) {
  return a === undefined ? b : b === undefined ? a : Math.min(a, b);
}

// The denominator is the unallocated space after all mandatory input and
// the answer reserve. A cap may round down to zero on a crowded request.
function tokenLimit(rule: ContextSectionPreference | undefined, flexibleTokens: number, knownWindow: boolean) {
  if (rule?.percent === undefined) return rule?.maxTokens;
  if (!knownWindow) throw new ContextWindowRequiredError();
  // Keep intermediate integers safe even for a window near MAX_SAFE_INTEGER.
  const hundreds = Math.floor(flexibleTokens / 100);
  return hundreds * rule.percent + Math.floor((flexibleTokens % 100) * rule.percent / 100);
}

export function resolveContextPreferences(
  { account, thread }: ContextPreferenceLayers,
  flexibleTokens: number,
  knownWindow: boolean,
) {
  const sections = {} as Record<ContextSection, { weight: number; limit?: number }>;
  for (const key of CONTEXT_SECTIONS) {
    const priority = thread[key]?.priority ?? account[key]?.priority ?? "normal";
    const limit = smaller(tokenLimit(account[key], flexibleTokens, knownWindow), tokenLimit(thread[key], flexibleTokens, knownWindow));
    sections[key] = { weight: weights[priority], ...(limit !== undefined && { limit }) };
  }
  const replyMaxTokens = smaller(account.replyMaxTokens, thread.replyMaxTokens);
  return {
    ...sections,
    preferAnswer: thread.preferAnswer ?? account.preferAnswer ?? false,
    ...(replyMaxTokens !== undefined && { replyMaxTokens }),
  };
}
