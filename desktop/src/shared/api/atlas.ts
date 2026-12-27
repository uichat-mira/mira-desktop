import { del, get, patch, post, put } from "../lib/request";

/**
 * Typed renderer client for the ATLAS-04B.1 management API.
 * Every operation maps to a real backend route; no local fallback data.
 */

export type AtlasCollectionStatus = "active" | "disabled";
export type AtlasDocumentStatus = "active" | "disabled" | "deleted";
export type AtlasDocumentIndexStatus = "indexed" | "pending" | "excluded";
export type AtlasDocumentOrigin = "unknown" | "upload" | "paste" | "create";
export type AtlasJobStatus = "queued" | "dispatched" | "succeeded" | "failed";

export interface AtlasCollection {
  id: string;
  name: string;
  description: string;
  tags: string[];
  status: AtlasCollectionStatus;
  createdAt: string;
  updatedAt: string;
  isSystem: boolean;
  activeDocuments: number;
  disabledDocuments: number;
  deletedDocuments: number;
}

export interface AtlasCollectionInput {
  name?: string;
  description?: string;
  tags?: string[];
  status?: AtlasCollectionStatus;
}

export interface AtlasDocumentSummary {
  id: string;
  collectionId: string;
  title: string;
  sourcePath: string;
  origin: AtlasDocumentOrigin;
  mediaType: "text/markdown" | "text/plain";
  contentVersion: number;
  status: AtlasDocumentStatus;
  createdAt: string;
  updatedAt: string;
  indexStatus: AtlasDocumentIndexStatus;
}

export interface AtlasDocumentListQuery {
  collectionId?: string;
  includeDeleted?: boolean;
  q?: string;
  indexStatus?: AtlasDocumentIndexStatus;
  limit?: number;
  cursor?: string;
}

export interface AtlasDocumentPage {
  items: AtlasDocumentSummary[];
  nextCursor: string | null;
}

export interface AtlasDocumentRecord extends Omit<AtlasDocumentSummary, "indexStatus"> {
  content: string;
}

export interface AtlasDocumentVersionSummary {
  version: number;
  contentHash: string;
  sourcePath: string;
  origin: AtlasDocumentOrigin;
  mediaType: "text/markdown" | "text/plain";
  createdAt: string;
  chars: number;
}

export interface AtlasDocumentDetail {
  document: AtlasDocumentRecord;
  indexStatus: AtlasDocumentIndexStatus;
  versions: AtlasDocumentVersionSummary[];
}

export interface AtlasDocumentVersionContent {
  documentId: string;
  version: number;
  content: string;
  contentHash: string;
  sourcePath: string;
  origin: AtlasDocumentOrigin;
  mediaType: "text/markdown" | "text/plain";
  createdAt: string;
}

export interface AtlasDocumentEditInput {
  expectedVersion: number;
  title?: string;
  mediaType?: "text/markdown" | "text/plain";
  content?: string;
}

export type AtlasImportOrigin = "upload" | "paste" | "create";

export interface AtlasImportUploadItem {
  origin: "upload";
  documentId?: string;
  fileName: string;
  title?: string;
  content: string;
  collectionId?: string;
}

export interface AtlasImportTextItem {
  origin: "paste" | "create";
  documentId?: string;
  title: string;
  content: string;
  mediaType?: "text/markdown" | "text/plain";
  collectionId?: string;
}

export type AtlasImportItem = AtlasImportUploadItem | AtlasImportTextItem;

export interface AtlasImportItemResult {
  index: number;
  ok: boolean;
  origin?: AtlasImportOrigin;
  document?: Omit<AtlasDocumentSummary, "indexStatus">;
  created?: boolean;
  contentChanged?: boolean;
  job?: AtlasIndexJob | null;
  error?: { code: string; message: string };
}

export interface AtlasImportResponse {
  results: AtlasImportItemResult[];
  succeeded: number;
  failed: number;
}

export interface AtlasMutationResult extends Omit<AtlasDocumentSummary, "indexStatus"> {
  created: boolean;
  contentChanged: boolean;
  job: AtlasIndexJob | null;
}

export interface AtlasEmbeddingDescriptor {
  id: string;
  model: string;
  dimensions: number;
  fingerprint: string;
}

