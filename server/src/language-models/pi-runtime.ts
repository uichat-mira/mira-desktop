import { assertModelSend, beforeModelSend } from "./request-guard.js";
import { createOutputGuard, modelForGeneration, OutputBudgetError } from "./output-budget.js";
import { resolveModelBudget } from "./model-budget.js";
import { auxiliaryTasks, fitAuxiliaryInput, type AuxiliaryDecision, responseRoom, type AuxiliaryTask, type InputUnits } from "./auxiliary-budget.js";
import { modelMetadata } from "./model-metadata.js";
import { normalizeContext, type Context, type Model, type SimpleStreamOptions } from "pi-ai-durable";
import { openAICompletionsApi } from "pi-ai-durable/api/openai-completions.lazy";
import { openAIResponsesApi } from "pi-ai-durable/api/openai-responses.lazy";
import { anthropicMessagesApi } from "pi-ai-durable/api/anthropic-messages.lazy";
import type { LanguageModelProtocol } from "@ui-chat-mira/core/language-models";
import { badRequest } from "@/utils/route-errors.js";
import { createProxyAwareFetch } from "@/services/model-network.js";
import { languageModelProviders } from "./repository.js";

export const nativeLanguageModelApis = {
  "openai-completions": openAICompletionsApi(),
  "openai-responses": openAIResponsesApi(),
  "anthropic-messages": anthropicMessagesApi(),
};
type Connection = ReturnType<typeof languageModelProviders.resolve>;
type Metadata = Omit<Model<LanguageModelProtocol>, "id" | "name" | "provider" | "baseUrl" | "api" | "headers" | "type">;
type Options = Pick<SimpleStreamOptions, "signal" | "reasoning" | "thinkingBudgets" | "maxTokens" | "temperature" | "toolChoice" | "timeoutMs" | "maxRetries" | "onProviderStreamEvent"> & {
  [beforeModelSend]?: () => void;
  task?: AuxiliaryTask;
  units?: InputUnits;
  onDecision?: (decision: AuxiliaryDecision) => void;
};

export function bindLanguageModel(connection: Connection, modelId: string, metadata: Metadata, fetcher: typeof globalThis.fetch = globalThis.fetch) {
  const entry = connection.models.find(model => model.id === modelId);
  if (!entry) throw badRequest("Model is not configured for this provider");
  if (!connection.apiKey) throw badRequest("The configured Pi AI protocol requires an API key");
  const resolved = modelMetadata(entry, connection);
  const budget = resolveModelBudget(resolved, metadata.maxTokens);
  const model: Model<LanguageModelProtocol> = {
    ...metadata,
    ...resolved.options,
    // Text utilities and explicit image probes own their request modality and output cap.
    contextWindow: resolved.contextWindow || metadata.contextWindow,
    maxTokens: budget.maxTokens,
    id: entry.id,
    name: entry.name,
    provider: "mira-language-" + connection.id,
    baseUrl: connection.endpoint,
    api: connection.protocol,
  };
  return {
    model, budget,
    stream(context: Context, options: Options = {}) {
      // Native Pi owns message conversion, parsing, reasoning and tool events.
      // This binding does not resolve ambient credentials or run tool calls.
      const { task, units, onDecision, ...params } = options;
      const requested = options.maxTokens ?? metadata.maxTokens;
      if (!Number.isSafeInteger(requested) || requested <= 0) throw new OutputBudgetError();
      const maxTokens = Math.min(requested, model.maxTokens);
      const minimum = responseRoom(task);
      if (maxTokens < minimum) throw new OutputBudgetError();
      const fit = fitAuxiliaryInput({ ...model, maxTokens }, context, units);
      const transcript = normalizeContext(fit.context);
      const guard = createOutputGuard(budget, decision => {
        if ((decision.wire ?? 0) - decision.thinking < minimum) throw new OutputBudgetError();
        onDecision?.({
          ...decision, requested, task, defaultTokens: task && auxiliaryTasks[task].tokens,
          modelMaxTokens: budget.modelMaxTokens, override: options.maxTokens, omitted: fit.omitted,
        });
      });
      return nativeLanguageModelApis[connection.protocol].streamSimple(modelForGeneration(model, { maxTokens }), transcript, {
        ...params, maxTokens, apiKey: connection.apiKey, cacheRetention: "none",
        onPayload: guard.onPayload(transcript, { maxTokens }),
        fetch: (input, init) => {
          assertModelSend(options);
          return fetcher(input, { ...init, redirect: "error" });
        },
      });
    },
  };
}

export function resolveLanguageModel(userId: number, providerId: string, modelId: string, metadata: Metadata) {
  return bindLanguageModel(languageModelProviders.resolve(userId, providerId), modelId, metadata, createProxyAwareFetch({streamResponse:true,strictSettings:true}));
}
