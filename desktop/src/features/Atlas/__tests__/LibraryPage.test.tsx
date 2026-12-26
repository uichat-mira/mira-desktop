// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/lib/request";

const api = vi.hoisted(() => ({
  listAtlasDocuments: vi.fn(),
  getAtlasDocument: vi.fn(),
  editAtlasDocument: vi.fn(),
  setAtlasDocumentEnabled: vi.fn(),
  deleteAtlasDocument: vi.fn(),
  deleteAtlasCollection: vi.fn(),
  setAtlasCollectionEnabled: vi.fn(),
  importAtlasDocuments: vi.fn(),
  createAtlasCollection: vi.fn(),
  updateAtlasCollection: vi.fn(),
  getAtlasDocumentVersion: vi.fn(),
}));

vi.mock("@/shared/api/atlas", () => api);
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

import LibraryPage from "../pages/LibraryPage";

const collection = {
  id: "col-1",
  name: "Engineering",
  description: "Runbooks",
  tags: [],
  status: "active" as const,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  isSystem: false,
  activeDocuments: 2,
  disabledDocuments: 0,
  deletedDocuments: 0,
};

const uncategorized = {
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
};

const baseDocument = {
  id: "doc-1",
  collectionId: "col-1",
  title: "Deploy Runbook",
  sourcePath: "deploy.md",
  origin: "upload" as const,
  mediaType: "text/markdown" as const,
  contentVersion: 2,
  status: "active" as const,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  indexStatus: "indexed" as const,
};

const pendingDocument = {
  ...baseDocument,
  id: "doc-2",
  title: "Pending Notes",
  indexStatus: "pending" as const,
};

const disabledDocument = {
  ...baseDocument,
  id: "doc-3",
  title: "Old Recovery",
  status: "disabled" as const,
};

const detail = {
  document: {
    ...baseDocument,
    content: "old content",
  },
  indexStatus: "indexed" as const,
  versions: [
    {
      version: 2,
      contentHash: "hash",
      sourcePath: "deploy.md",
      origin: "upload" as const,
      mediaType: "text/markdown" as const,
      createdAt: "2026-12-01T00:00:00.000Z",
      chars: 11,
    },
  ],
};

const indexStatus = {
  database: { dbPath: "/synthetic/atlas.sqlite", databaseId: "db", schemaVersion: 3, sqliteVersion: "3.54.1", sizeBytes: 1024 },
  corpusVersion: 2,
  indexTarget: {
    descriptor: { id: "cloudflare", model: "@cf/baai/bge-m3", dimensions: 1024, fingerprint: "fp-1" },
    chunkStrategy: "sentence-window-v1",
  },
  activeGeneration: {
    id: "gen-1",
    fingerprint: "fp-1",
    model: "@cf/baai/bge-m3",
    dimensions: 1024,
    chunkStrategy: "sentence-window-v1",
    corpusVersion: 2,
    createdAt: "2026-12-01T00:00:00.000Z",
    chunks: 8,
    stale: false,
  },
  collections: { total: 2, active: 2, disabled: 0 },
  documents: { active: 2, disabled: 1, deleted: 0, pending: 1, indexed: 2 },
  jobs: { queued: 0, dispatched: 0, succeeded: 1, failed: 0 },
  recentJobs: [],
  driverFailure: null,
};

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

function renderPage(
  overrides: Partial<{
    model: typeof configuredModel | typeof unconfiguredModel;
    documents: unknown[];
    page: { items: unknown[]; nextCursor: string | null };
    indexStatus: typeof indexStatus;
  }> = {},
) {
  if (overrides.page) api.listAtlasDocuments.mockResolvedValue(overrides.page);
  else if (overrides.documents) {
    api.listAtlasDocuments.mockResolvedValue({ items: overrides.documents, nextCursor: null });
  }
  const onRefreshOverview = vi.fn().mockResolvedValue(undefined);
  const onEditingChange = vi.fn();
  const view = render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: 600, itemHeight: 52 }}>
      <LibraryPage
        collections={[uncategorized, collection]}
        indexStatus={overrides.indexStatus ?? indexStatus}
        model={overrides.model ?? configuredModel}
        loading={false}
        onRefreshOverview={onRefreshOverview}
        onEditingChange={onEditingChange}
      />
    </VirtuosoMockContext.Provider>,
  );
  return { onRefreshOverview, onEditingChange, container: view.container };
}

