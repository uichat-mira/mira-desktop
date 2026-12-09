import type { AssistantExecutionNodeEvent } from "@/services/chat-stream-events";
import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";
import type { RetrievedChunk } from "@/agent/legacy-retrieval-types";
import type { ContextBudgetAudit } from "@/services/context-budget/index";
import type { ProgressiveResolutionState } from "@/harness/progressive-resolution-state";
import type { SandboxOutputEncoding } from "@/harness/sandbox/contract";
import type { ToolInvocationFailureCode, ToolDefinition, ToolEvidence, StructuredInvocationErrorDetail } from "@/tools/core/definitions";
import type { ConversationArtifactReference } from "@/services/conversation-artifact.service";
import type {
  AgentIntentEmbeddingConfig,
  ToolIntentResult,
} from "./intent/types";

export type AgentRunStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_user"
  | "completed"
  | "failed"
  | "blocked"
  | "cancelled";

export type AgentRiskLevel = "low" | "medium" | "high";

export interface AgentGoal {
  id: string;
  text: string;
  successCriteria: string[];
  constraints: string[];
  riskLevel: AgentRiskLevel;
}

export interface AgentObservation {
  id: string;
  runId: string;
  stepId: string;
  status: "ok" | "partial" | "failed" | "blocked";
  facts: string[];
  errorMessage?: string;
  rawRef?: string;
  summary?: AgentEvidenceSummary;
  createdAt: string;
}

export interface AgentApprovalRequest {
  id: string;
  runId: string;
  stepId: string;
  toolId: string;
  toolCallId?: string;
  reason: string;
  input?: Record<string, unknown>;
  inputHash?: string;
  createdAt: string;
}

export interface AgentToolMeta {
  toolId: string;
  title: string;
  description: string;
  inputSchema?: ToolDefinition["inputSchema"];
  domain?: ToolDefinition["domain"];
  source?: ToolDefinition["source"];
  tags?: string[];
  capabilities?: ToolDefinition["capabilities"];
}

export interface PendingToolCall {
  id: string;
  toolId: string;
  args: Record<string, unknown>;
  reason?: string;
  inputHash: string;
  source: "planner";
  status: "frozen";
  toolMeta?: AgentToolMeta;
  createdAt: string;
}

export interface LegacyAgentToolCallRequest {
  toolId: string;
  args: Record<string, unknown>;
  inputHash: string;
  source: "planner_selection" | "llm_tool_call";
  /**
   * Compatibility marker for frozen invocations owned by a forked Skill Agent.
   * They participate in the existing approval persistence/resume contract but
   * must never be executed through the Parent Harness tool path.
   */
  origin?: "skill_agent";
  skillId?: string;
  createdAt: string;
}

export type AgentToolCallRequest =
  | PendingToolCall
  | LegacyAgentToolCallRequest;

export interface AgentApprovedInvocation {
  toolId: string;
  input: Record<string, unknown>;
  inputHash: string;
  approvedAt: string;
  approvalId: string;
}

export interface AgentPolicyDecision {
  type: "allow" | "require_approval" | "deny" | "skip" | "error";
  toolId?: string;
  inputHash?: string;
  reason: string;
}

export interface AgentToolExecutionResult {
  toolCallId?: string;
  toolId: string;
  inputHash?: string;
  args: Record<string, unknown>;
  invocationId?: string;
  status: "completed" | "failed" | "awaiting_approval" | "denied";
  failureKind?: "recoverable" | "terminal";
  failureCode?: ToolInvocationFailureCode;
  recoveryAttemptCount?: number;
  result?: unknown;
  evidence?: ToolEvidence;
  errorMessage?: string;
  invocationError?: StructuredInvocationErrorDetail;
  approval?: AgentApprovalRequest;
  summary?: AgentEvidenceSummary;
  startedAt: string;
  finishedAt: string;
}

export interface AgentRetrievalEvidence {
  knowledgeBaseId?: string | null;
  query: string;
  chunkCount: number;
  chunks: Array<{
    chunkId: string | number;
    documentName: string;
    score?: number;
      content: string;
  }>;
  summary?: AgentEvidenceSummary;
  createdAt: string;
}

export interface AgentEvidencePayload {
  observations: AgentObservation[];
  toolExecutions: AgentToolExecutionResult[];
  retrievals: AgentRetrievalEvidence[];
  latestSummary?: AgentEvidenceSummary;
}

export type AgentEvidenceReference =
  | `tool:${number}`
  | `retrieval:${number}`
  | `observation:${number}`;

