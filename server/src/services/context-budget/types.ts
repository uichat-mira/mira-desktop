// Legacy execution records retain the original policy names and audit shape.
export type ContextBudgetPolicyName =
  | "plain-chat"
  | "rag-chat"
  | "task-chat"
  | "agent-generate";

export interface ContextBudgetAuditSection {
  name: string;
  beforeTokens: number;
  afterTokens: number;
  action: "kept" | "trimmed" | "dropped";
  reason?: string;
}

export interface ContextBudgetAudit {
  policy: ContextBudgetPolicyName;
  model: string;
  providerCode: string;
  modelContextTokens: number;
  reservedOutputTokens: number;
  maxInputTokens: number;
  totalEstimatedTokensBefore: number;
  totalEstimatedTokensAfter: number;
  sections: ContextBudgetAuditSection[];
  warnings: string[];
}
