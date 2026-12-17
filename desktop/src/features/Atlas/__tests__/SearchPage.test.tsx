// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/lib/request";
import type { AtlasRetrievalView } from "@/shared/api/atlas";

const api = vi.hoisted(() => ({
  searchAtlas: vi.fn(),
  readAtlas: vi.fn(),
}));

vi.mock("@/shared/api/atlas", () => api);
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

import SearchPage from "../pages/SearchPage";

const collections = [
  {
    id: "atlas-uncategorized",
    name: "未分类",
    description: "",
    tags: [],
    status: "active" as const,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    isSystem: true,
    activeDocuments: 1,
    disabledDocuments: 0,
    deletedDocuments: 0,
  },
  {
    id: "col-disabled",
    name: "Archive",
    description: "",
    tags: [],
    status: "disabled" as const,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    isSystem: false,
    activeDocuments: 0,
    disabledDocuments: 1,
    deletedDocuments: 0,
  },
];

const indexStatus = {
  database: { dbPath: "/synthetic/atlas.sqlite", databaseId: "db", schemaVersion: 3, sqliteVersion: "3.54.1", sizeBytes: 1024 },
  corpusVersion: 1,
  indexTarget: undefined,
  indexTargetValue: null,
  activeGeneration: {
    id: "gen-1",
    fingerprint: "fp-1",
    model: "@cf/baai/bge-m3",
    dimensions: 1024,
    chunkStrategy: "sentence-window-v1",
    corpusVersion: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    chunks: 4,
    stale: false,
  },
  collections: { total: 2, active: 1, disabled: 1 },
  documents: { active: 1, disabled: 1, deleted: 0, pending: 0, indexed: 1 },
  jobs: { queued: 0, dispatched: 0, succeeded: 1, failed: 0 },
  recentJobs: [],
  driverFailure: null,
} as never;

const configuredModel = {
  status: "configured" as const,
  storageAvailable: true,
  config: {
    provider: "cloudflare" as const,
    model: "@cf/baai/bge-m3",
    dimensions: 1024,
    endpoint: "0123456789abcdef0123456789abcdef",
    allowCloudTextEgress: true,
    hasCredential: true,
  },
  providerFingerprint: "fp-1",
  changing: false,
};

const unconfiguredModel = {
  status: "unconfigured" as const,
  storageAvailable: true,
  config: null,
  providerFingerprint: null,
  changing: false,
};

const result = {
  chunkId: "chunk-1",
  documentId: "doc-1",
  collectionId: "atlas-uncategorized",
  documentTitle: "Recovery Notes",
  collectionName: "未分类",
  documentVersion: 3,
  ordinal: 0,
  startOffset: 10,
  endOffset: 20,
  text: "restart safely",
  truncated: false,
  score: 0.032522,
  ranks: { lexical: 1, vector: 2 },
};

const searchResponse = {
  results: [result],
  meta: {
    query: "recover",
    mode: "hybrid" as const,
    resolvedScope: { type: "global" as const, collectionIds: ["atlas-uncategorized"] },
    limit: 8,
    limitSource: "setting" as const,
    index: {
      generationId: "gen-1",
      fingerprint: "fp-1",
      model: "@cf/baai/bge-m3",
      dimensions: 1024,
      chunkStrategy: "sentence-window-v1",
      stale: false,
    },
    fusion: {
      method: "rrf" as const,
      rrfK: 60,
      candidateLimit: 40,
      weights: { lexical: 50, vector: 50 },
    },
    policy: {
      mode: "hybrid" as const,
      lexicalWeight: 50,
      vectorWeight: 50,
      rrfK: 60,
      candidateLimit: 40,
      defaultLimit: 8,
    },
    rerank: { configured: false as const, status: "not_configured" as const },
    generation: { calls: 0 as const },
    embedding: {
      required: true,
      providerId: "cloudflare",
      model: "@cf/baai/bge-m3",
      dimensions: 1024,
      fingerprint: "fp-1",
      providerRequests: 1,
      textsSent: 1,
      cacheHits: 0,
    },
    timings: { embeddingMs: 12.5, lexicalMs: 0.8, vectorMs: 1.2, totalMs: 15.1 },
  },
};

const retrievalView: AtlasRetrievalView = {
  policy: {
    mode: "hybrid" as const,
    lexicalWeight: 50,
    vectorWeight: 50,
    rrfK: 60,
    candidateLimit: 40,
    defaultLimit: 8,
  },
  defaults: {
    mode: "hybrid" as const,
    lexicalWeight: 50,
    vectorWeight: 50,
    rrfK: 60,
    candidateLimit: 40,
    defaultLimit: 8,
  },
  limits: {
    minWeight: 1,
    maxWeight: 99,
    maxRrfK: 1000,
    maxCandidateLimit: 200,
    maxDefaultLimit: 20,
  },
};

function renderPage(model = configuredModel, retrieval: AtlasRetrievalView = retrievalView) {
  render(
    <SearchPage
      collections={collections}
      indexStatus={indexStatus}
      model={model}
      retrieval={retrieval}
      onOpenSettings={vi.fn()}
      onClose={vi.fn()}
    />,
  );
}

