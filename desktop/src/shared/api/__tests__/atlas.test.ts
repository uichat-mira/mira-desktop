import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/request", () => ({
  del: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}));

import { del, get, patch, post, put } from "@/shared/lib/request";
import {
  cancelAtlasIndex,
  createAtlasCollection,
  deleteAtlasCollection,
  deleteAtlasDocument,
  editAtlasDocument,
  getAtlasDocument,
  getAtlasDocumentVersion,
  getAtlasIndexStatus,
  getAtlasModel,
  getAtlasRetrieval,
  importAtlasDocuments,
  listAtlasCollections,
  listAtlasDocuments,
  listAtlasIndexJobs,
  readAtlas,
  rebuildAtlasIndex,
  resetAtlasRetrieval,
  resumeAtlasIndex,
  retryAtlasIndexJob,
  saveAtlasModel,
  saveAtlasRetrieval,
  searchAtlas,
  setAtlasCollectionEnabled,
  setAtlasDocumentEnabled,
  testAtlasModel,
  updateAtlasCollection,
} from "../atlas";

describe("Atlas management API contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards cancellation to overview and job reads without changing URLs", async () => {
    const signal = new AbortController().signal;
    await listAtlasCollections({ signal });
    await getAtlasModel({ signal });
    await getAtlasRetrieval({ signal });
    await getAtlasIndexStatus({ signal });
    await listAtlasIndexJobs(undefined, { signal });
    expect(vi.mocked(get).mock.calls).toEqual([
      ["/atlas/collections", { signal }],
      ["/atlas/model", { signal }],
      ["/atlas/retrieval", { signal }],
      ["/atlas/index", { signal }],
      ["/atlas/index/jobs", { signal }],
    ]);
  });

  it("maps collection lifecycle routes including system status endpoints", async () => {
    vi.mocked(get).mockResolvedValueOnce([{ id: "atlas-uncategorized" }]);
    vi.mocked(post).mockResolvedValueOnce({ id: "new" });
    vi.mocked(patch).mockResolvedValueOnce({ id: "new" });
    vi.mocked(post).mockResolvedValueOnce({ id: "new", status: "disabled" });
    vi.mocked(del).mockResolvedValueOnce({ id: "new", deleted: true });

    await listAtlasCollections();
    await createAtlasCollection({ name: "Manual" });
    await updateAtlasCollection("a/b", { name: "Renamed" });
    await setAtlasCollectionEnabled("a/b", false);
    await deleteAtlasCollection("a/b");

    expect(get).toHaveBeenCalledWith("/atlas/collections");
    expect(post).toHaveBeenNthCalledWith(1, "/atlas/collections", { name: "Manual" });
    expect(patch).toHaveBeenCalledWith("/atlas/collections/a%2Fb", { name: "Renamed" });
    expect(post).toHaveBeenNthCalledWith(2, "/atlas/collections/a%2Fb/disable");
    expect(del).toHaveBeenCalledWith("/atlas/collections/a%2Fb");
  });

  it("maps cursor-paginated document list, detail, version, import, and mutations", async () => {
    vi.mocked(get).mockResolvedValue({ items: [], nextCursor: null });
    vi.mocked(post).mockResolvedValue({ results: [], succeeded: 0, failed: 0 });
    vi.mocked(patch).mockResolvedValue({});
    vi.mocked(del).mockResolvedValue({});
    const controller = new AbortController();

    const page = await listAtlasDocuments(
      {
        collectionId: "col-1",
        includeDeleted: true,
        q: "run book",
        indexStatus: "pending",
        limit: 50,
        cursor: "cursor-1",
      },
      { signal: controller.signal },
    );
    await getAtlasDocument("doc/1");
    await getAtlasDocumentVersion("doc/1", 3);
    await importAtlasDocuments([
      { origin: "upload", fileName: "runbook.md", content: "# Runbook", collectionId: "col-1" },
    ]);
    await editAtlasDocument("doc/1", { expectedVersion: 3, title: "Updated", content: "body" });
    await setAtlasDocumentEnabled("doc/1", true);
    await deleteAtlasDocument("doc/1");

    expect(page).toEqual({ items: [], nextCursor: null });
    expect(get).toHaveBeenNthCalledWith(
      1,
      "/atlas/documents?collectionId=col-1&includeDeleted=true&q=run+book&indexStatus=pending&limit=50&cursor=cursor-1",
      { signal: controller.signal },
    );
    await listAtlasDocuments();
    expect(get).toHaveBeenNthCalledWith(4, "/atlas/documents");
    expect(get).toHaveBeenNthCalledWith(2, "/atlas/documents/doc%2F1");
    expect(get).toHaveBeenNthCalledWith(3, "/atlas/documents/doc%2F1/versions/3");
    expect(post).toHaveBeenCalledWith("/atlas/documents/import", {
      items: [
        { origin: "upload", fileName: "runbook.md", content: "# Runbook", collectionId: "col-1" },
      ],
    });
    expect(patch).toHaveBeenCalledWith("/atlas/documents/doc%2F1", {
      expectedVersion: 3,
      title: "Updated",
      content: "body",
    });
    expect(post).toHaveBeenCalledWith("/atlas/documents/doc%2F1/enable");
    expect(del).toHaveBeenCalledWith("/atlas/documents/doc%2F1");
  });

  it("forwards the AbortSignal to search and read without inventing cancellation", async () => {
    const controller = new AbortController();
    vi.mocked(post).mockResolvedValueOnce({ results: [], meta: {} });
    vi.mocked(post).mockResolvedValueOnce({ document: {}, chunk: null });

    await searchAtlas(
      { query: "runbook", scope: { type: "collections", ids: ["col-1"] }, limit: 8 },
      { signal: controller.signal },
    );
    await readAtlas(
      { documentId: "doc-1", chunkId: "chunk-1", documentVersion: 2 },
      { signal: controller.signal },
    );

    expect(post).toHaveBeenNthCalledWith(
      1,
      "/atlas/search",
      { query: "runbook", scope: { type: "collections", ids: ["col-1"] }, limit: 8 },
      { signal: controller.signal },
    );
    expect(post).toHaveBeenNthCalledWith(
      2,
      "/atlas/read",
      { documentId: "doc-1", chunkId: "chunk-1", documentVersion: 2 },
      { signal: controller.signal },
    );
  });

  it("maps index, job, and model settings routes", async () => {
    vi.mocked(get).mockResolvedValue({});
    vi.mocked(post).mockResolvedValue({});
    vi.mocked(put).mockResolvedValue({ status: "configured" });

    await getAtlasIndexStatus();
    await listAtlasIndexJobs("failed");
    await rebuildAtlasIndex();
    await resumeAtlasIndex();
    await cancelAtlasIndex();
    await retryAtlasIndexJob("job/1");
    await getAtlasModel();
    await saveAtlasModel({
      provider: "cloudflare",
      model: "@cf/baai/bge-m3",
      dimensions: 1024,
      endpoint: "0123456789abcdef0123456789abcdef",
      credential: "test-credential",
      allowCloudTextEgress: true,
    });
    await testAtlasModel();
    await getAtlasRetrieval();
    const retrievalPolicy = {
      mode: "hybrid" as const,
      lexicalWeight: 30,
      vectorWeight: 70,
      rrfK: 5,
      candidateLimit: 50,
      defaultLimit: 10,
    };
    await saveAtlasRetrieval(retrievalPolicy);
    await resetAtlasRetrieval();

    expect(get).toHaveBeenNthCalledWith(1, "/atlas/index");
    expect(get).toHaveBeenNthCalledWith(2, "/atlas/index/jobs?status=failed");
    expect(get).toHaveBeenNthCalledWith(3, "/atlas/model");
    expect(get).toHaveBeenNthCalledWith(4, "/atlas/retrieval");
    expect(post).toHaveBeenNthCalledWith(1, "/atlas/index/rebuild");
    expect(post).toHaveBeenNthCalledWith(2, "/atlas/index/resume");
    expect(post).toHaveBeenNthCalledWith(3, "/atlas/index/cancel");
    expect(post).toHaveBeenNthCalledWith(4, "/atlas/index/jobs/job%2F1/retry");
    expect(post).toHaveBeenNthCalledWith(5, "/atlas/model/test");
    expect(post).toHaveBeenNthCalledWith(6, "/atlas/retrieval/reset");
    expect(put).toHaveBeenNthCalledWith(1, "/atlas/model", {
      provider: "cloudflare",
      model: "@cf/baai/bge-m3",
      dimensions: 1024,
      endpoint: "0123456789abcdef0123456789abcdef",
      credential: "test-credential",
      allowCloudTextEgress: true,
    });
    expect(put).toHaveBeenNthCalledWith(2, "/atlas/retrieval", retrievalPolicy);
  });
});
