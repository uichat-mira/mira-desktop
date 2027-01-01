import type { ConsolidationSettings, ConsolidationTargets } from "@ui-chat-mira/core";
import { sha256Hex } from "@ui-chat-mira/vector";
import { getSqlite } from "@/db";
import { resolutionSchema } from "@/language-models/config";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import { memoryModelView } from "../retrieval/model";

type GenerationTarget = ConsolidationTargets["generation"];
type EmbeddingTarget = ConsolidationTargets["embedding"];

// Both v1 seals use a fresh 12-byte IV on each save. Only read the public
// envelope header, so a change and reversal survives a process restart.
type Header = { header: string };
const headerLength = "v1.".length + 16;

export function generationTarget(userId: number, binding: ConsolidationSettings["model"]): GenerationTarget {
  const db = getSqlite();
  return db.transaction(() => {
    const selected = binding ?? agentLanguageModelBindings.get(userId).main;
    if (!selected) return null;
    const { providerId, modelId } = selected;
    const provider = languageModelProviders.list(userId).find(p => p.id === providerId);
    if (!provider?.hasApiKey || !provider.models.some(m => m.id === modelId)) return null;
    const { endpoint, protocol, name: providerName } = provider;
    if (!resolutionSchema.shape.endpoint.safeParse(endpoint).success) return null;
    const seal = db.prepare<[number, number, string], Header>(
      "SELECT substr(api_key_encrypted, 1, ?) AS header FROM language_model_providers WHERE user_id=? AND id=?",
    ).get(headerLength, userId, providerId);
    if (!seal?.header.startsWith("v1.") || seal.header.length !== headerLength) return null;
    const revision = sha256Hex(JSON.stringify(["generation", userId, providerId, modelId, protocol, endpoint, seal.header]));
    return { providerId, modelId, providerName, endpoint, protocol, revision };
  })();
}

// This describes the memory encoder only. A matching separate background
// grant is still required for cloud use, even when foreground recall is on.
export function embeddingTarget(userId: number): EmbeddingTarget {
  const db = getSqlite();
  return db.transaction(() => {
    const config = memoryModelView(userId);
    if (!config) return null;
    const { provider, model, dimensions, endpoint } = config;
    const target = { provider, model, dimensions, endpoint };
    if (provider === "builtin") return { ...target, revision: sha256Hex(JSON.stringify(["embedding", userId, target])) };
    const seal = db.prepare<[number, number], Header>(
      "SELECT substr(sealed, 1, ?) AS header FROM memory_embedding_settings WHERE user_id=?",
    ).get(headerLength, userId);
    if (!seal) return null;
    const revision = sha256Hex(JSON.stringify(["embedding", userId, target, seal.header]));
    return { ...target, revision };
  })();
}
