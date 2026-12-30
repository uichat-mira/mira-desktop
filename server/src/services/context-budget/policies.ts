import { planInputRoom } from "@/language-models/input-room.js";
import { localModelBudget } from "@/language-models/model-budget.js";
import type {
  ContextBudgetPolicy,
  ContextBudgetPolicyName,
} from "./types.js";

const resolveReservedOutputTokens = (
  params: Record<string, unknown> | undefined,
  fallback: number,
) =>
  typeof params?.maxTokens === "number" && params.maxTokens > 0
    ? Math.ceil(params.maxTokens)
    : fallback;

export const getContextBudgetPolicy = (input: {
  name: ContextBudgetPolicyName;
  model?: string;
  contextWindow?: number;
  params?: Record<string, unknown>;
}): ContextBudgetPolicy => {
  const capacity = {
    contextWindow: input.contextWindow ?? 0,
    maxTokens: resolveReservedOutputTokens(input.params, 0),
  };
  const { modelContextTokens } = localModelBudget(capacity);

  if (input.name === "task-chat") {
    return {
      name: input.name,
      modelContextTokens,
      reservedOutputTokens: resolveReservedOutputTokens(input.params, 512),
      prefaceMaxTokens: 800,
      instructionMaxTokens: 800,
      payloadMaxTokens: 0,
      historyMaxTokens: 1200,
    };
  }

  if (input.name === "plain-chat") {
    const { inputTokens } = planInputRoom(capacity);
    return {
      name: input.name,
      modelContextTokens,
      reservedOutputTokens: modelContextTokens - inputTokens,
      prefaceMaxTokens: inputTokens,
      instructionMaxTokens: inputTokens,
      payloadMaxTokens: 0,
      historyMaxTokens: inputTokens,
    };
  }

  if (input.name === "agent-generate") {
    const reservedOutputTokens = resolveReservedOutputTokens(input.params, 2048);
    const usableInputTokens = Math.max(
      modelContextTokens - reservedOutputTokens,
      0,
    );
    return {
      name: input.name,
      modelContextTokens,
      reservedOutputTokens,
      prefaceMaxTokens: Math.min(1600, Math.floor(usableInputTokens * 0.15)),
      instructionMaxTokens: Math.min(2400, Math.floor(usableInputTokens * 0.2)),
      payloadMaxTokens: Math.min(32_000, Math.floor(usableInputTokens * 0.5)),
      historyMaxTokens: Math.min(6000, Math.floor(usableInputTokens * 0.15)),
    };
  }

  return {
    name: input.name,
    modelContextTokens,
    reservedOutputTokens: resolveReservedOutputTokens(input.params, 1024),
    prefaceMaxTokens: 1200,
    instructionMaxTokens: 1200,
    payloadMaxTokens: 5000,
    historyMaxTokens: 2500,
  };
};
