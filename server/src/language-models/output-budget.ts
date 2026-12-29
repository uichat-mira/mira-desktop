import type { Api, Model, StreamOptions, TranscriptContext } from "pi-ai-durable";
import { clampMaxTokensToContext, MIN_ANSWER_TOKENS } from "pi-ai-durable/api/simple-options";
import { estimateContextTokens } from "pi-ai-durable/utils/estimate";
import type { ModelBudget } from "./model-budget";

const rejection = "Mira output budget cannot fit the reply. Shorten the input or check the model limits.";

export class OutputBudgetError extends Error {
  constructor() {
    super(rejection);
  }
}

// Durable converts provider exceptions to model_error. Never surface arbitrary
// provider details, which may include the prompt, as a local settings error.
export function isOutputBudgetFailure(result: { status: string; reason?: string; detail?: unknown }) {
  if (result.status !== "unanswered" || result.reason !== "model_error") return false;
  // A blocking native compaction wraps the same error at both boundaries.
  return result.detail === rejection || result.detail === `Compaction failed: Summarization failed: ${rejection}`;
}

const outputKeys = ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const;
type Payload = Record<string, unknown>;

function fields(value: unknown): Payload {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OutputBudgetError();
  return value as Payload;
}

function count(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new OutputBudgetError();
  return value;
}

// Protocol minimum for explicit Anthropic thinking, independent of Pi's
// allowance for the visible answer. Adaptive thinking has no such field.
const MIN_ANTHROPIC_THINKING = 1024;

function thinkingTokens(model: Model<Api>, body: Payload) {
  if (model.api === "anthropic-messages" && body.thinking) {
    const thinking = fields(body.thinking);
    if (thinking.type === "enabled") {
      const budget = count(thinking.budget_tokens);
      if (budget < MIN_ANTHROPIC_THINKING) throw new OutputBudgetError();
      return budget;
    }
  }
  if (model.api !== "openai-completions") return 0;
  const compat = (model as Model<"openai-completions">).compat;
  const amounts = [body.thinking_budget, body.thinking_budget_tokens, body.thinking_token_budget];
  // Pi can place the same budget in a named chat-template argument.
  for (const [key, template] of [
    ["chat_template_kwargs", compat?.chatTemplateKwargs],
    ["chat_template_args", compat?.chatTemplateArgs],
  ] as const) {
    if (!template || !body[key]) continue;
    for (const [name, value] of Object.entries(template)) {
      if (typeof value === "object" && value?.$var === "thinking.budget") amounts.push(fields(body[key])[name]);
    }
  }
  const budgets = new Set(amounts.filter(v => v !== undefined).map(v => v === 0 ? 0 : count(v)));
  if (budgets.size > 1) throw new OutputBudgetError();
  return budgets.values().next().value ?? 0;
}

// Explicit thinking shares the cap with the answer. Otherwise tolerate a
// normal reduction, even for a short request. Until the per-turn planner
// selects an answer floor, reject a collapse only if the loss consumes at
// least as much as remains AND the remainder is below Pi's answer allowance.
function checkAnswerRoom(target: number, room: number, thinking: number) {
  if (thinking) {
    if (room - thinking < MIN_ANSWER_TOKENS) throw new OutputBudgetError();
  } else if (room < MIN_ANSWER_TOKENS && target - room >= room) {
    throw new OutputBudgetError();
  }
}

function wireLimit(api: Api, body: Payload) {
  const keys = outputKeys.filter(key => body[key] !== undefined);
  if (!keys.length) return undefined;
  const [key] = keys;
  if (keys.length !== 1 || (api === "openai-responses") !== (key === "max_output_tokens") ||
      (api === "anthropic-messages" && key !== "max_tokens")) throw new OutputBudgetError();
  return count(body[key]);
}

// Pi's budget-based Claude adapter adds thinking to the call's maxTokens,
// then caps the sum at model.maxTokens. Make the explicit task cap apply
// to that sum without changing Durable's registered model or next turn.
export function modelForGeneration<T extends Api>(model: Model<T>, options?: StreamOptions) {
  const cap = options?.maxTokens;
  return model.api === "anthropic-messages" && cap !== undefined && cap > 0 && cap < model.maxTokens
    ? { ...model, maxTokens: cap }
    : model;
}

export type OutputDecision = {
  input: number;
  requested?: number;
  clamped?: number;
  wire?: number;
  thinking: number;
};

// One binding per request. Retain only the root reply's numbers, never the
// transcript, tool arguments, provider payload or a child / summary estimate.
export function createOutputGuard(budget: ModelBudget) {
  let rootSession: string | undefined;
  let reply: OutputDecision | undefined;

  function onPayload(context: TranscriptContext, options?: StreamOptions): NonNullable<StreamOptions["onPayload"]> {
    return async (payload, model: Model<Api>) => {
      const explicit = options?.maxTokens === undefined ? undefined : count(options.maxTokens);
      const requested = explicit ?? (budget.maxTokens || undefined);
      const ceiling = requested && Math.min(requested, budget.maxTokens || requested);
      const body = { ...fields(payload) };
      // Pi synthesizes a numeric cap for unknown models. Keep caller-specified
      // limits (including Durable summaries), omit only the synthetic value.
      if (!ceiling) for (const key of outputKeys) delete body[key];
      const hadLimit = outputKeys.some(key => body[key] !== undefined);
      const final = fields(await options?.onPayload?.(body, model) ?? body);
      const wire = wireLimit(model.api, final);
      const thinking = thinkingTokens(model, final);
      const input = estimateContextTokens(context).tokens;
      const clamped = ceiling === undefined ? undefined : clampMaxTokensToContext(model, context, ceiling);
      const isRoot = rootSession !== undefined && options?.sessionId === rootSession && explicit === undefined;
      if (isRoot) reply = { input, requested, clamped, wire, thinking };

      if (budget.contextWindow && input >= budget.contextWindow) throw new OutputBudgetError();
      if (wire === undefined) {
        // Some Responses templates intentionally omit max_output_tokens.
        // A user's hard cap or a compaction request cannot be ignored.
        if (hadLimit || explicit || budget.requestedMaxTokens || model.api === "anthropic-messages") {
          throw new OutputBudgetError();
        }
      } else if (!clamped || wire > clamped) {
        throw new OutputBudgetError();
      }
      // When the protocol omits a cap, the known physical window still
      // bounds the answer. Neither an estimate nor Pi's synthetic 1 is sent.
      const room = wire ?? (budget.contextWindow ? budget.contextWindow - input : undefined);
      if (room !== undefined) checkAnswerRoom(ceiling ?? budget.local.reservedOutputTokens, room, thinking);
      return final;
    };
  }

  return {
    onPayload,
    trackRoot(sessionId: string) { rootSession = sessionId; },
    get reply() { return reply; },
  };
}
