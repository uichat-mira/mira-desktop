import { randomUUID } from "node:crypto";
import {
  AtlasError,
  DEFAULT_RETRIEVAL_POLICY,
  DOCUMENT_LIMITS,
  DOCUMENT_PAGE_LIMITS,
  RETRIEVAL_LIMITS,
  UNCATEGORIZED_COLLECTION,
  type CollectionRecord,
  type RetrievalPolicy,
  type DocumentMutationOutcome,
  type DocumentRecord,
  type IndexJob,
  type JobStatus,
} from "@ui-chat-mira/atlas";
import type { AtlasHost } from "./host.js";

const MAX_DOCUMENT_ID_CHARS = 200;
const MAX_COLLECTION_ID_CHARS = 200;

export type ImportOrigin = "upload" | "paste" | "create";

export interface ImportItemResult {
  index: number;
  ok: boolean;
  origin?: ImportOrigin;
  document?: ReturnType<typeof documentSummary>;
  created?: boolean;
  contentChanged?: boolean;
  job?: IndexJob | null;
  error?: { code: string; message: string };
}

/** Fixed, secret-free messages. Route details never echo source content. */
const SAFE_MESSAGES: Record<string, string> = {
  INVALID_ARGUMENT: "Invalid Atlas management request",
  NOT_FOUND: "Atlas object not found",
  CONFLICT: "Atlas operation conflicts with current state",
  SOURCE_CHANGED: "Document changed; reload before editing",
  SCOPE_NOT_ACCESSIBLE: "Requested Atlas scope is unavailable",
  EMBEDDING_NOT_CONFIGURED: "Atlas model is not configured or authorized",
  EMBEDDING_FAILED: "Atlas embedding request failed",
  INDEX_NOT_READY: "Atlas index is not ready",
  INDEX_FINGERPRINT_MISMATCH: "Atlas index does not match the configured model",
  INDEX_REQUEST_SUPERSEDED: "Atlas index request was superseded",
  INDEX_TARGET_SUPERSEDED: "Atlas index target was superseded",
  CANCELLED: "Atlas index operation was cancelled",
  NATIVE_TASK_FAILED: "Atlas native index task failed",
  INTERRUPTED: "Atlas operation was interrupted",
  DATA_INTEGRITY: "Atlas data integrity check failed",
  DATABASE_IDENTITY_MISMATCH: "Atlas database identity mismatch",
  UNSUPPORTED_SCHEMA_VERSION: "Atlas database schema is not supported",
  INTERNAL: "Atlas operation failed",
};

export function safeAtlasError(error: unknown): { code: string; message: string } {
  const code = error instanceof AtlasError ? error.code : "INTERNAL";
  return { code, message: SAFE_MESSAGES[code] ?? SAFE_MESSAGES.INTERNAL };
}

export function atlasErrorStatus(code: string): number {
  switch (code) {
    case "INVALID_ARGUMENT":
      return 400;
    case "NOT_FOUND":
      return 404;
    case "SCOPE_NOT_ACCESSIBLE":
      return 403;
    case "CONFLICT":
    case "SOURCE_CHANGED":
    case "INDEX_FINGERPRINT_MISMATCH":
    case "INDEX_REQUEST_SUPERSEDED":
    case "INDEX_TARGET_SUPERSEDED":
    case "CANCELLED":
    case "INDEX_NOT_READY":
      return 409;
    case "EMBEDDING_NOT_CONFIGURED":
    case "INTERRUPTED":
      return 503;
    case "EMBEDDING_FAILED":
      return 502;
    default:
      return 500;
  }
}

