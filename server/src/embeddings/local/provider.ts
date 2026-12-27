import { BUILTIN_EMBEDDING } from "@ui-chat-mira/core";
import { modelFingerprint, type EmbeddingProvider } from "@ui-chat-mira/vector";
import { LocalInference } from "./inference.js";
import resources from "./runtime/resources.json" with { type: "json" };

const shared = new LocalInference();
const { provider: id, model, dimensions } = BUILTIN_EMBEDDING;
const fingerprint = modelFingerprint({
  id, model, dimensions,
  endpointIdentity: `onnx-int8-${resources.weightsSha256.slice(0, 8)}/cls-${dimensions}-v1`,
});

export function builtInProvider(runtime = shared): EmbeddingProvider {
  const stats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  return {
    descriptor: { id, model, dimensions, fingerprint },
    stats,
    embed(input, signal) {
      signal?.throwIfAborted();
      stats.providerRequests++;
      stats.textsSent += input.length;
      return runtime.embed(input, signal);
    },
  };
}
