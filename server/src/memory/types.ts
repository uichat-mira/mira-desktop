export type MemoryKind = "preference" | "fact" | "decision" | "constraint";

export interface ConversationMemorySource {
  type: "conversation";
  threadId: string;
  userMessageId: string;
  assistantMessageId: string;
  revision?: number;
}

export interface ManualMemorySource {
  type: "manual";
  operationId: string;
}

export type MemorySource = ConversationMemorySource | ManualMemorySource;

export type MemoryReference = { id: string; version: number };

export interface MemoryRecord {
  // Read projection only. The original learning receipt stays in the version store.
  learned?: true;
  // Each group is independently sufficient. Every member of a group is required.
  support?: MemoryReference[][];
  expiresAt?: string;
  version?: number;
  id: string;
  kind: MemoryKind;
  content: string;
  sources: MemorySource[];
  createdAt: string;
  updatedAt: string;
}

export type MemoryPatchProposal =
  | {
      operation: "create";
      kind: MemoryKind;
      content: string;
      confidence: number;
      reason: string;
    }
  | {
      operation: "replace";
      targetId: string;
      kind: MemoryKind;
      content: string;
      confidence: number;
      reason: string;
    }
  | {
      operation: "delete";
      targetId: string;
      confidence: number;
      reason: string;
    };

export type ValidatedMemoryPatch =
  | {
      operation: "create";
      record: MemoryRecord;
      reason: string;
    }
  | {
      operation: "replace";
      targetId: string;
      record: MemoryRecord;
      reason: string;
    }
  | {
      operation: "delete";
      targetId: string;
      reason: string;
    };

export interface ConsolidationInput {
  userId: number;
  source: ConversationMemorySource;
  userText: string;
  assistantText: string;
  existing: MemoryRecord[];
}

export interface MemoryConsolidator {
  propose(input: ConsolidationInput): Promise<MemoryPatchProposal[]>;
}

export interface MemoryTurnLedger {
  has(userId: number, source: ConversationMemorySource): Promise<boolean>;
  mark(userId: number, source: ConversationMemorySource): Promise<void>;
}

export interface MemorySettings {
  enabled: boolean;
  autoRemember?: boolean;
}

export interface MemoryAccessState {
  enabled: boolean;
  autoRemember: boolean;
  access: string;
  writeBarrier?: string;
  learningEpoch?: string;
}

export interface MemoryProjectionState extends MemoryAccessState {
  current: MemoryRecord[];
  excluded: MemoryRecord[];
  historical: MemoryRecord[];
}

export interface MemoryContextSnapshot {
  content: string;
  updatedAt: string | null;
  recordCount: number;
}

export interface MemoryApplyResult {
  created: number;
  replaced: number;
  deleted: number;
}

export interface MemoryOverviewRecord {
  id: string;
  kind: MemoryKind;
  content: string;
  origin: MemorySource["type"] | "unknown";
  version?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryOverview {
  enabled: boolean;
  autoRemember?: boolean;
  records: MemoryOverviewRecord[];
}

export type MemoryTarget = { id: string; expectedVersion: number };

export type MemoryChange = { operationId: string } & (
  | { action: "create"; kind: MemoryKind; content: string }
  | ({ action: "replace"; kind: MemoryKind; content: string } & MemoryTarget)
  | ({ action: "forget"; expectedAffected?: MemoryReference[] } & MemoryTarget)
  | { action: "undo"; receiptId: string }
);

// Supplied by the trusted host, never by public manual CRUD.
export type MemoryConversationChange =
  | Extract<MemoryChange, { action: "forget" }>
  | (Extract<MemoryChange, { action: "create" | "replace" }> &
      Pick<MemoryRecord, "support" | "expiresAt">);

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
  affected?: MemoryReference[];
}

export class MemoryChangeError extends Error {
  constructor(readonly code: "conflict" | "missing" | "invalid" | "unavailable") {
    super(`Memory change: ${code}`);
  }
}