function documentSummary(document: DocumentRecord) {
  return {
    id: document.id,
    collectionId: document.collectionId,
    title: document.title,
    sourcePath: document.sourcePath,
    origin: document.origin,
    mediaType: document.mediaType,
    contentVersion: document.contentVersion,
    status: document.status,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

function publicDocument(document: DocumentRecord) {
  const { normalizedText: _normalizedText, contentHash: _contentHash, ...rest } = document;
  return rest;
}

function outcomeView(outcome: DocumentMutationOutcome) {
  return {
    ...documentSummary(outcome.document),
    created: outcome.created,
    contentChanged: outcome.contentChanged,
    job: outcome.job ? safeJob(outcome.job) : null,
  };
}

function safeJob(job: IndexJob) {
  return {
    ...job,
    // Business receipts only; provider bodies never enter the response.
    failureReason: job.failureCode ? (SAFE_MESSAGES[job.failureCode] ?? SAFE_MESSAGES.INTERNAL) : null,
  };
}

function invalid(message: string): never {
  throw new AtlasError("INVALID_ARGUMENT", message);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function optionalText(value: unknown, label: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) invalid(`${label} must be a non-empty string`);
  if (value.length > max) invalid(`${label} is too long`);
  return value;
}

function optionalDescription(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 2000) invalid("description is invalid");
  return value;
}

function requiredText(value: unknown, label: string, max: number): string {
  const text = optionalText(value, label, max);
  if (text === undefined) invalid(`${label} is required`);
  return text;
}

function optionalStringArray(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((tag) => typeof tag !== "string")) {
    invalid("tags must be a string array");
  }
  return value;
}

function parseStatus(value: unknown): "active" | "disabled" {
  if (value !== "active" && value !== "disabled") invalid("status must be active or disabled");
  return value;
}

function validateContent(content: unknown): string {
  if (typeof content !== "string") invalid("content must be a string");
  if (content.length > DOCUMENT_LIMITS.maxContentChars) invalid("content exceeds the character limit");
  if (Buffer.byteLength(content, "utf8") > DOCUMENT_LIMITS.maxContentBytes) {
    invalid("content exceeds the byte limit");
  }
  // Reject unpaired surrogates that would silently become replacement bytes.
  if (Buffer.from(content, "utf8").toString("utf8") !== content) invalid("content must be valid UTF-8");
  return content;
}

function mediaTypeForFileName(fileName: string): "text/markdown" | "text/plain" {
  const dot = fileName.lastIndexOf(".");
  const extension = dot >= 0 ? fileName.slice(dot).toLowerCase() : "";
  if (extension === ".md" || extension === ".markdown") return "text/markdown";
  if (extension === ".txt") return "text/plain";
  invalid("only .md, .markdown and .txt files are supported");
}

function fileNameOnly(value: unknown): string {
  const fileName = requiredText(value, "fileName", DOCUMENT_LIMITS.maxFileNameChars);
  if (fileName.includes("/") || fileName.includes("\\")) {
    invalid("fileName must be a bare name, not a server path");
  }
  return fileName;
}

function parseOrigin(value: unknown): ImportOrigin {
  if (value === "upload" || value === "paste" || value === "create") return value;
  invalid("origin must be upload, paste or create");
}

function parseImportItem(raw: unknown) {
  const item = record(raw, "import item");
  const origin = parseOrigin(item.origin);
  const documentId =
    item.documentId === undefined
      ? undefined
      : requiredText(item.documentId, "documentId", MAX_DOCUMENT_ID_CHARS);
  const collectionId =
    item.collectionId === undefined
      ? undefined
      : requiredText(item.collectionId, "collectionId", MAX_COLLECTION_ID_CHARS);
  const content = validateContent(item.content);

  if (origin === "upload") {
    if (item.fileName === undefined) invalid("upload requires a fileName");
    const fileName = fileNameOnly(item.fileName);
    const mediaType = mediaTypeForFileName(fileName);
    const title = item.title === undefined
      ? fileName.replace(/\.[^.]+$/, "") || fileName
      : requiredText(item.title, "title", DOCUMENT_LIMITS.maxTitleChars);
    return {
      origin,
      content,
      title,
      mediaType,
      sourcePath: fileName,
      documentId,
      collectionId,
    };
  }

  if (item.fileName !== undefined) invalid("paste/create must not carry a fileName");
  const title = requiredText(item.title, "title", DOCUMENT_LIMITS.maxTitleChars);
  const mediaType = item.mediaType === undefined ? "text/plain" : item.mediaType;
  if (mediaType !== "text/plain" && mediaType !== "text/markdown") invalid("mediaType is not supported");
  return {
    origin,
    content,
    title,
    mediaType,
    // Pasted/created sources have no external path. Never fabricate one.
    sourcePath: "",
    documentId,
    collectionId,
  };
}