export interface AgentCompletionProof {
  criterion: string;
  evidenceRefs: AgentEvidenceReference[];
}

/**
 * Frozen semantic handoff from Planner to Generate.
 * Planner owns the completion decision; Generate may only render this decision
 * from the explicitly referenced Evidence records.
 */
export interface AgentFinalizationPacket {
  type: "answer";
  reason: string;
  completionProof: AgentCompletionProof[];
  unresolvedGaps: string[];
}

export interface AgentReadListEvidenceData {
  kind: "list";
  path: string;
  entryCount: number;
  fileCount: number;
  directoryCount: number;
  symlinkCount?: number;
  entriesPreview: string[];
  offset?: number;
  nextOffset?: number;
  truncated: boolean;
}

export interface AgentReadEvidenceData {
  kind: "read";
  path: string;
  contentPreview: string;
  contentLength: number;
  truncated: boolean;
  mediaType?: "text" | "image";
  mimeType?: string;
  sizeBytes?: number;
  keySections?: string[];
  pagination?: {
    offset: number;
    limit?: number;
    returnedCount?: number;
    totalLines?: number;
    startLine?: number;
    endLine?: number;
    nextOffset?: number;
  };
}

export interface AgentGlobEvidenceData {
  kind: "glob";
  pattern: string;
  path: string;
  matchCount: number;
  matchedPaths: string[];
  matchesPreview: string[];
  offset?: number;
  nextOffset?: number;
  truncated: boolean;
}

export interface AgentGrepEvidenceData {
  kind: "grep";
  pattern: string;
  path: string;
  matchCount: number;
  matchedPaths: string[];
  matchesPreview: string[];
  provider: string;
  offset?: number;
  nextOffset?: number;
  truncated: boolean;
}

export type AgentWebSearchEvidenceData = {
  kind: "web_search";
  resultCount: number;
  topFindings: string[];
  citationsPreview: Array<{
    title: string;
    link: string;
  }>;
} & (
  | { queries: string[]; query?: never }
  | { query: string; queries?: never }
);

export interface AgentWebFetchEvidenceData {
  kind: "web_fetch";
  url: string;
  finalUrl: string;
  status: number;
  contentType?: string;
  contentKind: string;
  title?: string;
  byteLength: number;
  truncated: boolean;
  reason?: string;
  contentPreview: string;
}

export type AgentEvidenceResolution =
  | "true"
  | "false"
  | "unknown";

export interface AgentTerminalSessionEvidenceData {
  kind: "terminal_session";
  command: string;
  exitCode: number | null;
  processCompleted: boolean;
  commandSucceeded: AgentEvidenceResolution;
  stdoutPreview: string;
  stderrPreview: string;
  stdoutEncoding: SandboxOutputEncoding;
  stderrEncoding: SandboxOutputEncoding;
  timedOut: boolean;
  truncated: boolean;
  binaryDetected: boolean;
  violations: string[];
  outputInterpretable: boolean;
  unreadableReason?: string;
  continuationId?: string;
  continuationAvailable?: boolean;
  outputOffset?: number;
  outputEndOffset?: number;
  nextOutputOffset?: number;
  outputBytesAvailable?: number;
  outputLimitBytes?: number;
  commandCompleted?: boolean;
  state?: "running" | "completed" | "failed" | "cancelled";
  cleanupCompleted?: boolean;
  operation?: "status" | "stop";
}

export interface AgentRetrievalEvidenceData {
  kind: "retrieval";
  query: string;
  chunkCount: number;
  documentsPreview: string[];
}

export interface AgentObservationEvidenceData {
  kind: "observation";
  stepId: string;
  factsPreview: string[];
}

// Historical persisted-run compatibility only. No executable
// workspace_mutation tool remains registered after #235.
export interface AgentWorkspaceMutationEvidenceData {
  kind: "workspace_mutation";
  operation: "create" | "overwrite" | "replace" | "delete" | "move" | "unknown";
  targetPath?: string;
  destinationPath?: string;
  dryRun?: boolean;
  changed?: boolean;
  created?: boolean;
  replaced?: boolean;
  deleted?: boolean;
  moved?: boolean;
  runtimeToolId?: string;
  actionProfileId?: string;
}