export interface AtlasIndexTarget {
  descriptor: AtlasEmbeddingDescriptor;
  chunkStrategy: string;
}

export interface AtlasActiveGeneration {
  id: string;
  fingerprint: string;
  model: string;
  dimensions: number;
  chunkStrategy: string;
  corpusVersion: number;
  createdAt: string;
  chunks: number;
  stale: boolean;
}

export interface AtlasEmbeddingReceipt {
  texts: number;
  chunks: number;
  providerRequests: number;
  textsSent: number;
  cacheHits: number;
  embeddingMs: number;
}

export interface AtlasNativeTask {
  id: number;
  status: string;
  outcome: string | null;
  abortRequested: boolean;
  restarts: number;
}

export interface AtlasIndexJob {
  id: string;
  fingerprint: string;
  providerId: string;
  model: string;
  dimensions: number;
  chunkStrategy: string;
  status: AtlasJobStatus;
  attempt: number;
  generationId: string | null;
  nativeTaskId: number | null;
  embeddingReceipt: AtlasEmbeddingReceipt | null;
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
  failureCode: string | null;
  failureReason: string | null;
  nativeTask?: AtlasNativeTask | null;
}

export interface AtlasIndexStatus {
  database: {
    databaseId: string;
    dbPath: string;
    schemaVersion: number;
    sqliteVersion: string;
    sizeBytes: number;
  };
  corpusVersion: number;
  indexTarget: AtlasIndexTarget | null;
  activeGeneration: AtlasActiveGeneration | null;
  collections: { total: number; active: number; disabled: number };
  documents: {
    active: number;
    disabled: number;
    deleted: number;
    pending: number;
    indexed: number;
  };
  jobs: { queued: number; dispatched: number; succeeded: number; failed: number };
  recentJobs: AtlasIndexJob[];
  driverFailure: string | null;
}

export interface AtlasRebuildResult {
  job: AtlasIndexJob;
  created: boolean;
}

export interface AtlasResumeResult {
  requested: boolean;
  reason: "admitted" | "already-running" | "no-pending-work";
}

export interface AtlasCancelResult {
  cancellationRequested: boolean;
}

export interface AtlasSearchScopeCollections {
  type: "collections";
  ids: string[];
}

export type AtlasSearchScope = { type: "global" } | AtlasSearchScopeCollections;

export type AtlasRetrievalMode = "hybrid" | "lexical" | "vector";

export interface AtlasRetrievalPolicy {
  mode: AtlasRetrievalMode;
  lexicalWeight: number;
  vectorWeight: number;
  rrfK: number;
  candidateLimit: number;
  defaultLimit: number;
}

export interface AtlasRetrievalLimits {
  minWeight: number;
  maxWeight: number;
  maxRrfK: number;
  maxCandidateLimit: number;
  maxDefaultLimit: number;
}

export interface AtlasRetrievalView {
  policy: AtlasRetrievalPolicy;
  defaults: AtlasRetrievalPolicy;
  limits: AtlasRetrievalLimits;
}

export interface AtlasSearchResult {
  chunkId: string;
  documentId: string;
  collectionId: string;
  documentTitle: string;
  collectionName: string;
  documentVersion: number;
  ordinal: number;
  startOffset: number;
  endOffset: number;
  text: string;
  truncated: boolean;
  score: number;
  ranks: { lexical: number | null; vector: number | null };
}

export interface AtlasSearchResponse {
  results: AtlasSearchResult[];
  meta: {
    query: string;
    mode: AtlasRetrievalMode;
    resolvedScope: { type: "global" | "collections"; collectionIds: string[] };
    limit: number;
    limitSource: "caller" | "setting";
    index: {
      generationId: string;
      fingerprint: string;
      model: string;
      dimensions: number;
      chunkStrategy: string;
      stale: boolean;
    };
    fusion: {
      method: "rrf";
      rrfK: number;
      candidateLimit: number;
      weights: { lexical: number; vector: number };
    };
    policy: AtlasRetrievalPolicy;
    rerank: { configured: false; status: "not_configured" };
    generation: { calls: 0 };
    embedding: {
      required: boolean;
      providerId: string | null;
      model: string | null;
      dimensions: number | null;
      fingerprint: string | null;
      providerRequests: number;
      textsSent: number;
      cacheHits: number;
    };
    timings: { embeddingMs: number; lexicalMs: number; vectorMs: number; totalMs: number };
  };
}