export class AtlasAdminService {
  constructor(private readonly host: AtlasHost) {}

  /** Idempotent bootstrap after the host opens. */
  async initialize() {
    return this.host.access((runtime) => runtime.manager.ensureUncategorizedCollection());
  }

  async listCollections() {
    return this.host.access((runtime) =>
      runtime.store.read(() =>
        runtime.store.listCollections(true).map((collection) => ({
          ...collection,
          isSystem: collection.id === UNCATEGORIZED_COLLECTION.id,
          activeDocuments: runtime.store.countDocuments(collection.id, "active"),
          disabledDocuments: runtime.store.countDocuments(collection.id, "disabled"),
          deletedDocuments: runtime.store.countDocuments(collection.id, "deleted"),
        })),
      ),
    );
  }

  async createCollection(body: unknown) {
    const input = record(body, "collection");
    if (input.id !== undefined || input.status !== undefined) invalid("id and status are not accepted");
    const collection = await this.host.mutate((runtime) =>
      runtime.manager.createCollection({
        name: requiredText(input.name, "name", 200),
        description: input.description === undefined ? undefined : optionalDescription(input.description),
        tags: optionalStringArray(input.tags),
      }),
    );
    return this.collectionView(collection);
  }

  async updateCollection(id: string, body: unknown) {
    const input = record(body, "collection patch");
    if (input.id !== undefined) invalid("id is not accepted");
    const patch = {
      ...(input.name === undefined ? {} : { name: requiredText(input.name, "name", 200) }),
      ...(input.description === undefined ? {} : { description: optionalDescription(input.description) }),
      ...(input.tags === undefined ? {} : { tags: optionalStringArray(input.tags) }),
      ...(input.status === undefined ? {} : { status: parseStatus(input.status) }),
    };
    const collection = await this.host.mutate((runtime) => runtime.manager.updateCollection(id, patch));
    return this.collectionView(collection);
  }

  async setCollectionEnabled(id: string, enabled: boolean) {
    const collection = await this.host.mutate((runtime) =>
      enabled ? runtime.manager.enableCollection(id) : runtime.manager.disableCollection(id),
    );
    return this.collectionView(collection);
  }

  async deleteCollection(id: string) {
    await this.host.mutate((runtime) => runtime.manager.deleteCollection(id));
    return { id, deleted: true };
  }

  private collectionView(collection: CollectionRecord) {
    return { ...collection, isSystem: collection.id === UNCATEGORIZED_COLLECTION.id };
  }

  async getRetrievalPolicy() {
    return this.host.access((runtime) => this.retrievalView(runtime.manager.retrievalPolicy()));
  }

  async saveRetrievalPolicy(body: unknown) {
    return this.host.access((runtime) =>
      this.retrievalView(runtime.manager.updateRetrievalPolicy(body)),
    );
  }

  async resetRetrievalPolicy() {
    return this.host.access((runtime) => this.retrievalView(runtime.manager.resetRetrievalPolicy()));
  }

  private retrievalView(policy: RetrievalPolicy) {
    return {
      policy,
      defaults: { ...DEFAULT_RETRIEVAL_POLICY },
      limits: { ...RETRIEVAL_LIMITS },
    };
  }