export interface AgentFileMutationEvidenceData {
  kind: "file_mutation";
  operation: "write" | "edit" | "move" | "delete";
  targetPath: string;
  destinationPath?: string;
  changed: boolean;
  artifactId?: string;
  created?: boolean;
  overwritten?: boolean;
  editsApplied?: number;
  tolerantEdits?: number;
  movedType?: "file" | "directory";
  deletedType?: "file" | "directory";
  recursive?: boolean;
  bytesBefore?: number;
  bytesAfter?: number;
  diffAvailable?: boolean;
  diffPreview?: string;
  diffTruncated?: boolean;
  diffUnavailableReason?: string;
}

export interface AgentApplyPatchEvidenceData {
  kind: "file_mutation_patch";
  status: "completed" | "partial" | "failed";
  changed: boolean | "unknown";
  hunkCount: number;
  committedMutationCount: number;
  unappliedHunkCount: number;
  committedDeltaExact: boolean;
  artifactId?: string;
  failed?: Record<string, unknown>;
}

export interface AgentExternalMcpEvidenceData {
  kind: "external_mcp";
  serverId: string;
  remoteToolName: string;
  invocationStatus: "completed" | "failed";
  recoveryOccurred: boolean;
  resultPreview?: string;
}

// Historical persisted-run compatibility only. No executable
// edit_file tool remains registered after #235.
export interface AgentEditFileEvidenceData {
  kind: "edit_file";
  operation: "create" | "overwrite" | "replace" | "delete" | "move" | "unknown";
  targetPath?: string;
  dryRun?: boolean;
  changed?: boolean;
  created?: boolean;
  replaced?: boolean;
  deleted?: boolean;
  runtimeToolId?: string;
  actionProfileId?: string;
}

export type AgentEvidenceSummaryData =
  | AgentGenericStructuredEvidenceData
  | AgentReadListEvidenceData
  | AgentReadEvidenceData
  | AgentGlobEvidenceData
  | AgentGrepEvidenceData
  | AgentWebSearchEvidenceData
  | AgentWebFetchEvidenceData
  | AgentTerminalSessionEvidenceData
  | AgentRetrievalEvidenceData
  | AgentObservationEvidenceData
  | AgentExternalMcpEvidenceData
  | AgentFileMutationEvidenceData
  | AgentApplyPatchEvidenceData
  | AgentWorkspaceMutationEvidenceData
  | AgentEditFileEvidenceData;

export interface AgentGenericStructuredEvidenceData {
  kind: "generic_structured";
  preview: unknown;
  truncated: boolean;
  redacted: boolean;
  unsupported: boolean;
  itemCount?: number;
  total?: number;
  hasNextCursor?: boolean;
}

export interface AgentEvidenceSummary {
  source: "tool" | "retrieval" | "observation";
  status:
    | "completed"
    | "failed"
    | "partial"
    | "blocked"
    | "denied"
    | "timed_out"
    | "truncated"
    | "binaryDetected";
  toolId?: string;
  inputHash?: string;
  actionTaken: string;
  keyFindings: string[];
  facts?: string[];
  gaps?: string[];
  error?: string;
  data?: AgentEvidenceSummaryData;
  rawRef?: {
    evidenceIndex?: number;
    toolCallId?: string;
    invocationId?: string;
  };
}

export type AgentNextAction =
  | AgentFinalizationPacket
  | {
      type: "retrieve";
      query: string;
      reason: string;
    }
  | {
      /** Disclose one already-discoverable Skill's body through the governed Skill runtime. */
      type: "activate_skill";
      skillId: string;
      reason: string;
    }
  | {
      type: "use_tool";
      toolId: string;
      args: Record<string, unknown>;
      reason: string;
    }
  | {
      type: "ask_user";
      question: string;
      reason: string;
    }
  | {
      type: "error";
      reason: string;
    };

export interface AgentToolExposureState {
  exposedTools: string[];
  toolMeta: AgentToolMeta[];
  /**
   * Authoritative pre-ranking eligibility envelope for this run: every
   * runtime-ready, Harness-eligible capability before the ranked <=20
   * disclosure narrowing. It is the Parent authority+readiness surface a
   * delegated scope may build from. It is independent of `exposedTools`, which
   * stays the Parent's current disclosed/visible subset.
   */
  eligibleTools?: string[];
  requestedToolGroups?: AgentRequestedToolGroupHint[];
}

export interface AgentRequestedToolGroupHint {
  groupId: string;
  groupLabel: string;
  groupDescription: string;
  toolIds: string[];
  exposedToolIds: string[];
  status: "available" | "unavailable" | "unknown";
}

export interface AgentSchemaReplanDiagnostics {
  schemaError: string;
  toolId?: string;
  invalidAction?: Extract<AgentNextAction, { type: "use_tool" }>;
  attemptCount: number;
}