export interface AtlasReadRequest {
  documentId: string;
  chunkId?: string;
  documentVersion?: number;
  startOffset?: number;
  maxChars?: number;
}

export interface AtlasReadResponse {
  document: {
    id: string;
    collectionId: string;
    title: string;
    sourcePath: string;
    mediaType: string;
    contentVersion: number;
    updatedAt: string;
  };
  chunk: {
    id: string;
    ordinal: number;
    startOffset: number;
    endOffset: number;
    text: string;
  } | null;
  content: string | null;
  truncated: boolean;
  maxChars: number;
  range: { startOffset: number; endOffset: number };
  nextOffset: number | null;
}

export type AtlasModelProvider = "builtin" | "cloudflare" | "openai-compatible";
export type AtlasModelStatus = "unconfigured" | "authorization-required" | "configured" | "unavailable";

export interface AtlasModelConfig {
  provider: AtlasModelProvider;
  model: string;
  dimensions: number;
  endpoint: string;
  allowCloudTextEgress: boolean;
  hasCredential: boolean;
}

export interface AtlasModelView {
  status: AtlasModelStatus;
  storageAvailable: boolean;
  config: AtlasModelConfig | null;
  providerFingerprint: string | null;
  changing: boolean;
}

export interface AtlasModelSaveInput {
  provider: AtlasModelProvider;
  model: string;
  dimensions: number;
  endpoint: string;
  credential?: string;
  allowCloudTextEgress: boolean;
}

export interface AtlasModelTestResult {
  ok: true;
  dimensions: number;
  fingerprint: string;
}

type AtlasReadOptions = { signal?: AbortSignal };

function readAtlasResource<T>(url: string, options?: AtlasReadOptions) {
  return options?.signal ? get<T>(url, { signal: options.signal }) : get<T>(url);
}

export async function listAtlasCollections(options?: AtlasReadOptions): Promise<AtlasCollection[]> {
  return readAtlasResource<AtlasCollection[]>("/atlas/collections", options);
}

export async function createAtlasCollection(input: { name: string; description?: string; tags?: string[] }): Promise<AtlasCollection> {
  return post<AtlasCollection>("/atlas/collections", input);
}

export async function updateAtlasCollection(id: string, input: AtlasCollectionInput): Promise<AtlasCollection> {
  return patch<AtlasCollection>(`/atlas/collections/${encodeURIComponent(id)}`, input);
}

export async function setAtlasCollectionEnabled(id: string, enabled: boolean): Promise<AtlasCollection> {
  return post<AtlasCollection>(
    `/atlas/collections/${encodeURIComponent(id)}/${enabled ? "enable" : "disable"}`,
  );
}

export async function deleteAtlasCollection(id: string): Promise<{ id: string; deleted: boolean }> {
  return del<{ id: string; deleted: boolean }>(`/atlas/collections/${encodeURIComponent(id)}`);
}

export async function listAtlasDocuments(
  params: AtlasDocumentListQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<AtlasDocumentPage> {
  const search = new URLSearchParams();
  if (params.collectionId) search.set("collectionId", params.collectionId);
  if (params.includeDeleted) search.set("includeDeleted", "true");
  if (params.q) search.set("q", params.q);
  if (params.indexStatus) search.set("indexStatus", params.indexStatus);
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.cursor) search.set("cursor", params.cursor);
  const suffix = search.toString();
  const url = `/atlas/documents${suffix ? `?${suffix}` : ""}`;
  return options.signal ? get<AtlasDocumentPage>(url, { signal: options.signal }) : get<AtlasDocumentPage>(url);
}

export async function importAtlasDocuments(items: AtlasImportItem[]): Promise<AtlasImportResponse> {
  return post<AtlasImportResponse>("/atlas/documents/import", { items });
}

