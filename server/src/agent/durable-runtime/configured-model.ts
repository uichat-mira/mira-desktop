import { createModels, createProvider, type Model } from "pi-ai-durable";
import { openAICompletionsApi } from "pi-ai-durable/api/openai-completions.lazy";
import { projectConfiguredNativeContext } from "../native-loop/configured-context";
import type { AgentNodeState } from "../node-runtime";
import { toOpenAICompatibleChatOptions } from "@/services/provider-proxy.service/params";
import { createInvocationInputHash } from "../approval-fingerprint";
import { resolvePiModel } from "@/skills/agent/pi-core";
import { openDurableCandidate, type DurableCandidateOwner } from "./session";

/** Explicit candidate binding. Credentials continue to belong to Mira's
 * configured model resolver; Durable gets an in-memory provider, not a second
 * persisted credentials store. Pi Core 1.0.2 remains untouched during migration.
 */
function bindDurableRole(role: "llm" | "agentTask", models: ReturnType<typeof createModels>, overrides?: Record<string, unknown>) {
  const binding = resolvePiModel(role, overrides);
  const source = binding.model;
  if (!binding.bindingIdentity || source.api !== "openai-completions") {
    throw new Error("Durable candidate requires a configured OpenAI-compatible model role.");
  }
  // Preserve the existing chat adapter's supported sampling fields. Pi owns
  // the actual wire request and the provider-specific output token field.
  const {max_tokens: _maxTokens, ...samplingParams} = toOpenAICompatibleChatOptions(binding.effectiveParams);
  const provider = "mira-" + role + "-" + createInvocationInputHash({
    binding: binding.bindingIdentity, samplingParams,
  });
  const model: Model<"openai-completions"> = {
    id: source.id,
    name: source.name,
    api: "openai-completions",
    provider,
    baseUrl: source.baseUrl,
    reasoning: source.reasoning,
    input: ["text"],
    cost: source.cost,
    contextWindow: source.contextWindow,
    maxTokens: source.maxTokens,
    samplingParams,
  };
  const compat = source.compat;
  if (compat && "maxTokensField" in compat) {
    model.compat = {
      maxTokensField: compat.maxTokensField,
      ...("supportsStore" in compat ? { supportsStore: compat.supportsStore } : {}),
      ...("supportsStrictMode" in compat ? { supportsStrictMode: compat.supportsStrictMode } : {}),
      ...("supportsUsageInStreaming" in compat ? { supportsUsageInStreaming: compat.supportsUsageInStreaming } : {}),
    };
  }
  models.setProvider(createProvider({
    id: provider,
    name: "Mira configured " + role,
    models: [model],
    api: openAICompletionsApi(),
    auth: { apiKey: {
      name: "Mira configured " + role,
      async resolve({ signal }) {
        signal.throwIfAborted();
        return binding.apiKey
          ? { auth: { apiKey: binding.apiKey }, source: "Mira model configuration" }
          : undefined;
      },
    } },
  }));
  return { models, model: { provider, modelId: model.id }, sourceModel: source };
}

export function resolveDurableMainModel(includeChild = false, mainOverrides?: Record<string, unknown>) {
  const models = createModels();
  const main = bindDurableRole("llm", models, mainOverrides);
  const childModel = includeChild ? bindDurableRole("agentTask", models).model : undefined;
  return { ...main, childModel };
}

/** Pure admission preflight: validate the actual configured Main/Child
 * bindings and canonical current context without opening a Session or sending
 * a model request. Do not persist a new user turn on known unsupported input. */
export function preflightConfiguredDurableChat(input:Pick<AgentNodeState,"messages"|"requestContextMessages"|"params">){
  const binding=resolveDurableMainModel(true,input.params);
  projectConfiguredNativeContext(input,binding.sourceModel);
}

/** Not reachable from the default product runtime or an HTTP route. */
export function openConfiguredDurableMain(input: {
  storageRoot: string;
  owner: DurableCandidateOwner;
}) {
  return openDurableCandidate({ ...input, ...resolveDurableMainModel() });
}