async function submitQuery(user: ReturnType<typeof userEvent.setup>, value: string) {
  const input = screen.getByLabelText("atlas.search.queryLabel");
  await user.clear(input);
  await user.type(input, `${value}{Enter}`);
}

describe("Atlas SearchPage", () => {
  beforeEach(() => {
    api.searchAtlas.mockReset();
    api.readAtlas.mockReset();
  });

  it("blocks search without a model and shows an explicit not-executed state", async () => {
    const user = userEvent.setup();
    renderPage(unconfiguredModel);

    expect(screen.getByText("atlas.search.noModelTitle")).toBeInTheDocument();
    expect(screen.getByText("atlas.search.notExecutedTitle")).toBeInTheDocument();
    const input = screen.getByLabelText("atlas.search.queryLabel");
    await user.type(input, "recover{Enter}");
    expect(api.searchAtlas).not.toHaveBeenCalled();
  });

  it("allows pure lexical search without a model and omits the caller limit when no value is selected", async () => {
    const user = userEvent.setup();
    const lexicalResponse = {
      ...searchResponse,
      meta: {
        ...searchResponse.meta,
        mode: "lexical" as const,
        limit: 5,
        limitSource: "setting" as const,
        fusion: {
          method: "rrf" as const,
          rrfK: 60,
          candidateLimit: 40,
          weights: { lexical: 100, vector: 0 },
        },
        policy: {
          ...searchResponse.meta.policy,
          mode: "lexical" as const,
          defaultLimit: 5,
        },
        embedding: {
          ...searchResponse.meta.embedding,
          required: false,
          providerId: null,
          model: null,
          dimensions: null,
          fingerprint: null,
          providerRequests: 0,
          textsSent: 0,
          cacheHits: 0,
        },
      },
    };
    api.searchAtlas.mockResolvedValue(lexicalResponse);
    renderPage(unconfiguredModel, {
      ...retrievalView,
      policy: { ...retrievalView.policy, mode: "lexical" as const, defaultLimit: 5 },
    });

    expect(screen.queryByText("atlas.search.noModelTitle")).not.toBeInTheDocument();
    await submitQuery(user, "recover");
    expect(await screen.findByText("Recovery Notes")).toBeInTheDocument();
    expect(api.searchAtlas).toHaveBeenCalledWith(
      { query: "recover", scope: { type: "global" }, limit: 5 },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("shows a persisted default limit when the retrieval policy is still unavailable", async () => {
    const user = userEvent.setup();
    api.searchAtlas.mockResolvedValue(searchResponse);
    render(
      <SearchPage
        collections={collections}
        indexStatus={indexStatus}
        model={configuredModel}
        retrieval={null}
        onOpenSettings={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    await submitQuery(user, "recover");
    expect(api.searchAtlas).toHaveBeenCalledWith(
      { query: "recover", scope: { type: "global" } },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("refuses an empty explicit collection scope instead of widening it", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(screen.getByLabelText("atlas.search.queryLabel"), "recover");
    await user.click(screen.getByLabelText("atlas.search.scope.collections"));

    expect(screen.getByText("atlas.search.scope.required")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "atlas.search.submit" });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(api.searchAtlas).not.toHaveBeenCalled();
    expect(screen.getByText("Archive")).toBeInTheDocument();
  });

  it("clears old results when the query is edited but keeps the new query unexecuted", async () => {
    const user = userEvent.setup();
    api.searchAtlas.mockResolvedValue(searchResponse);
    renderPage();

    await submitQuery(user, "recover");
    expect(await screen.findByText("Recovery Notes")).toBeInTheDocument();
    expect(api.searchAtlas).toHaveBeenCalledWith(
      { query: "recover", scope: { type: "global" }, limit: 8 },
      { signal: expect.any(AbortSignal) },
    );

    await user.type(screen.getByLabelText("atlas.search.queryLabel"), "x");
    expect(screen.queryByText("Recovery Notes")).not.toBeInTheDocument();
    expect(screen.getByText("atlas.search.queryChangedTitle")).toBeInTheDocument();
  });

  it("ignores a late response after the query was edited", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<typeof searchResponse>();
    api.searchAtlas.mockReturnValue(pending.promise);
    renderPage();

    const input = screen.getByLabelText("atlas.search.queryLabel");
    await user.type(input, "late{Enter}");
    await user.type(input, "r");
    await act(async () => {
      pending.resolve(searchResponse);
      await Promise.resolve();
    });

    expect(screen.queryByText("Recovery Notes")).not.toBeInTheDocument();
    expect(screen.getByText("atlas.search.queryChangedTitle")).toBeInTheDocument();
  });

  it("discards a pending global response when the user changes scope", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<typeof searchResponse>();
    api.searchAtlas.mockReturnValue(pending.promise);
    renderPage();
    await submitQuery(user, "recover");
    await user.click(screen.getByLabelText("atlas.search.scope.collections"));
    await act(async () => { pending.resolve(searchResponse); await Promise.resolve(); });
    expect(screen.queryByText("Recovery Notes")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "atlas.search.submit" })).toBeDisabled();
  });

  it("stops waiting without claiming a server cancellation", async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<typeof searchResponse>();
    api.searchAtlas.mockReturnValue(pending.promise);
    renderPage();

    await user.type(screen.getByLabelText("atlas.search.queryLabel"), "wait{Enter}");
    await user.click(screen.getByRole("button", { name: "atlas.search.cancelWait" }));
    expect(screen.getByText("atlas.search.cancelledTitle")).toBeInTheDocument();
    expect(screen.getByText("atlas.search.cancelledDescription")).toBeInTheDocument();

    await act(async () => {
      pending.resolve(searchResponse);
      await Promise.resolve();
    });
    expect(screen.queryByText("Recovery Notes")).not.toBeInTheDocument();
  });

  it("renders real ranks, RRF metadata, timings, and rerank status in collapsed details", async () => {
    const user = userEvent.setup();
    api.searchAtlas.mockResolvedValue(searchResponse);
    renderPage();

    await submitQuery(user, "recover");
    await screen.findByText("Recovery Notes");

    await user.click(screen.getByRole("button", { name: "atlas.search.technicalDetails" }));
    expect(screen.getByText("0.032522")).toBeInTheDocument();
    expect(screen.getAllByText("1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("2").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "atlas.search.searchDetails" }));
    expect(screen.getByText("atlas.search.modes.hybrid")).toBeInTheDocument();
    expect(screen.getByText(/RRF · k=60/)).toBeInTheDocument();
    expect(screen.getByText(/weights 50\/50/)).toBeInTheDocument();
    expect(screen.getByText("atlas.search.details.rerankNotConfigured")).toBeInTheDocument();
    expect(
      screen.getByText(
        "atlas.search.details.timingValues",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("atlas.search.details.generationCalls")).toBeInTheDocument();
    expect(screen.getByText("0")).toBeInTheDocument();
  });

  it("binds source reads to the chunk version and replaces a truncated chunk with the full same-version chunk", async () => {
    const user = userEvent.setup();
    api.searchAtlas.mockResolvedValue(searchResponse);
    api.readAtlas
      .mockResolvedValueOnce({
        document: {
          id: "doc-1",
          collectionId: "atlas-uncategorized",
          title: "Recovery Notes",
          sourcePath: "recovery.md",
          mediaType: "text/markdown",
          contentVersion: 3,
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        chunk: { id: "chunk-1", ordinal: 0, startOffset: 0, endOffset: 5, text: "hello" },
        content: null,
        truncated: true,
        maxChars: 4000,
        range: { startOffset: 0, endOffset: 5 },
        nextOffset: 5,
      })
      .mockResolvedValueOnce({
        document: {
          id: "doc-1",
          collectionId: "atlas-uncategorized",
          title: "Recovery Notes",
          sourcePath: "recovery.md",
          mediaType: "text/markdown",
          contentVersion: 3,
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        chunk: { id: "chunk-1", ordinal: 0, startOffset: 0, endOffset: 11, text: "hello world" },
        content: null,
        truncated: false,
        maxChars: 12_000,
        range: { startOffset: 0, endOffset: 11 },
        nextOffset: null,
      });
    renderPage();

    await submitQuery(user, "recover");
    await screen.findByText("Recovery Notes");
    await user.click(screen.getByRole("button", { name: "atlas.search.viewSource" }));

    await waitFor(() =>
      expect(api.readAtlas).toHaveBeenNthCalledWith(1, {
        documentId: "doc-1",
        chunkId: "chunk-1",
        documentVersion: 3,
        maxChars: 12_000,
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "atlas.search.source.title" });
    expect(await within(dialog).findByText("hello")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "atlas.search.source.continue" }));

    await waitFor(() =>
      expect(api.readAtlas).toHaveBeenNthCalledWith(2, {
        documentId: "doc-1",
        documentVersion: 3,
        chunkId: "chunk-1",
        maxChars: 12_000,
      }),
    );
    expect(within(dialog).getByText("hello world")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "atlas.search.source.title" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "atlas.search.title" })).toBeInTheDocument();
    expect(screen.getByLabelText("atlas.search.queryLabel")).toHaveValue("recover");
  });

  it("clears the source and asks for a new search when the source version changed", async () => {
    const user = userEvent.setup();
    api.searchAtlas.mockResolvedValue(searchResponse);
    api.readAtlas.mockRejectedValue(
      new ApiError({
        success: false,
        message: "document version changed",
        code: "SOURCE_CHANGED",
        timestamp: "2026-12-09T00:00:00.000Z",
      }),
    );
    renderPage();

    await submitQuery(user, "recover");
    await screen.findByText("Recovery Notes");
    await user.click(screen.getByRole("button", { name: "atlas.search.viewSource" }));

    const dialog = await screen.findByRole("dialog", { name: "atlas.search.source.title" });
    expect(await within(dialog).findByText("atlas.search.source.changed")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "atlas.search.source.searchAgain" }),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText("hello")).not.toBeInTheDocument();
  });
});