export interface AgentToolSchemaDisclosure {
  toolId: string;
  status: "disclosed";
  reason: string;
}

export interface CurrentTaskFrameConfirmedObject {
  type: "file" | "command" | "tool" | "script" | "knowledge" | "approval";
  id?: string;
  label: string;
  confidence?: number;
}

/**
 * Runtime-minimum task board for the current agent loop.
 * PlannerNode is the only runtime writer of goal/subtask/completion inference.
 * Executor nodes report objective facts through evidence and observations.
 * Generate/Evaluate nodes are read-only.
 */
export interface CurrentTaskFrame {
  /**
   * Stable top-level task objective. Runtime hydrates this from AgentGoal.text and
   * never derives it from a follow-up user reply or a mutable plan item.
   * Optional only for compatibility with task frames persisted before this field existed.
   */
  globalGoal?: string;
  currentGoal: string;
  currentSubtask?: string;
  currentBlocker?: string;
  confirmedObjects: CurrentTaskFrameConfirmedObject[];
  completionCriteria: string[];
  coveredProgress?: string[];
  remainingWork?: string[];
}

export type AgentExecutionObservationStatus =
  | "completed"
  | "failed_recoverable"
  | "failed_terminal"
  | "waiting_approval";

export type AgentExecutionObservationActionType =
  | "retrieve"
  | "tool"
  | "generate"
  | "approval";

export interface AgentExecutionObservation {
  id: string;
  source: "observation" | "tool_execution" | "approval" | "retrieval";
  actionType: AgentExecutionObservationActionType;
  status: AgentExecutionObservationStatus;
  createdAt: string;
  stepId?: string;
  toolId?: string;
  toolCallId?: string;
  inputHash?: string;
  argsPreview?: unknown;
  resultPreview?: unknown;
  summary?: AgentEvidenceSummary;
  facts?: string[];
  errorMessage?: string;
  errorCode?: string;
  recoverable?: boolean;
  suggestedNextActions?: string[];
  reason?: string;
}

export interface PlannerObservationRecoveryContext {
  source: "tool_failure" | "schema_replan" | "none";
  attemptCount: number;
  maxAttempts: number;
  exhausted: boolean;
  inputHash?: string;
  errorMessage?: string;
  failureKind?: "recoverable" | "terminal";
  schemaError?: string;
  toolId?: string;
  invalidAction?: Extract<AgentNextAction, { type: "use_tool" }>;
}

export interface PlannerObservationContext {
  currentTaskFrame?: CurrentTaskFrame;
  latestObservation?: AgentExecutionObservation;
  recentObservations: AgentExecutionObservation[];
  evidenceCatalog: Array<{
    ref: AgentEvidenceReference;
    source: "tool" | "retrieval" | "observation";
    status: string;
    label: string;
  }>;
  latestEvidenceSummary?: AgentEvidenceSummary;
  latestToolCall?: {
    toolId: string;
    args: Record<string, unknown>;
    inputHash?: string;
    status: AgentToolExecutionResult["status"];
    resultSummary?: AgentEvidenceSummary;
    failureKind?: AgentToolExecutionResult["failureKind"];
    failureCode?: AgentToolExecutionResult["failureCode"];
    retryCount: number;
  };
  recovery: PlannerObservationRecoveryContext;
  pendingApproval?: {
    toolId: string;
    inputHash?: string;
    reason: string;
  };
}

export interface AgentWorkspaceOutputDeclaration {
  sourceRelativePath: string;
  lifecycle: "temporary" | "final";
  mimeType?: string | null;
}

export interface AgentRun {
  id: string;
  threadId: string;
  userId: number;
  goal: AgentGoal;
  status: AgentRunStatus;
  observations: AgentObservation[];
  traceId: string;
  blockedReason?: string;
  terminalReason?: string;
  pendingApproval?: AgentApprovalRequest;
  approvedInvocations?: AgentApprovedInvocation[];
  policyDecision?: AgentPolicyDecision;
  contextBudget?: ContextBudgetAudit;
  /**
   * Legacy / trace / UI compatibility only.
   * It must not be treated as a tool execution entry.
   * Real execution must always use pendingToolCall.toolId.
   */
  selectedToolId?: string;
  pendingToolCall?: AgentToolCallRequest;
  lastToolExecution?: AgentToolExecutionResult;
  evidence?: AgentEvidencePayload;
  currentTaskFrame?: CurrentTaskFrame;
  finalizationPacket?: AgentFinalizationPacket;
  assistantMessageId?: string;
  assistantParentId?: string | null;
  runtimeInput?: Pick<
    AgentGraphInput,
    | "messages"
    | "requestContextMessages"
    | "params"
    | "knowledgeBaseId"
    | "intentConfig"
    | "workspaceRoot"
    | "workspaceOutputs"
    | "requestedToolGroupIds"
  > & {durableCandidate?:true; durableBudget?: { maxRequests: number; maxWallMs: number }};
  createdAt: string;
  updatedAt: string;
}

