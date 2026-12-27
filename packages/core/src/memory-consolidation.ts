import type { EmbeddingSettings } from "./embedding-model";
import type { AgentLanguageModelBinding, LanguageModelProtocol } from "./language-models";

export type ConsolidationFrequency =
  | { mode: "idle" }
  | { mode: "after-turn" }
  | { mode: "interval"; minutes: number }
  | { mode: "daily"; time: string }
  | { mode: "manual" };

export interface ConsolidationSettings {
  // null follows the account's main model. Never use a thread override.
  model: AgentLanguageModelBinding | null;
  frequency: ConsolidationFrequency;
}

export interface ConsolidationTargets {
  generation: (AgentLanguageModelBinding & {
    providerName: string;
    protocol: LanguageModelProtocol;
    endpoint: string;
    revision: string;
  }) | null;
  embedding: (Omit<EmbeddingSettings, "allowCloudTextEgress"> & { revision: string }) | null;
}

export type ConsolidationChange = { revision: string } & (
  | { enabled: false }
  | (ConsolidationSettings & {
      enabled: true;
      consent: {
        newDesktopMessages: true;
        currentMemories: true;
        generationRevision: string;
        cloudEmbeddingRevision?: string;
      };
    })
);

export interface ConsolidationView extends ConsolidationSettings, ConsolidationTargets {
  revision: string;
  enabled: boolean;
  status: "memory-off" | "learning-off" | "off" | "generation-unavailable"
    | "embedding-unavailable" | "authorization-required" | "ready";
}
