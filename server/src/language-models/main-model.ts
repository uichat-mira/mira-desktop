import { resolveModelBudget } from "./model-budget";
import { createOutputGuard, modelForGeneration } from "./output-budget";
import { assertModelSend } from "./request-guard";
import { createModels, createProvider, type Model, type ProviderStreams } from "pi-ai-durable";
import { agentLanguageModelBindingInputSchema } from "./config";
import { mainModelEffort, modelMetadata } from "./model-metadata.js";
import type { LanguageModelProtocol } from "@ui-chat-mira/core/language-models";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { createProxyAwareFetch, withModelBodyIdleTimeout } from "@/services/model-network";
import { agentLanguageModelBindings, languageModelProviders } from "./repository";
import { nativeLanguageModelApis } from "./pi-runtime";

export function resolveMainModel(userId: number, overrides?: Record<string, unknown>, runGuard?: ReturnType<typeof createOutputGuard>) {
  const selected = overrides?.threadModel === undefined
    ? agentLanguageModelBindings.get(userId).main
    : agentLanguageModelBindingInputSchema.shape.binding.parse(overrides.threadModel);
  if (!selected) throw Error("Main model is not configured");
  const connection = languageModelProviders.resolve(userId, selected.providerId);
  const entry = connection.models.find(model => model.id === selected.modelId);
  if (!entry) throw Error("Main model is no longer in its provider catalog");
  if (!connection.apiKey) throw Error("The configured Pi AI protocol requires an API key");
  const metadata = modelMetadata(entry, connection);
  const params = overrides ?? {};
  const budget = resolveModelBudget(metadata, params.maxTokens);
  const { contextWindow, maxTokens } = budget;
  if (!maxTokens && connection.protocol === "anthropic-messages")
    throw Error("Set maximum output tokens for this Claude model in Settings → Providers.");
  if (contextWindow && maxTokens >= contextWindow)
    throw Error("Maximum output must be smaller than the model context window. Check Settings → Providers.");
  const samplingParams: Record<string, unknown> = {};
  for (const [key, wire] of [["temperature","temperature"],["topP","top_p"],["frequencyPenalty","frequency_penalty"],["presencePenalty","presence_penalty"]] as const) {
    if (typeof params[key] === "number" && Number.isFinite(params[key])) samplingParams[wire] = params[key];
  }
  const model: Model<LanguageModelProtocol> = {
    id: entry.id, name: entry.name, api: connection.protocol, baseUrl: connection.endpoint,
    provider: "", input: metadata.input, contextWindow, maxTokens,
    ...metadata.options,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, samplingParams,
  };
  // The persisted Pi ModelRef identifies the exact connection and effective
  // model contract. Never embed or persist credentials in this identifier.
  model.provider = "mira-language-" + createInvocationInputHash({ userId, connection: connection.id, model: { ...model, name: undefined } });
  const api = nativeLanguageModelApis[connection.protocol];
  const fetcher = createProxyAwareFetch({streamResponse:true,strictSettings:true});
  const network = (options?: {timeoutMs?: number}) => withModelBodyIdleTimeout((input, init) => {
    assertModelSend(options);
    return fetcher(input, {...init, redirect:"error"});
  }, options?.timeoutMs);
  const outputGuard = runGuard ?? createOutputGuard(budget);
  const streams: ProviderStreams = {
    stream: (model, context, options) => api.stream(model, context, {
      ...options, onPayload: outputGuard.onPayload(context, options), cacheRetention: "none", fetch: network(options),
    }),
    streamSimple: (model, context, options) => api.streamSimple(modelForGeneration(model, options), context, {
      ...options, onPayload: outputGuard.onPayload(context, options), cacheRetention: "none", fetch: network(options),
    }),
  };
  const models = createModels();
  models.setProvider(createProvider({
    id: model.provider, name: connection.name, models: [model], api: streams,
    auth: { apiKey: { name: connection.name, async resolve({signal}) {
      signal.throwIfAborted();
      return {auth:{apiKey:connection.apiKey},source:"Mira language model binding"};
    }}},
  }));
  return { budget, outputGuard, models, model: {provider:model.provider, modelId:model.id}, sourceModel:model, effort:mainModelEffort(model) };
}
