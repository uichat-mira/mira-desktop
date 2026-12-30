import type { ContextReceipt } from "@ui-chat-mira/core/durable-events";
import type { TranscriptContext } from "pi-ai-durable";
import { estimateContextTokens, estimateMessageTokens, estimateTextTokens } from "pi-ai-durable/utils/estimate";
import type { ModelBudget } from "./model-budget";

export type ProjectedInputs = Pick<ContextReceipt,
  "current" | "persona" | "history" | "memory" | "background" | "omitted" | "flexible" | "answer" | "toolLimit">;

// Billed prefix usage may predate a re-rendered private receipt. Recount
// the authorized projection as a whole, never add the two estimates.
export function measureProjection(context: TranscriptContext, fields: Record<string, unknown>) {
  let projected = 0, nativeSchemas = 0, tools = 0;
  for (const message of context.messages) {
    const cost = estimateMessageTokens(message);
    projected += cost;
    if (message.role === "toolResult") tools += cost;
    if (message.role === "system" && message.toolsAdded?.length)
      nativeSchemas += estimateTextTokens(JSON.stringify(message.toolsAdded));
  }
  const schemas = Array.isArray(fields.tools) && fields.tools.length
    ? estimateTextTokens(JSON.stringify(fields.tools)) : 0;
  const input = Math.max(estimateContextTokens(context).tokens, projected + Math.max(0, schemas - nativeSchemas));
  return { input, tools, schemas };
}

export function contextReceipt(
  budget: ModelBudget, plan: ProjectedInputs,
  actual: { input: number; tools: number; schemas: number; thinking: number; wire?: number; deficit?: number },
  usage?: { input: number; output: number },
): ContextReceipt {
  const { input, tools, schemas, thinking, wire, deficit } = actual;
  const reduced = wire !== undefined && budget.maxTokens && wire < budget.maxTokens;
  const restricted = budget.requestedMaxTokens !== undefined && budget.requestedMaxTokens === budget.maxTokens;
  const { current, persona, history, memory, background, omitted, flexible, answer, toolLimit } = plan;
  const reduction = toolLimit !== undefined && tools > toolLimit ? "tools"
    : deficit || reduced ? "window" : omitted ? "unit" : restricted ? "limit"
    : wire === undefined && budget.maxTokens ? "protocol" : undefined;
  // Copy only known numeric fields, including when a run reopens from disk.
  return {
    window: budget.contextWindow, windowSource: budget.sources.contextWindow, outputSource: budget.sources.modelMaxTokens,
    current, persona, history, memory, background, omitted, flexible, answer, input, tools, schemas, thinking,
    ...(toolLimit !== undefined && { toolLimit }),
    ...(budget.modelMaxTokens && { modelMax: budget.modelMaxTokens }),
    ...(budget.requestedMaxTokens && { requested: budget.requestedMaxTokens }),
    ...(wire !== undefined && { wire }),
    ...(usage && { usedInput: usage.input, usedOutput: usage.output }),
    ...(deficit && { deficit }),
    ...(reduction && { reduction }),
  };
}
