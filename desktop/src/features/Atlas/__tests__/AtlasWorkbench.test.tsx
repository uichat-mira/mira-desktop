// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listAtlasCollections: vi.fn(),
  getAtlasIndexStatus: vi.fn(),
  getAtlasModel: vi.fn(),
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
      <button type="button" onClick={() => onEditingChange(true)}>
        dirty-library
      </button>
    </div>
  ),
}));
vi.mock("../pages/SearchPage", () => ({
  default: () => <div data-testid="atlas-search" />,
}));
vi.mock("../pages/SettingsPage", () => ({
  default: () => <div data-testid="atlas-settings" />,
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

describe("Atlas workbench shell", () => {
  beforeEach(() => {
    api.listAtlasCollections.mockReset();
    api.getAtlasIndexStatus.mockReset();
    api.getAtlasModel.mockReset();
    api.listAtlasCollections.mockResolvedValue(collections);
    api.getAtlasIndexStatus.mockResolvedValue(indexStatus);
    api.getAtlasModel.mockResolvedValue(model);
  });

  it("renders the header status and switches the three tabs with keyboard support", async () => {
    const user = userEvent.setup();
    render(<AtlasWorkbench />);

    expect(await screen.findByText("atlas.overview.ready")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "atlas.page.tabs.library" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("atlas-library")).toBeInTheDocument();

    const libraryTab = screen.getByRole("tab", { name: "atlas.page.tabs.library" });
    libraryTab.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByTestId("atlas-search")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "atlas.page.tabs.search" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(screen.getByRole("tab", { name: "atlas.page.tabs.settings" }));
    expect(screen.getByTestId("atlas-settings")).toBeInTheDocument();
  });

  it("asks before switching tabs while the library reports unsaved edits", async () => {
    const user = userEvent.setup();
    render(<AtlasWorkbench />);
    await screen.findByTestId("atlas-library");

    await user.click(screen.getByRole("button", { name: "dirty-library" }));
    await user.click(screen.getByRole("tab", { name: "atlas.page.tabs.search" }));

    expect(screen.getByText("atlas.library.document.unsavedDescription")).toBeInTheDocument();
    expect(screen.getByTestId("atlas-library")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "atlas.common.cancel" }));
    expect(screen.getByTestId("atlas-library")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "atlas.page.tabs.search" }));
    await user.click(screen.getByRole("button", { name: "atlas.common.confirm" }));
    await waitFor(() => expect(screen.getByTestId("atlas-search")).toBeInTheDocument());
  });
});
