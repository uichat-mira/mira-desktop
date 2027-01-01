import type { EmbeddingProvider, modelFingerprint } from "@ui-chat-mira/vector";
import { CloudflareEmbeddingProvider, OpenAiCompatibleEmbeddingProvider } from "@ui-chat-mira/vector/cloud";
import { builtInProvider } from "./local/provider.js";
import type { ModelConfig } from "./settings.js";

// Only the consumer's saved settings are eligible. CLI environment variables
// belong to the standalone client, never to either desktop consumer.
export function configuredProvider(config: ModelConfig, fingerprint?: typeof modelFingerprint): EmbeddingProvider | undefined {
  if (config.provider === "builtin") return builtInProvider();
  if (!config.allowCloudTextEgress) return undefined;
  const { endpoint, credential, model, dimensions } = config;
  return config.provider === "cloudflare"
    ? new CloudflareEmbeddingProvider({ accountId: endpoint, apiToken: credential, model, dimensions }, fingerprint)
    : new OpenAiCompatibleEmbeddingProvider({ baseUrl: endpoint, apiKey: credential, model, dimensions }, fingerprint);
}

// The consumer owns the grant and revokes it only after a successful save.
// Check both sides of the await: an upstream may return despite cancellation.
export function bindGrant(
  inner: EmbeddingProvider,
  grant: AbortSignal,
  mapFailure?: (aborted: boolean) => Error,
): EmbeddingProvider {
  return {
    descriptor: inner.descriptor,
    stats: inner.stats,
    maxBatchSize: inner.maxBatchSize,
    async embed(texts, signal) {
      const gate = signal ? AbortSignal.any([signal, grant]) : grant;
      gate.throwIfAborted();
      try {
        const result = await inner.embed(texts, gate);
        gate.throwIfAborted();
        return result;
      } catch (error) {
        if (mapFailure) throw mapFailure(gate.aborted);
        throw error;
      }
    },
  };
}
