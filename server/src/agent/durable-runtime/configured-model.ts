import { createModels, createProvider, type Model } from "pi-ai-durable";
import { openAICompletionsApi } from "pi-ai-durable/api/openai-completions.lazy";
import { resolvePiModel } from "@/skills/agent/pi-core";
import { openDurableCandidate, type DurableCandidateOwner } from "./session";

/** Explicit candidate binding. Credentials continue to belong to Mira's
 * configured model resolver; Durable gets an in-memory provider, not a second
 * persisted credentials store. Pi Core 1.0.2 remains untouched during migration.
 */
export function resolveDurableMainModel() {
  const binding = resolvePiModel("llm");
  const source = binding.model;
  if (!binding.bindingIdentity || source.api !== "openai-completions") {
    throw new Error("Durable candidate requires a configured OpenAI-compatible llm.");
  }
  const provider = "mira-llm-" + binding.bindingIdentity;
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
    ...(binding.temperature === undefined ? {} : {
      samplingParams: { temperature: binding.temperature },
    }),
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
  const models = createModels();
  models.setProvider(createProvider({
    id: provider,
    name: "Mira configured llm",
    models: [model],
    api: openAICompletionsApi(),
    auth: { apiKey: {
      name: "Mira configured llm",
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

/** Not reachable from the default product runtime or an HTTP route. */
export function openConfiguredDurableMain(input: {
  storageRoot: string;
  owner: DurableCandidateOwner;
}) {
  return openDurableCandidate({ ...input, ...resolveDurableMainModel() });
}
