// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listAtlasCollections: vi.fn(),
  getAtlasIndexStatus: vi.fn(),
  getAtlasModel: vi.fn(),
  getAtlasAgent: vi.fn().mockResolvedValue({ state: "ready", agentEnabled: false }),
  checkAtlasAgent: vi.fn(), setAtlasAgent: vi.fn(),
  getAtlasRetrieval: vi.fn(),
}));

vi.mock("@/shared/api/atlas", () => api);
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
vi.mock("../pages/LibraryPage", () => ({
  default: ({ onEditingChange }: { onEditingChange: (dirty: boolean) => void }) => (
    <div>
      <div data-testid="atlas-library" />
      <input aria-label="library-draft" />
      <button type="button" onClick={() => onEditingChange(true)}>
        dirty-library
      </button>
    </div>
  ),
}));
vi.mock("../pages/SearchPage", () => ({
  default: ({ onClose, onOpenSettings }: { onClose: () => void; onOpenSettings: () => void }) => (
    <div data-testid="atlas-search">
      <button onClick={onClose}>close-search</button>
      <button onClick={onOpenSettings}>search-settings</button>
    </div>
  ),
}));
vi.mock("../pages/SettingsPage", () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="atlas-settings"><button onClick={onClose}>close-settings</button></div>
  ),
}));

import AtlasWorkbench from "../index";

const collections = [
  {
    id: "atlas-uncategorized",
    name: "未分类",
    description: "",
    tags: [],
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    isSystem: true,
    activeDocuments: 0,
    disabledDocuments: 0,
    deletedDocuments: 0,
  },
];

const indexStatus = {
  database: { dbPath: "/synthetic/atlas.sqlite", databaseId: "db", schemaVersion: 3, sqliteVersion: "3.54.1", sizeBytes: 1024 },
  corpusVersion: 1,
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
    corpusVersion: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    chunks: 4,
    stale: false,
  },
  collections: { total: 1, active: 1, disabled: 0 },
  documents: { active: 0, disabled: 0, deleted: 0, pending: 0, indexed: 0 },
  jobs: { queued: 0, dispatched: 0, succeeded: 0, failed: 0 },
  recentJobs: [],
  driverFailure: null,
};

const model = {
  status: "configured",
  storageAvailable: true,
  config: {
    provider: "cloudflare",
    model: "@cf/baai/bge-m3",
    dimensions: 1024,
    endpoint: "0123456789abcdef0123456789abcdef",
    allowCloudTextEgress: true,
    hasCredential: true,
  },
  providerFingerprint: "fp-1",
  changing: false,
};

const retrieval = {
  policy: {
    mode: "hybrid",
    lexicalWeight: 50,
    vectorWeight: 50,
    rrfK: 60,
    candidateLimit: 40,
    defaultLimit: 8,
  },
  defaults: {
    mode: "hybrid",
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

describe("Atlas workbench shell", () => {
  beforeEach(() => {
    api.listAtlasCollections.mockReset();
    api.getAtlasIndexStatus.mockReset();
    api.getAtlasModel.mockReset();
    api.getAtlasRetrieval.mockReset();
    api.listAtlasCollections.mockResolvedValue(collections);
    api.getAtlasIndexStatus.mockResolvedValue(indexStatus);
    api.getAtlasModel.mockResolvedValue(model);
    api.getAtlasRetrieval.mockResolvedValue(retrieval);
  });

  it("cancels overview reads while hidden, resumes immediately and drops stale results", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    let rejectOld!: (reason: Error) => void;
    api.getAtlasIndexStatus.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }));
    try {
      const { unmount } = render(<AtlasWorkbench />);
      const { signal } = api.getAtlasIndexStatus.mock.calls[0][0];
      expect(api.getAtlasModel).toHaveBeenCalledWith({ signal });
      expect(api.getAtlasRetrieval).toHaveBeenCalledWith({ signal });
      expect(api.listAtlasCollections).toHaveBeenCalledWith({ signal });
      hidden.mockReturnValue(true);
      fireEvent(document, new Event("visibilitychange"));
      expect(signal.aborted).toBe(true);
      hidden.mockReturnValue(false);
      fireEvent(document, new Event("visibilitychange"));
      await screen.findByTitle("atlas.overview.ready");
      await act(async () => { rejectOld(new Error("late error")); });
      expect(screen.queryByText("late error")).not.toBeInTheDocument();
      expect(api.getAtlasIndexStatus).toHaveBeenCalledTimes(2);
      unmount();
      fireEvent(document, new Event("visibilitychange"));
      expect(api.getAtlasIndexStatus).toHaveBeenCalledTimes(2);
    } finally {
      hidden.mockRestore();
    }
  });

  it("has no tabs and only one settings entry", async () => {
    const user = userEvent.setup();
    render(<AtlasWorkbench />);
    await screen.findByTitle("atlas.overview.ready");
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    const library = screen.getByTestId("atlas-library");
    const trigger = screen.getByRole("button", { name: "atlas.settings.title" });
    await user.click(trigger);
    expect(screen.getByTestId("atlas-settings")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-library")).toBe(library);
    await user.click(screen.getByRole("button", { name: "close-settings" }));
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("button", { name: "atlas.overview.openSettings" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("atlas-settings-status-dot")).not.toBeInTheDocument();
  });

  it("preserves library drafts through search, settings and closing", async () => {
    const user = userEvent.setup();
    render(<AtlasWorkbench />);
    await screen.findByTitle("atlas.overview.ready");
    const draft = screen.getByRole("textbox", { name: "library-draft" });
    await user.type(draft, "keep me");
    await user.click(screen.getByRole("button", { name: "dirty-library" }));
    const trigger = screen.getByRole("button", { name: "atlas.search.title" });
    await user.click(trigger);
    expect(screen.getByTestId("atlas-search")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "close-search" }));
    expect(draft).toHaveValue("keep me");
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "search-settings" }));
    expect(screen.queryByTestId("atlas-search")).not.toBeInTheDocument();
    expect(screen.getByTestId("atlas-settings")).toBeInTheDocument();
    expect(screen.queryByText("atlas.library.document.unsavedDescription")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "close-settings" }));
    expect(screen.getByRole("textbox", { name: "library-draft" })).toBe(draft);
    expect(draft).toHaveValue("keep me");
    expect(trigger).toHaveFocus();
  });

  it.each([
    ["unconfigured", "bg-warning"],
    ["unavailable", "bg-danger"],
  ])("marks the settings button when the model is %s", async (status, color) => {
    const user = userEvent.setup();
    api.getAtlasModel.mockResolvedValue({ ...model, status });
    render(<AtlasWorkbench />);
    const trigger = await screen.findByTitle("atlas.overview." + status);
    expect(trigger).toHaveAccessibleName("atlas.settings.title");
    expect(screen.getByTestId("atlas-settings-status-dot")).toHaveClass(color);
    await user.click(trigger);
    expect(screen.getByTestId("atlas-settings")).toBeInTheDocument();
  });
});
