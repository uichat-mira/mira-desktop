import crypto from "node:crypto";
import { getProviderDefinition } from "@/providers/catalog.js";
import { DEFAULT_GENERATION_MAX_TOKENS } from "@/services/model-config.defaults.js";
import { resolveAgentTaskProvider, resolveProviderForRole } from "@/services/provider-proxy.service/resolution.js";

/** Shared connection and effective parameter facts; no Agent execution SDK. */
const asPositiveNumber = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;

const isArkPlanProvider = (providerTemplateCode: string) =>
  providerTemplateCode === "volcengine-code-plan" ||
  providerTemplateCode === "volcengine-agent-plan";

const isOpenAiCompatibleProvider = (chatAdapter: string) =>
  chatAdapter === "openai-compatible";

export const resolveConfiguredPiModel = (role?: "llm" | "agentTask", overrides?: Record<string, unknown>, durable = false) => {
  const resolved = role ? resolveProviderForRole(role, "default") : resolveAgentTaskProvider("default");
  const effectiveParams = { ...resolved.params, ...overrides };
  const provider = getProviderDefinition(resolved.providerCode);
  if (role && !durable && !isOpenAiCompatibleProvider(provider.chatAdapter)) throw Error("Native candidate requires an explicitly supported OpenAI-compatible connection.");
  const configuredBaseUrl = resolved.baseUrl.replace(/\/+$/, "");
  const baseUrl =
    provider.chatAdapter === "ollama" && !/\/v1$/i.test(configuredBaseUrl)
      ? `${configuredBaseUrl}/v1`
      : configuredBaseUrl;

  const contextWindow = asPositiveNumber(
    effectiveParams.contextWindow ?? effectiveParams.context_window,
    128_000,
  );
  const maxTokens = asPositiveNumber(
    effectiveParams.maxTokens ?? effectiveParams.max_tokens,
    durable ? DEFAULT_GENERATION_MAX_TOKENS : 8_192,
  );

  // Every OpenAI-compatible endpoint requires a function `parameters` schema
  // whose top level is `type: "object"`. Governed domain tools such as
  // read_discover declare a top-level `oneOf`, so the projection must run for
  // any OpenAI-compatible provider, not only Ark Plan. Sending the raw
  // composition surfaces as a provider 500 ("got type: null") and leaves the
  // subAgent with an empty completion envelope.
  const projectComplexToolSchemas = isOpenAiCompatibleProvider(provider.chatAdapter);
  const isArkPlan = isArkPlanProvider(resolved.providerTemplateCode);
  const model = {
    id: resolved.model,
    name: resolved.model,
    api: "openai-completions" as const,
    provider: resolved.providerCode,
    baseUrl,
    reasoning: false,
    input: ["text"] as ("text" | "image")[],
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    contextWindow,
    maxTokens,
    ...(isArkPlan
      ? {
          // Ark Plan rejects the JSON Schema composition used by governed
          // domain tools. Runtime validation remains on the Harness binding.
          compat: {
            supportsStore: false,
            supportsUsageInStreaming: false,
            maxTokensField: "max_tokens" as const,
            supportsStrictMode: false,
          },
        }
      : {}),
  };

  // Binding identity contains no secret. Only the explicit candidate uses it
  // to prevent restoring an approved call against a different model binding.
  const bindingIdentity = role ? crypto.createHash("sha256").update(JSON.stringify({
    role, connection: resolved.providerConnectionId, config: resolved.modelConfigId,
    provider: resolved.providerCode, protocol: model.api, endpoint: baseUrl, model: model.id,
    contextWindow, maxTokens, temperature: effectiveParams.temperature,
  })).digest("hex") : undefined;
  return { model, apiKey: resolved.apiKey, projectComplexToolSchemas, bindingIdentity, effectiveParams, resolved,
    temperature: typeof effectiveParams.temperature === "number" && Number.isFinite(effectiveParams.temperature) ? effectiveParams.temperature : undefined };

};