export interface AgentRunStore {
  create(input: {
    threadId: string;
    userId: number;
    goal: AgentGoal;
    assistantMessageId?: string;
    assistantParentId?: string | null;
    runtimeInput?: Pick<
      AgentGraphInput,
      | "messages"
      | "requestContextMessages"
      | "params"
      | "knowledgeBaseId"
      | "intentConfig"
      | "workspaceRoot"
      | "workspaceOutputs"
      | "requestedToolGroupIds"
    >;
  }): AgentRun;
  get(runId: string): AgentRun | undefined;
  update(runId: string, patch: Partial<Omit<AgentRun, "id" | "createdAt">>): AgentRun;
  addObservation(runId: string, observation: AgentObservation): AgentRun;
  complete(
    runId: string,
    patch: Partial<Omit<AgentRun, "id" | "createdAt" | "status">> & {
      status: Extract<
        AgentRun["status"],
        | "completed"
        | "failed"
        | "blocked"
        | "cancelled"
        | "waiting_approval"
        | "waiting_user"
      >;
    },
  ): AgentRun;
  configureRetention?(config: { maxEntries?: number; ttlMs?: number }): void;
  sweep?(): void;
  clear(): void;
}

export interface AgentGraphInput {
  runId: string;
  runControlLeaseId?: string;
  threadId: string;
  userId: number;
  goal: AgentGoal;
  messages: NormalizedChatMessage[];
  requestContextMessages?: NormalizedChatMessage[];
  params?: Record<string, unknown>;
  knowledgeBaseId?: string | null;
  intentConfig?: AgentIntentEmbeddingConfig;
  workspaceRoot?: string | null;
  workspaceOutputs?: AgentWorkspaceOutputDeclaration[];
  requestedToolGroupIds?: string[];
  approvedInvocations?: AgentApprovedInvocation[];
  policyDecision?: AgentPolicyDecision;
  /**
   * Legacy / trace / UI compatibility only.
   * Graph routing, policy approval and tool execution must not derive execution
   * from this field.
   */
  selectedToolId?: string;
  pendingToolCall?: AgentToolCallRequest;
  currentTaskFrame?: CurrentTaskFrame;
  finalizationPacket?: AgentFinalizationPacket;
  /**
   * Durable Progressive Resolution state restored from an approval checkpoint.
   * It carries capability disclosure visibility, resolution budget usage, and
   * the compact resolution/disclosure trace across a resume.
   */
  progressiveResolution?: ProgressiveResolutionState;
  maxIterations?: number;
  onExecutionNode?: (
    event: AssistantExecutionNodeEvent,
  ) => Promise<void> | void;
}

export interface AgentGraphOutput {
  answer: string;
  observations: AgentObservation[];
  evidence: AgentEvidencePayload;
  retrievedChunks: RetrievedChunk[];
  toolIntent?: ToolIntentResult;
  pendingApproval?: AgentApprovalRequest;
  policyDecision?: AgentPolicyDecision;
  /**
   * Legacy / trace / UI compatibility only.
   * This can be surfaced for diagnostics or UI continuity, but execution must
   * remain bound to pendingToolCall.toolId.
   */
  selectedToolId?: string;
  pendingToolCall?: AgentToolCallRequest;
  approvedInvocations?: AgentApprovedInvocation[];
  workspaceOutputs?: AgentWorkspaceOutputDeclaration[];
  conversationArtifacts?: ConversationArtifactReference[];
  lastToolExecution?: AgentToolExecutionResult;
  currentTaskFrame?: CurrentTaskFrame;
  finalizationPacket?: AgentFinalizationPacket;
  /** Durable Progressive Resolution state persisted for an approval resume. */
  progressiveResolution?: ProgressiveResolutionState;
  blockedReason?: string;
  terminalReason?: string;
  errorMessage?: string;
  errorSourceNodeId?: string;
  contextBudget?: ContextBudgetAudit;
  status: Extract<
    AgentRunStatus,
    "completed" | "failed" | "blocked" | "waiting_approval" | "waiting_user"
  >;
}
