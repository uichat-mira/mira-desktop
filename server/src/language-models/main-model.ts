import { trimEdges } from "@/utils/trim-edges.js";
import { createModels, createProvider, getSupportedThinkingLevels, type Model, type Api, type ProviderStreams } from "pi-ai-durable";
import { getBuiltinModels, getBuiltinProviders } from "pi-ai-durable/providers/all";
import { workersAiAccount, type LanguageModelProtocol } from "@ui-chat-mira/core/language-models";
import type { ModelEffort } from "@ui-chat-mira/core/agent-effort";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { createProxyAwareFetch, withModelBodyIdleTimeout } from "@/services/model-network";
import { agentLanguageModelBindings, languageModelProviders } from "./repository";
import { nativeLanguageModelApis } from "./pi-runtime";

const catalog = getBuiltinProviders().flatMap(provider => getBuiltinModels(provider)) as Model<Api>[];
const endpointKey = (url: string) => trimEdges(url, "/", true);
const noEffort: ModelEffort = { levels: [], defaultLevel: "off" };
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

/** Exact model/protocol matches only; never infer vendor wire compatibility
 * from an alias or an arbitrary gateway URL. Unknown window stays unknown. */
function catalogMetadata(id: string, protocol: LanguageModelProtocol, endpoint: string) {
  const idMatches = catalog.filter(model => model.id === id);
  const matches = idMatches.filter(model => model.api === protocol);
  const exact = workersAiAccount({ protocol, endpoint })
    ? matches.find(model => model.provider === "cloudflare-workers-ai")
    : matches.find(model => endpointKey(model.baseUrl) === endpointKey(endpoint));
  const consensus = <T,>(read: (m: Model<Api>) => T, candidates = matches): T | undefined => {
    if (!candidates.length) return undefined;
    const value = read(candidates[0]);
    return candidates.every(model => JSON.stringify(read(model)) === JSON.stringify(value)) ? value : undefined;
  };
  const input = exact?.input ?? consensus(m => m.input, idMatches) ?? ["text"] as ("text" | "image")[];
  const contextWindow = exact?.contextWindow ?? consensus(m => m.contextWindow, idMatches);
  const maxTokens = exact?.maxTokens ?? consensus(m => m.maxTokens, idMatches);
  // Non-exact endpoints may use different effort wire semantics. Require
  // consensus across Pi's same-protocol catalog entries before exposing it.
  const native = exact ?? (consensus(m => ({ reasoning: m.reasoning, thinkingLevelMap: m.thinkingLevelMap, compat: m.compat })) ? matches[0] : undefined);
  return { input, contextWindow, maxTokens, native, exact };
}

export function mainModelEffort(model: Model<Api>): ModelEffort {
  if (!model.reasoning) return noEffort;
  const levels = getSupportedThinkingLevels(model);
  const unique = levels.filter((level, index) => levels.findIndex(other => (model.thinkingLevelMap?.[other] ?? other) === (model.thinkingLevelMap?.[level] ?? level)) === index);
  return { levels: unique.length > 1 ? unique : [], defaultLevel: unique.includes("off") ? "off" : unique[0] ?? "off" };
}

export function resolveMainModel(userId: number, overrides?: Record<string, unknown>) {
  const selected = agentLanguageModelBindings.get(userId).main;
  if (!selected) throw Error("Main model is not configured");
  const connection = languageModelProviders.resolve(userId, selected.providerId);
  const entry = connection.models.find(model => model.id === selected.modelId);
  if (!entry) throw Error("Main model is no longer in its provider catalog");
  if (!connection.apiKey) throw Error("The configured Pi AI protocol requires an API key");
  const metadata = catalogMetadata(entry.id, connection.protocol, connection.endpoint);
  const params = overrides ?? {};
  const contextWindow = entry.contextWindow ?? (metadata.contextWindow || entry.discovered?.contextWindow || 0);
  const ceiling = entry.maxTokens ?? (metadata.maxTokens || entry.discovered?.maxTokens);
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
    reasoning: metadata.native?.reasoning ?? false,
    ...(metadata.native?.thinkingLevelMap ? { thinkingLevelMap: metadata.native.thinkingLevelMap } : {}),
    ...(metadata.native?.compat ? { compat: metadata.native.compat as Model<LanguageModelProtocol>["compat"] } : {}),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, samplingParams,
  };
  // The persisted Pi ModelRef identifies the exact connection and effective
  // model contract. Never embed or persist credentials in this identifier.
  model.provider = "mira-language-" + createInvocationInputHash({ userId, connection: connection.id, model: { ...model, name: undefined } });
  const api = nativeLanguageModelApis[connection.protocol];
  const fetcher = createProxyAwareFetch({streamResponse:true,strictSettings:true});
  const network = (timeout?: number) => withModelBodyIdleTimeout((input, init) => fetcher(input, {...init, redirect:"error"}), timeout);
  const payloadOptions = (options?: {maxTokens?: number; onPayload?: import("pi-ai-durable").SimpleStreamOptions["onPayload"]}) =>
    maxTokens || options?.maxTokens ? {} : {
      onPayload: async (payload: unknown, target: Model<Api>) => {
        const request = omitUnknownBudget(payload);
        return await options?.onPayload?.(request, target) ?? request;
      },
    };
  const streams: ProviderStreams = {
    stream: (model, context, options) => api.stream(model, context, {...options, ...payloadOptions(options), cacheRetention:"none", fetch:network(options?.timeoutMs)}),
    streamSimple: (model, context, options) => api.streamSimple(model, context, {...options, ...payloadOptions(options), cacheRetention:"none", fetch:network(options?.timeoutMs)}),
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