  async listDocuments(query: {
    collectionId?: string;
    includeDeleted?: boolean;
    q?: string;
    indexStatus?: string;
    limit?: string;
    cursor?: string;
  }) {
    let limit: number | undefined;
    if (query.limit !== undefined) {
      if (!/^[0-9]+$/.test(query.limit)) invalid("limit must be a positive integer");
      limit = Number(query.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > DOCUMENT_PAGE_LIMITS.maxLimit) {
        invalid(`limit must be an integer from 1 to ${DOCUMENT_PAGE_LIMITS.maxLimit}`);
      }
    }
    let indexStatus: "indexed" | "pending" | "excluded" | undefined;
    if (query.indexStatus !== undefined) {
      if (
        query.indexStatus !== "indexed" &&
        query.indexStatus !== "pending" &&
        query.indexStatus !== "excluded"
      ) {
        invalid("indexStatus must be indexed, pending or excluded");
      }
      indexStatus = query.indexStatus;
    }
    if (query.cursor !== undefined && query.cursor.length > 1024) invalid("cursor is invalid");
    return this.host.access((runtime) =>
      runtime.manager.listDocumentSummaries({
        collectionId: query.collectionId,
        includeDeleted: query.includeDeleted,
        q: query.q,
        indexStatus,
        limit,
        cursor: query.cursor,
      }),
    );
  }

  async documentDetail(id: string) {
    const detail = await this.host.access((runtime) => runtime.manager.documentDetail(id));
    return {
      document: publicDocument(detail.document),
      indexStatus: detail.indexStatus,
      versions: detail.versions,
    };
  }

  async documentVersion(id: string, version: number) {
    if (!Number.isSafeInteger(version) || version < 1) invalid("version must be a positive integer");
    const record = await this.host.access((runtime) => runtime.manager.documentVersion(id, version));
    const { normalizedText: _normalizedText, ...rest } = record;
    return rest;
  }

  async importDocuments(body: unknown) {
    const input = record(body, "import request");
    if (!Array.isArray(input.items) || input.items.length === 0) invalid("items must be a non-empty array");
    if (input.items.length > DOCUMENT_LIMITS.maxBatchItems) invalid("too many import items");
    const uncategorized = await this.initialize();
    const results: ImportItemResult[] = [];
    for (const [index, raw] of input.items.entries()) {
      try {
        const parsed = parseImportItem(raw);
        const outcome = await this.host.mutate((runtime) =>
          runtime.manager.importDocument({
            id: parsed.documentId ?? randomUUID(),
            collectionId: parsed.collectionId ?? uncategorized.id,
            title: parsed.title,
            sourcePath: parsed.sourcePath,
            origin: parsed.origin,
            mediaType: parsed.mediaType,
            content: parsed.content,
          }),
        );
        results.push({
          index,
          ok: true,
          origin: parsed.origin,
          document: documentSummary(outcome.document),
          created: outcome.created,
          contentChanged: outcome.contentChanged,
          job: outcome.job ? safeJob(outcome.job) : null,
        });
      } catch (error) {
        results.push({ index, ok: false, error: safeAtlasError(error) });
      }
    }
    return {
      results,
      succeeded: results.filter((result) => result.ok).length,
      failed: results.filter((result) => !result.ok).length,
    };
  }

  async editDocument(id: string, body: unknown) {
    const input = record(body, "document patch");
    if (input.collectionId !== undefined || input.sourcePath !== undefined) {
      invalid("cross-collection moves and source path changes are not supported");
    }
    const expectedVersion = input.expectedVersion;
    if (typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
      invalid("expectedVersion must be a positive integer");
    }
    const patch = {
      ...(input.title === undefined ? {} : { title: requiredText(input.title, "title", DOCUMENT_LIMITS.maxTitleChars) }),
      ...(input.mediaType === undefined ? {} : { mediaType: String(input.mediaType) }),
      ...(input.content === undefined ? {} : { content: validateContent(input.content) }),
    };
    const outcome = await this.host.mutate((runtime) =>
      runtime.manager.editDocument(id, patch, { expectedVersion }),
    );
    return outcomeView(outcome);
  }

