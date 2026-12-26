import { assertModelSend } from "./request-guard";
import { createModels, createProvider, type Model, type Api, type ProviderStreams } from "pi-ai-durable";
import { agentLanguageModelBindingInputSchema } from "./config";
import { mainModelEffort, modelMetadata } from "./model-metadata.js";
import type { LanguageModelProtocol } from "@ui-chat-mira/core/language-models";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { createProxyAwareFetch, withModelBodyIdleTimeout } from "@/services/model-network";
import { agentLanguageModelBindings, languageModelProviders } from "./repository";
import { nativeLanguageModelApis } from "./pi-runtime";

// Pi's simple stream supplies a numeric budget even for an unknown model.
// Omit that synthesized field only for requests without an explicit budget.
function omitUnknownBudget(payload: unknown) {
  if (!payload || typeof payload !== "object") throw Error("Expected a model request object");
  const body = { ...payload } as Record<string, unknown>;
  delete body.max_tokens;
  delete body.max_completion_tokens;
  delete body.max_output_tokens;
  return body;
}

export function resolveMainModel(userId: number, overrides?: Record<string, unknown>) {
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
  const contextWindow = metadata.contextWindow || 0;
  const ceiling = metadata.maxTokens || undefined;
  const maxTokens = typeof params.maxTokens === "number" && Number.isSafeInteger(params.maxTokens) && params.maxTokens > 0
    ? Math.min(params.maxTokens, ceiling ?? params.maxTokens) : ceiling ?? 0;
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
  const payloadOptions = (options?: {maxTokens?: number; onPayload?: import("pi-ai-durable").SimpleStreamOptions["onPayload"]}) =>
    maxTokens || options?.maxTokens ? {} : {
      onPayload: async (payload: unknown, target: Model<Api>) => {
        const request = omitUnknownBudget(payload);
        return await options?.onPayload?.(request, target) ?? request;
      },
    };
  const streams: ProviderStreams = {
    stream: (model, context, options) => api.stream(model, context, {...options, ...payloadOptions(options), cacheRetention:"none", fetch:network(options)}),
    streamSimple: (model, context, options) => api.streamSimple(model, context, {...options, ...payloadOptions(options), cacheRetention:"none", fetch:network(options)}),
  };
  const models = createModels();
  models.setProvider(createProvider({
    id: model.provider, name: connection.name, models: [model], api: streams,
    auth: { apiKey: { name: connection.name, async resolve({signal}) {
      signal.throwIfAborted();
      return {auth:{apiKey:connection.apiKey},source:"Mira language model binding"};
    }}},
  }));
  return { models, model: {provider:model.provider, modelId:model.id}, sourceModel:model, effort:mainModelEffort(model) };
}