export async function getAtlasDocument(id: string): Promise<AtlasDocumentDetail> {
  return get<AtlasDocumentDetail>(`/atlas/documents/${encodeURIComponent(id)}`);
}

export async function getAtlasDocumentVersion(id: string, version: number): Promise<AtlasDocumentVersionContent> {
  return get<AtlasDocumentVersionContent>(
    `/atlas/documents/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}`,
  );
}

export async function editAtlasDocument(id: string, input: AtlasDocumentEditInput): Promise<AtlasMutationResult> {
  return patch<AtlasMutationResult>(`/atlas/documents/${encodeURIComponent(id)}`, input);
}

export async function setAtlasDocumentEnabled(id: string, enabled: boolean): Promise<AtlasMutationResult> {
  return post<AtlasMutationResult>(
    `/atlas/documents/${encodeURIComponent(id)}/${enabled ? "enable" : "disable"}`,
  );
}

export async function deleteAtlasDocument(id: string): Promise<AtlasMutationResult> {
  return del<AtlasMutationResult>(`/atlas/documents/${encodeURIComponent(id)}`);
}

export async function searchAtlas(
  input: { query: string; scope?: AtlasSearchScope; limit?: number },
  options: { signal?: AbortSignal } = {},
): Promise<AtlasSearchResponse> {
  return post<AtlasSearchResponse>("/atlas/search", input, { signal: options.signal });
}

export async function readAtlas(
  input: AtlasReadRequest,
  options: { signal?: AbortSignal } = {},
): Promise<AtlasReadResponse> {
  return post<AtlasReadResponse>("/atlas/read", input, { signal: options.signal });
}

export async function getAtlasRetrieval(options?: AtlasReadOptions): Promise<AtlasRetrievalView> {
  return readAtlasResource<AtlasRetrievalView>("/atlas/retrieval", options);
}

export async function saveAtlasRetrieval(policy: AtlasRetrievalPolicy): Promise<AtlasRetrievalView> {
  return put<AtlasRetrievalView>("/atlas/retrieval", policy);
}

export async function resetAtlasRetrieval(): Promise<AtlasRetrievalView> {
  return post<AtlasRetrievalView>("/atlas/retrieval/reset");
}

export async function getAtlasIndexStatus(options?: AtlasReadOptions): Promise<AtlasIndexStatus> {
  return readAtlasResource<AtlasIndexStatus>("/atlas/index", options);
}

export async function listAtlasIndexJobs(status?: AtlasJobStatus, options?: AtlasReadOptions): Promise<AtlasIndexJob[]> {
  return readAtlasResource<AtlasIndexJob[]>(`/atlas/index/jobs${status ? `?status=${status}` : ""}`, options);
}

export async function rebuildAtlasIndex(): Promise<AtlasRebuildResult> {
  return post<AtlasRebuildResult>("/atlas/index/rebuild");
}

export async function resumeAtlasIndex(): Promise<AtlasResumeResult> {
  return post<AtlasResumeResult>("/atlas/index/resume");
}

export async function cancelAtlasIndex(): Promise<AtlasCancelResult> {
  return post<AtlasCancelResult>("/atlas/index/cancel");
}

export async function retryAtlasIndexJob(id: string): Promise<AtlasIndexJob> {
  return post<AtlasIndexJob>(`/atlas/index/jobs/${encodeURIComponent(id)}/retry`);
}

export async function getAtlasModel(options?: AtlasReadOptions): Promise<AtlasModelView> {
  return readAtlasResource<AtlasModelView>("/atlas/model", options);
}

export async function saveAtlasModel(input: AtlasModelSaveInput): Promise<AtlasModelView> {
  return put<AtlasModelView>("/atlas/model", input);
}

export async function testAtlasModel(): Promise<AtlasModelTestResult> {
  return post<AtlasModelTestResult>("/atlas/model/test");
}

export type AtlasAgentAccess = { state: string; agentEnabled: boolean };
export const getAtlasAgent = () => get<AtlasAgentAccess>("/atlas/agent");
export const checkAtlasAgent = () => post<AtlasAgentAccess>("/atlas/agent/check");
export const setAtlasAgent = (agentEnabled: boolean) => put<AtlasAgentAccess>("/atlas/agent", { agentEnabled });
