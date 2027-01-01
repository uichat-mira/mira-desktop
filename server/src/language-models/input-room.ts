import { normalizeContext, type Api, type Model } from "pi-ai-durable";
import { clampMaxTokensToContext, MIN_ANSWER_TOKENS } from "pi-ai-durable/api/simple-options";
import { localModelBudget } from "./model-budget";

type Capacity = { contextWindow: number; maxTokens: number; api?: Api; reasoning?: boolean };

// A numeric prefix for Pi's estimator. This transcript never enters a
// Conversation. Its measured prefix avoids allocating a window-sized string.
export function allowanceAtInput(model: Capacity, input: number, requested: number) {
  const prefix = normalizeContext({ messages: [{
    role: "assistant", content: [], timestamp: 0, stopReason: "stop",
    api: model.api ?? "openai-completions", model: "", provider: "",
    usage: { input, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: input,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  }] });
  // The installed clamp only reads contextWindow from the model.
  return clampMaxTokensToContext(model as Model<Api>, prefix, requested);
}

export function minimumReplyRoom(target: number) {
  return Math.min(MIN_ANSWER_TOKENS, Math.floor(target / 2) + 1);
}

/** Invert the installed adapter's allowance once per plan. Its margin is
 * already in the result. A model maximum is a ceiling, not a reservation. */
export function planInputRoom(model: Capacity, preferAnswer = false) {
  const { modelContextTokens: window, reservedOutputTokens: upper } = localModelBudget(model);
  const shared = model.reasoning && model.api === "anthropic-messages";
  const ordinary = Math.min(upper, MIN_ANSWER_TOKENS * (shared ? 2 : 1));
  if (!model.contextWindow || !model.maxTokens) {
    return { inputTokens: Math.max(0, window - upper), answerTokens: upper, estimated: true };
  }
  const possible = allowanceAtInput(model, 0, upper);
  // If even an empty call cannot meet the target, no amount of host
  // trimming fixes the protocol. The final guard explains the conflict.
  const answerTokens = preferAnswer ? Math.max(ordinary, Math.floor(possible / 2)) : ordinary;
  let low = 0, high = Math.max(0, window - answerTokens);
  if (possible < answerTokens) return { inputTokens: Math.max(0, window - upper), answerTokens, estimated: false };
  while (low < high) {
    const mid = low + Math.ceil((high - low) / 2);
    if (allowanceAtInput(model, mid, upper) >= answerTokens) low = mid;
    else high = mid - 1;
  }
  return { inputTokens: high, answerTokens, estimated: false };
}
