/** Desktop-only read model. IDs are scoped to the owning Run and thread. */
export type TrajectoryBinding = {threadId:string;runId:string;assistantMessageId:string};
export type TrajectoryRun = TrajectoryBinding & {status:string;createdAt:string;updatedAt:string};
export type TrajectoryRunPage = {threadId:string;runs:TrajectoryRun[];next?:string};
export type TrajectoryRow = {
  id:string; order:number; conversationId:number;
  parentConversationId?:number; parentTaskId?:number;
  kind:"model"|"generation"|"tool"|"receipt"|"child";
  taskId?:number; entryId?:number; assistantEntryId?:number; callId?:string;
  toolId?:string; nativeTool?:string; status:string;
  provider?:string; model?:string; reportedTokens?:number|null;
  startedAt?:number; endedAt?:number; taskWallMs?:number;
  textPreview?:string; textTruncated?:boolean; chatTextIds?:string[];
  resultEntryId?:number; diagnosticCodes?:string[];
};
export type TrajectoryPage = TrajectoryBinding & {
  source:"live"|"history"; conversationId:number; rows:TrajectoryRow[];
  /** Creation order, not wall-clock or commit order. Empty filtered pages can have a continuation. */
  nextAfter?:number; reportedUsageTokens:number|null; usageCoverage:"reported_only";
};
export type TrajectoryContent = {state:"available"|"non_text"|"not_recorded";preview?:string;truncated?:boolean;omittedNonTextBlocks?:number};
export type TrajectoryDetail = TrajectoryBinding & {
  row:TrajectoryRow; arguments:TrajectoryContent; result:TrajectoryContent;
};
export type TrajectorySignal = TrajectoryBinding & {
  streamId:string; kind:"ready"|"changed"|"closed"; seq?:number;
};
