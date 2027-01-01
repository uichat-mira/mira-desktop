import type {
  ConsolidationChange, ConsolidationSettings, ConsolidationTargets, ConsolidationView, EmbeddingSettings,
} from "@ui-chat-mira/core";
import { del, get, patch, post, put } from "@/shared/lib/request";

export type MemoryCloudModel = EmbeddingSettings & {
  provider: Exclude<EmbeddingSettings["provider"], "builtin">;
  credential: string;
};
export type MemoryEmbedding = Pick<EmbeddingSettings, "provider" | "model" | "dimensions" | "endpoint">;

export const getMemoryEmbedding = () => get<MemoryEmbedding | null>("/memory/embedding");
export const saveMemoryEmbedding = (config: MemoryCloudModel | { provider: "builtin" }) =>
  put<MemoryEmbedding>("/memory/embedding", config);

export const getConsolidationSettings = () => get<ConsolidationView>("/memory/consolidation");
export const previewConsolidationTargets = (model: ConsolidationSettings["model"]) =>
  post<ConsolidationTargets>("/memory/consolidation/preview", { model });
export const saveConsolidationSettings = (change: ConsolidationChange) =>
  put<ConsolidationView>("/memory/consolidation", change);

export type MemoryKind = "preference" | "fact" | "decision" | "constraint";

export interface MemoryRecord {
  id: string;
  kind: MemoryKind;
  content: string;
  origin: "conversation" | "manual" | "unknown";
  version?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryOverview {
  enabled: boolean;
  autoRemember?: boolean;
  records: MemoryRecord[];
}

export const setAutoRemember = (enabled: boolean) =>
  put<MemoryOverview>("/memory/auto-remember", { enabled });

export const upgradeMemory = () => post<MemoryOverview>("/memory/upgrade", { confirm: true });

export const getMemorySource = (target: MemoryTarget) =>
  post<{ type: "conversation"; threadId: string; userMessageId: string; title: string } | { type: "manual" }>("/memory/source", target);

export interface MemoryEvidence {
  id: string;
  version: number | string;
  date: string;
  text: string;
  period: "current" | "past" | "message";
  source: { type: "manual" } | { type: "conversation"; threadId: string; userMessageId: string };
}

export interface MemoryAnswer {
  kind: "insufficient" | "matches" | "answer" | "unavailable";
  revision: string;
  sources: MemoryEvidence[];
  calculation?: { minutes: number; rate: number; total: number };
}

export const askMemory = (question: string, signal: AbortSignal) =>
  post<MemoryAnswer>("/memory/ask", { question }, { signal, timeout: 70000 });

export const verifyMemoryAnswer = (answer: MemoryAnswer, signal: AbortSignal) =>
  post<{ valid: true }>(
    "/memory/verify",
    {
      revision: answer.revision,
      sources: answer.sources.map(({ id, version, period, source }) => ({
        id,
        version,
        period,
        source,
      })),
    },
    { signal },
  );

export const getMemoryOverview = () => get<MemoryOverview>("/memory");

export const updateMemorySettings = (enabled: boolean) =>
  put<MemoryOverview>("/memory/settings", { enabled });

export const createMemory = (input: { kind: MemoryKind; content: string }) =>
  post<MemoryOverview>("/memory", input);

export const updateMemory = (id: string, input: { kind: MemoryKind; content: string }) =>
  patch<MemoryOverview>(`/memory/${encodeURIComponent(id)}`, input);

export const deleteMemory = (id: string) =>
  del<MemoryOverview>(`/memory/${encodeURIComponent(id)}`);

export interface MemoryTarget {
  id: string;
  expectedVersion: number;
}

type MemoryValue = Pick<MemoryRecord, "kind" | "content">;

export type MemoryChange = { operationId: string } & (
  | ({ action: "create" } & MemoryValue)
  | ({ action: "replace" } & MemoryTarget & MemoryValue)
  | ({ action: "forget"; expectedAffected?: MemoryPreview["affected"] } & MemoryTarget)
  | { action: "undo"; receiptId: string }
);

export interface MemoryReceipt {
  receiptId: string;
  operationId: string;
  action: MemoryChange["action"];
  id: string;
  version: number;
  active: boolean;
}

export interface MemoryPreview {
  id: string;
  version: number;
  versions: number[];
  sourceCount: number;
  affected?: Array<{ id: string; version: number }>;
}

export const previewMemoryChange = (target: MemoryTarget) =>
  post<MemoryPreview>("/memory/preview", target);

// Keep the same operationId when retrying a request after a lost response.
export const changeMemory = (input: MemoryChange) =>
  post<MemoryReceipt>("/memory/changes", input);