function fileWithContent(name: string, content: string) {
  const file = new File([content], name, { type: "text/markdown" });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => new TextEncoder().encode(content).buffer,
  });
  return file;
}

describe("Atlas LibraryPage", () => {
  beforeEach(() => {
    Object.values(api).forEach((mock) => mock.mockReset());
    api.listAtlasDocuments.mockResolvedValue({
      items: [baseDocument, pendingDocument, disabledDocument],
      nextCursor: null,
    });
    api.getAtlasDocument.mockResolvedValue(detail);
    api.editAtlasDocument.mockResolvedValue({ ...baseDocument, created: false, contentChanged: true, job: null });
    api.setAtlasDocumentEnabled.mockResolvedValue({ ...baseDocument, created: false, contentChanged: false, job: null });
    api.deleteAtlasDocument.mockResolvedValue({ ...baseDocument, created: false, contentChanged: true, job: null });
    api.setAtlasCollectionEnabled.mockResolvedValue({ ...collection, status: "disabled" });
    api.deleteAtlasCollection.mockResolvedValue({ id: collection.id, deleted: true });
    api.createAtlasCollection.mockResolvedValue(collection);
    api.updateAtlasCollection.mockResolvedValue(collection);
    api.getAtlasDocumentVersion.mockResolvedValue({ ...detail.versions[0], documentId: "doc-1", content: "older" });
  });

  it("renders the system uncategorized collection and separates retrievable, pending, and excluded states", async () => {
    renderPage();

    expect(await screen.findByText("Deploy Runbook")).toBeInTheDocument();
    expect(screen.getByText("未分类")).toBeInTheDocument();
    expect(screen.getAllByText("atlas.library.status.retrievable")).toHaveLength(1);
    expect(screen.getAllByText("atlas.library.status.pending")).toHaveLength(1);
    expect(screen.getAllByText("atlas.library.status.excluded")).toHaveLength(1);
    expect(api.listAtlasDocuments).toHaveBeenCalledWith({}, { signal: expect.any(AbortSignal) });
  });

  it("shows collection actions only for the selected collection and preserves system protection", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Deploy Runbook");
    expect(screen.queryByRole("button", { name: "atlas.library.collection.editTitle" })).not.toBeInTheDocument();
    await user.click(screen.getByText("Engineering", { selector: "button span" }));
    expect(screen.queryByRole("heading", { name: "Engineering" })).not.toBeInTheDocument();
    expect(screen.queryByText("Runbooks")).not.toBeInTheDocument();
    expect(screen.getByText("Engineering", { selector: "button span" }).closest("button")).toHaveAttribute("aria-current", "true");
    const edit = screen.getByRole("button", { name: "atlas.library.collection.editTitle" });
    expect(edit).toHaveAttribute("title", "atlas.library.collection.editTitle");
    expect(screen.getByRole("button", { name: "atlas.library.collection.disable" })).toBeInTheDocument();
    const remove = screen.getByRole("button", { name: "atlas.library.collection.deleteTitle" });
    await user.click(remove);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("atlas.library.collection.deleteDescription")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "atlas.common.cancel" }));
    expect(api.deleteAtlasCollection).not.toHaveBeenCalled();
    await user.click(screen.getByText("未分类", { selector: "button span" }));
    expect(screen.getByRole("button", { name: "atlas.library.collection.editTitle" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "atlas.library.collection.disable" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "atlas.library.collection.deleteTitle" })).not.toBeInTheDocument();
  });

  it("marks indexed documents as not retrievable when no model is configured", async () => {
    renderPage({ model: unconfiguredModel });

    await waitFor(() => expect(api.listAtlasDocuments).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Deploy Runbook")).toBeInTheDocument();
    expect(
      screen.getByText("atlas.library.status.indexedNotRetrievable"),
    ).toBeInTheDocument();
  });

  it("creates a document into the system uncategorized collection without a model", async () => {
    const user = userEvent.setup();
    renderPage({ model: unconfiguredModel, documents: [] });
    api.importAtlasDocuments.mockResolvedValue({
      results: [
        {
          index: 0,
          ok: true,
          document: { ...baseDocument, id: "new-doc", collectionId: "atlas-uncategorized" },
          created: true,
          contentChanged: true,
          job: null,
        },
      ],
      succeeded: 1,
      failed: 0,
    });
    api.getAtlasDocument.mockResolvedValue({
      ...detail,
      document: { ...detail.document, id: "new-doc", collectionId: "atlas-uncategorized", title: "New Note", content: "hello" },
    });

    expect(screen.queryByRole("button", { name: "atlas.library.compose.paste" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "atlas.library.compose.create" }));
    const dialog = screen.getByRole("dialog");
    await user.type(within(dialog).getByLabelText("atlas.library.compose.title"), "New Note");
    await user.click(within(dialog).getByLabelText("atlas.library.compose.content"));
    await user.paste("hello");
    await user.click(within(dialog).getByRole("button", { name: "atlas.common.save" }));

    await waitFor(() => expect(api.importAtlasDocuments).toHaveBeenCalledTimes(1));
    expect(api.importAtlasDocuments).toHaveBeenCalledWith([
      {
        origin: "create",
        title: "New Note",
        content: "hello",
        mediaType: "text/markdown",
        collectionId: "atlas-uncategorized",
      },
    ]);
    expect(api.getAtlasDocument).toHaveBeenCalledWith("new-doc");
  });

  it("keeps rejected and unsupported files, then retries only the failed import item", async () => {
    const user = userEvent.setup();
    renderPage({ documents: [] });
    api.importAtlasDocuments
      .mockResolvedValueOnce({
        results: [
          {
            index: 0,
            ok: true,
            origin: "upload",
            document: baseDocument,
            created: true,
            contentChanged: true,
            job: null,
          },
          {
            index: 1,
            ok: false,
            error: { code: "INVALID_ARGUMENT", message: "Invalid Atlas management request" },
          },
        ],
        succeeded: 1,
        failed: 1,
      })
      .mockResolvedValueOnce({
        results: [
          {
            index: 0,
            ok: true,
            origin: "upload",
            document: { ...baseDocument, id: "doc-b" },
            created: true,
            contentChanged: true,
            job: null,
          },
        ],
        succeeded: 1,
        failed: 0,
      });

    await user.click(screen.getByRole("button", { name: "atlas.library.import.open" }));
    const dialog = screen.getByRole("dialog");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          fileWithContent("ok.md", "# ok"),
          fileWithContent("bad.txt", "bad"),
          fileWithContent("skip.pdf", "pdf"),
        ],
      },
    });

    expect(await screen.findByText("atlas.library.import.unsupported")).toBeInTheDocument();
    await waitFor(() =>
      expect(api.importAtlasDocuments).toHaveBeenCalledTimes(0),
    );
    await user.click(within(dialog).getByRole("button", { name: "atlas.library.import.submit" }));
    expect(await screen.findByText(/INVALID_ARGUMENT/)).toBeInTheDocument();
    const retry = await screen.findByRole("button", { name: "atlas.library.import.retryFailed" });
    await user.click(retry);

    await waitFor(() => expect(api.importAtlasDocuments).toHaveBeenCalledTimes(2));
    const firstItems = api.importAtlasDocuments.mock.calls[0][0] as Array<{ fileName: string }>;
    const retryItems = api.importAtlasDocuments.mock.calls[1][0] as Array<{ fileName: string }>;
    expect(firstItems.map((item) => item.fileName)).toEqual(["ok.md", "bad.txt"]);
    expect(retryItems.map((item) => item.fileName)).toEqual(["bad.txt"]);
  });

  it("keeps draft content on a stale-version conflict and confirms before leaving unsaved edits", async () => {
    const user = userEvent.setup();
    renderPage();
    api.editAtlasDocument.mockRejectedValue(
      new ApiError({
        success: false,
        message: "Document changed; reload before editing",
        code: "SOURCE_CHANGED",
        timestamp: "2026-12-09T00:00:00.000Z",
      }),
    );

    await user.click(await screen.findByRole("button", { name: "Deploy Runbook" }));
    await screen.findByText("old content");
    await user.click(screen.getByRole("button", { name: "atlas.library.document.edit" }));
    const content = screen.getByLabelText("atlas.library.document.contentLabel");
    await user.clear(content);
    await user.type(content, "new content");
    await user.click(screen.getByRole("button", { name: "atlas.common.save" }));

    expect(await screen.findByText("atlas.library.document.conflict")).toBeInTheDocument();
    expect(api.editAtlasDocument).toHaveBeenCalledWith("doc-1", {
      expectedVersion: 2,
      title: "Deploy Runbook",
      content: "new content",
    });

    await user.click(screen.getByRole("button", { name: "atlas.library.document.back" }));
    expect(
      await screen.findByText("atlas.library.document.unsavedDescription"),
    ).toBeInTheDocument();
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "atlas.common.cancel",
      }),
    );
    expect(screen.getByLabelText("atlas.library.document.contentLabel")).toHaveValue("new content");
  });

  it("confirms document disable and delete against the real management endpoints", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "Deploy Runbook" }));
    await screen.findByText("old content");

    await user.click(screen.getByRole("button", { name: "atlas.library.document.moreActions" }));
    await user.click(await screen.findByRole("menuitem", { name: "atlas.library.document.disable" }));
    expect(screen.getByText("atlas.library.document.disableTitle")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "atlas.common.confirm" }));
    await waitFor(() =>
      expect(api.setAtlasDocumentEnabled).toHaveBeenCalledWith("doc-1", false),
    );

    await user.click(screen.getByRole("button", { name: "atlas.library.document.moreActions" }));
    await user.click(await screen.findByRole("menuitem", { name: "atlas.library.document.delete" }));
    expect(screen.getByText("atlas.library.document.deleteTitle")).toBeInTheDocument();
    expect(screen.getByText("atlas.library.document.deleteDescription")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "atlas.common.confirm" }));
    await waitFor(() => expect(api.deleteAtlasDocument).toHaveBeenCalledWith("doc-1"));
  });

  it("loads one first page, keeps the virtualized DOM bounded, and marks the explicit end", async () => {
    const docs = Array.from({ length: 50 }, (_, index) => ({
      ...baseDocument,
      id: `doc-${index}`,
      title: `Document ${index}`,
    }));
    const { container } = renderPage({ documents: docs });

    expect(await screen.findByText("Document 0")).toBeInTheDocument();
    expect(api.listAtlasDocuments).toHaveBeenCalledTimes(1);
    const renderedRows = container.querySelectorAll("[data-atlas-document-row]");
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(50);
    expect(screen.getByTestId("atlas-document-list-end")).toHaveTextContent(
      "atlas.library.endOfList",
    );
  });

  it("sends search to the backend and resets to the first page when the scope changes", async () => {
    const user = userEvent.setup();
    renderPage({ page: { items: [baseDocument], nextCursor: "cursor-1" } });

    expect(await screen.findByText("Deploy Runbook")).toBeInTheDocument();
    expect(api.listAtlasDocuments.mock.calls[0][0]).toEqual({});

    await user.type(
      screen.getByLabelText("atlas.library.searchPlaceholder"),
      "run",
    );
    await waitFor(() =>
      expect(
        api.listAtlasDocuments.mock.calls.some(([params]) => params.q === "run"),
      ).toBe(true),
    );
    const searchCall = api.listAtlasDocuments.mock.calls.find(
      ([params]) => params.q === "run",
    )!;
    expect(searchCall[0]).toEqual({ q: "run" });
    expect(searchCall[0].cursor).toBeUndefined();

    await user.click(screen.getByText("Engineering", { selector: "button span" }));
    await waitFor(() =>
      expect(
        api.listAtlasDocuments.mock.calls.some(
          ([params]) => params.collectionId === "col-1" && params.q === "run",
        ),
      ).toBe(true),
    );
    const scopedCall = api.listAtlasDocuments.mock.calls.find(
      ([params]) => params.collectionId === "col-1" && params.q === "run",
    )!;
    expect(scopedCall[0]).toEqual({ collectionId: "col-1", q: "run" });
    expect(scopedCall[0].cursor).toBeUndefined();
  });

  it("retries a failed first page from the real retry control", async () => {
    const user = userEvent.setup();
    api.listAtlasDocuments
      .mockRejectedValueOnce(new Error("list failed"))
      .mockResolvedValueOnce({ items: [baseDocument], nextCursor: null });
    renderPage();

    expect(await screen.findByText("list failed")).toBeInTheDocument();
    expect(screen.queryByText("Deploy Runbook")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "atlas.common.retry" }));
    expect(await screen.findByText("Deploy Runbook")).toBeInTheDocument();
  });

  it("aborts the old collection request and ignores its late response", async () => {
    let resolveAll!: (value: { items: unknown[]; nextCursor: string | null }) => void;
    let resolveEngineering!: (value: { items: unknown[]; nextCursor: string | null }) => void;
    api.listAtlasDocuments
      .mockImplementationOnce(
        () => new Promise((resolve) => { resolveAll = resolve; }),
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => { resolveEngineering = resolve; }),
      );
    renderPage();

    await waitFor(() => expect(api.listAtlasDocuments).toHaveBeenCalledTimes(1));
    const oldSignal = api.listAtlasDocuments.mock.calls[0][1].signal as AbortSignal;
    fireEvent.click(screen.getByText("Engineering", { selector: "button span" }));
    await waitFor(() => expect(api.listAtlasDocuments).toHaveBeenCalledTimes(2));
    expect(api.listAtlasDocuments.mock.calls[1][0]).toEqual({ collectionId: "col-1" });
    await act(async () => {
      resolveEngineering({
        items: [{ ...baseDocument, id: "eng-1", title: "Engineering Document" }],
        nextCursor: null,
      });
    });
    expect(await screen.findByText("Engineering Document")).toBeInTheDocument();
    expect(oldSignal.aborted).toBe(true);
    await act(async () => {
      resolveAll({
        items: [{ ...baseDocument, id: "all-1", title: "Late All Document" }],
        nextCursor: null,
      });
    });
    expect(screen.queryByText("Late All Document")).not.toBeInTheDocument();
    expect(screen.getByText("Engineering Document")).toBeInTheDocument();
  });

  it("continues with the returned cursor when the virtualized list reaches its end", async () => {
    api.listAtlasDocuments
      .mockResolvedValueOnce({ items: [baseDocument], nextCursor: "cursor-1" })
      .mockResolvedValueOnce({
        items: [{ ...baseDocument, id: "doc-second", title: "Second Page Document" }],
        nextCursor: null,
      });
    renderPage();

    expect(await screen.findByText("Deploy Runbook")).toBeInTheDocument();
    expect(await screen.findByText("Second Page Document")).toBeInTheDocument();
    expect(api.listAtlasDocuments.mock.calls[1][0]).toEqual({ cursor: "cursor-1" });
    expect(screen.getByTestId("atlas-document-list-end")).toBeInTheDocument();
  });
});
