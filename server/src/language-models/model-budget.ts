import type { EffectiveModel } from "@ui-chat-mira/core/language-models";

type Metadata = Pick<EffectiveModel, "contextWindow" | "maxTokens"> & {
  sources: Pick<EffectiveModel["sources"], "contextWindow" | "maxTokens">;
};

const ESTIMATED_WINDOW = 8192;
const ESTIMATED_OUTPUT = 1024;

function tokenCount(value: unknown, field: string) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw Error(field + " must be a positive safe integer.");
  }
  return value;
}

/** Pi represents missing values as zero. Estimates belong to local planning only. */
export function localModelBudget({ contextWindow, maxTokens }: { contextWindow: number; maxTokens: number }) {
  // An advertised output ceiling can exceed the entire fallback window.
  // Limit only the local allowance, never the provider's output parameter.
  const output = maxTokens || ESTIMATED_OUTPUT;
  const reservedOutputTokens = contextWindow ? output : Math.min(output, ESTIMATED_OUTPUT);
  return {
    modelContextTokens: contextWindow || ESTIMATED_WINDOW,
    reservedOutputTokens,
    estimatedWindow: !contextWindow,
    estimatedOutput: maxTokens !== reservedOutputTokens,
  };
}

/** Resolve only token limits. Provider credentials, model IDs and prompts stay out. */
export function resolveModelBudget(metadata: Metadata, request?: unknown) {
  const contextWindow = tokenCount(metadata.contextWindow, "Context window") ?? 0;
  const modelMaxTokens = tokenCount(metadata.maxTokens, "Model maximum output");
  const requestedMaxTokens = tokenCount(request, "Requested maximum output");
  const useRequest = requestedMaxTokens !== undefined &&
    (modelMaxTokens === undefined || requestedMaxTokens <= modelMaxTokens);
  const maxTokens = useRequest ? requestedMaxTokens : modelMaxTokens ?? 0;
  return {
    contextWindow, modelMaxTokens, requestedMaxTokens, maxTokens,
    sources: {
      contextWindow: metadata.sources.contextWindow,
      modelMaxTokens: metadata.sources.maxTokens,
      maxTokens: useRequest ? "request" as const : metadata.sources.maxTokens,
    },
    local: localModelBudget({ contextWindow, maxTokens }),
  };
}

export type ModelBudget = ReturnType<typeof resolveModelBudget>;
