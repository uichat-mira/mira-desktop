import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";
import type { ContextBudgetAudit } from "@/services/context-budget/index";
import type { SandboxOutputEncoding } from "@/harness/sandbox/contract";
import type { ToolInvocationFailureCode, ToolDefinition, ToolEvidence, StructuredInvocationErrorDetail } from "@/tools/core/definitions";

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

/** Persisted historical invocation shape, never an executable native ToolTask. */
interface HistoricalFrozenToolCall {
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

interface HistoricalToolCallRequest {
  toolId: string;
  args: Record<string, unknown>;
  inputHash: string;
  source: "planner_selection" | "llm_tool_call";
  origin?: "skill_agent";
  skillId?: string;
  createdAt: string;
}

type HistoricalAgentToolCall = HistoricalFrozenToolCall | HistoricalToolCallRequest;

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

export interface AgentToolExposureState {
  exposedTools: string[];
  toolMeta: AgentToolMeta[];
  /** Ready, authorized envelope; Pi owns subsequent native schema visibility. */
  eligibleTools?: string[];
}

export interface AgentRequestedToolGroupHint {
  groupId: string;
  groupLabel: string;
  groupDescription: string;
  toolIds: string[];
  exposedToolIds: string[];
  status: "available" | "unavailable" | "unknown";
}

export interface AgentWorkspaceOutputDeclaration {
  sourceRelativePath: string;
  lifecycle: "temporary" | "final";
  mimeType?: string | null;
}

/** Persisted application Run input. Historical JSON is read as stored; old
 * executor metadata does not become a native execution request. */
export interface AgentRunRuntimeInput {
  /** Host admission, never accepted from model or HTTP request fields. */
  memoryScope?: import("@/memory/memory-access").MemoryScope & { access?: string };
  /** Only host-admitted desktop tasks have an expression snapshot. */
  persona?: import("./persona-expression").PersonaSnapshot;
  /** Frozen local identity and revocable grant, independent of the current selection. */
  roleBinding?: {
    roleId: string;
    grant: string;
    revisionId: string;
    name: string;
    avatarId: string | null;
  };
  scheduleSource?: import("@/schedules/authority").ScheduleSource;
  channelAccess?: import("@/integrations/pi-channel/bindings").ChannelAccess;
  messages: NormalizedChatMessage[];
  requestContextMessages?: NormalizedChatMessage[];
  params?: Record<string, unknown>;
  workspaceRoot?: string | null;
  requestedToolGroupIds?: string[];
  durableCandidate?: true;
  // Frozen at admission. Historical Durable runs without this field enabled Child.
  durableChildEnabled?: boolean;
  /** Frozen account-owned Pi provider identity, never credentials. */
  contextPreferences?: import("@ui-chat-mira/core/context-preferences").ContextPreferenceLayers;
  nativeModelProvider?: string;
  /** Original local Desktop login. A live session is still required to draft or confirm. */
  /** Set only by the local Desktop send path, never by a Host append. */
  desktopOrigin?: true;
  localScheduleAuthor?: { profileId: string; sessionId: string };
  nativeExecution?: import("./execution-settings").NativeExecutionPolicy;
  nativeEffort?: { main:import("@ui-chat-mira/core/agent-effort").AgentEffort; child?:import("@ui-chat-mira/core/agent-effort").AgentEffort };
  // Historical data only, retained for existing stored Run records.
  knowledgeBaseId?: string | null;
  intentConfig?: unknown;
  workspaceOutputs?: AgentWorkspaceOutputDeclaration[];
  checkpoint?: unknown;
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
  /** Historical read-only fields; neither grants native execution authority. */
  selectedToolId?: string;
  pendingToolCall?: HistoricalAgentToolCall;
  lastToolExecution?: AgentToolExecutionResult;
  assistantMessageId?: string;
  assistantParentId?: string | null;
  runtimeInput?: AgentRunRuntimeInput;
  createdAt: string;
  updatedAt: string;
}

/** Current Run updates never write the retired executor's historical state. */
export type AgentRunPatch = Partial<Omit<AgentRun,
  "id" | "createdAt" | "observations" | "pendingApproval" | "approvedInvocations" |
  "policyDecision" | "contextBudget" | "selectedToolId" | "pendingToolCall" | "lastToolExecution"
>>;

export interface AgentRunStore {
  create(input: {
    threadId: string;
    userId: number;
    goal: AgentGoal;
    assistantMessageId?: string;
    assistantParentId?: string | null;
    runtimeInput?: AgentRunRuntimeInput;
  }): AgentRun;
  get(runId: string): AgentRun | undefined;
  update(runId: string, patch: AgentRunPatch): AgentRun;
  complete(
    runId: string,
    patch: Omit<AgentRunPatch, "status"> & {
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