  async setDocumentEnabled(id: string, enabled: boolean) {
    const outcome = await this.host.mutate((runtime) =>
      enabled ? runtime.manager.enableDocument(id) : runtime.manager.disableDocument(id),
    );
    return outcomeView(outcome);
  }

  async deleteDocument(id: string) {
    const outcome = await this.host.mutate((runtime) => runtime.manager.deleteDocument(id));
    return outcomeView(outcome);
  }

  async search(body: unknown) {
    const input = record(body, "search request");
    const query = requiredText(input.query, "query", 2_000);
    let scope: { type: "global" } | { type: "collections"; ids: string[] } | undefined;
    if (input.scope !== undefined) {
      const raw = record(input.scope, "scope");
      if (raw.type === "global") scope = { type: "global" };
      else if (raw.type === "collections") {
        if (!Array.isArray(raw.ids) || raw.ids.length < 1 || raw.ids.length > 50 || raw.ids.some((id) => typeof id !== "string" || !id.trim() || id.length > MAX_COLLECTION_ID_CHARS)) {
          invalid("scope.ids must be a string array");
        }
        scope = { type: "collections", ids: raw.ids.map((id) => String(id)) };
      } else invalid("scope.type must be global or collections");
    }
    const limit = input.limit;
    if (limit !== undefined && (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 20)) invalid("limit must be an integer from 1 to 20");
    return this.host.access((runtime) => runtime.reader.search({ query, scope, limit }));
  }

  async read(body: unknown) {
    const input = record(body, "read request");
    const read = {
      documentId: requiredText(input.documentId, "documentId", MAX_DOCUMENT_ID_CHARS),
      chunkId: optionalText(input.chunkId, "chunkId", MAX_DOCUMENT_ID_CHARS),
      maxChars: input.maxChars === undefined ? undefined : Number(input.maxChars),
      startOffset: input.startOffset === undefined ? undefined : Number(input.startOffset),
      documentVersion:
        input.documentVersion === undefined ? undefined : Number(input.documentVersion),
    };
    if (read.maxChars !== undefined && !Number.isFinite(read.maxChars)) invalid("maxChars must be a number");
    if (read.startOffset !== undefined && !Number.isFinite(read.startOffset)) invalid("startOffset must be a number");
    if (read.documentVersion !== undefined && !Number.isFinite(read.documentVersion)) {
      invalid("documentVersion must be a number");
    }
    return this.host.access((runtime) => runtime.reader.read(read));
  }

  async indexStatus() {
    const status = await this.host.access((runtime) => runtime.manager.indexStatus(false));
    const { integrity: _integrity, ...database } = status.database;
    return {
      database: { ...database, dbPath: this.host.dbPath },
      corpusVersion: status.corpusVersion,
      indexTarget: status.indexTarget,
      activeGeneration: status.activeGeneration,
      collections: status.collections,
      documents: status.documents,
      jobs: status.jobs,
      recentJobs: status.recentJobs.map(safeJob),
      driverFailure: this.host.lastDriverFailure,
    };
  }

  async jobs(status?: string) {
    if (status !== undefined && !["queued", "dispatched", "succeeded", "failed"].includes(status)) {
      invalid("invalid job status");
    }
    const jobs = await this.host.access((runtime) =>
      runtime.manager.inspectJobs(status === undefined ? undefined : (status as JobStatus)),
    );
    return jobs.map((job) => ({
      ...safeJob(job),
      nativeTask: job.nativeTask,
    }));
  }

  async rebuild() {
    const result = await this.host.mutate((runtime) => runtime.manager.requestIndex());
    return { ...result, job: safeJob(result.job) };
  }

  resume() {
    return this.host.resumeIndex();
  }

  async cancel() {
    return this.host.cancelIndex();
  }

  async retry(jobId: string) {
    const job = await this.host.mutate((runtime) => runtime.manager.retryJob(jobId));
    return safeJob(job);
  }
}
