// @vitest-environment jsdom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getAtlasModel: vi.fn(),
  getAtlasIndexStatus: vi.fn(),
  listAtlasIndexJobs: vi.fn(),
  saveAtlasModel: vi.fn(),
  testAtlasModel: vi.fn(),
  rebuildAtlasIndex: vi.fn(),
  resumeAtlasIndex: vi.fn(),
  cancelAtlasIndex: vi.fn(),
  retryAtlasIndexJob: vi.fn(),
}));

vi.mock("@/shared/api/atlas", () => api);
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

import SettingsPage from "../pages/SettingsPage";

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

const indexStatus = {
  database: { dbPath: "/synthetic/atlas.sqlite", databaseId: "database-id", schemaVersion: 3, sqliteVersion: "3.54.1", sizeBytes: 2048 },
  corpusVersion: 4,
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
    corpusVersion: 4,
    createdAt: "2026-12-01T00:00:00.000Z",
    chunks: 12,
    stale: false,
  },
  collections: { total: 2, active: 2, disabled: 0 },
  documents: { active: 3, disabled: 0, deleted: 0, pending: 1, indexed: 2 },
  jobs: { queued: 1, dispatched: 1, succeeded: 2, failed: 1 },
  recentJobs: [],
  driverFailure: null,
};

const runningJob = {
  id: "job-dispatched",
  fingerprint: "fp-1",
  providerId: "cloudflare",
  model: "@cf/baai/bge-m3",
  dimensions: 1024,
  chunkStrategy: "sentence-window-v1",
  status: "dispatched" as const,
  attempt: 1,
  generationId: null,
  nativeTaskId: null,
  embeddingReceipt: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  dispatchedAt: "2026-12-01T00:00:01.000Z",
  finishedAt: null,
  failureCode: null,
  failureReason: null,
  nativeTask: null,
};

const failedJob = {
  ...runningJob,
  id: "job-failed",
  status: "failed" as const,
  nativeTask: {
    id: 42,
    status: "failed",
    outcome: "failed",
    abortRequested: false,
    restarts: 1,
  },
  failureCode: "EMBEDDING_FAILED",
  failureReason: "Atlas embedding request failed",
};

function renderPage(model = configuredModel, status = indexStatus, onClose = vi.fn()) {
  return render(
    <SettingsPage
      model={model}
      indexStatus={status as never}
      onRefreshOverview={vi.fn().mockResolvedValue(undefined)}
      onClose={onClose}
    />,
  );
}

describe("Atlas SettingsPage", () => {
  beforeEach(() => {
    Object.values(api).forEach((mock) => mock.mockReset());
    api.getAtlasModel.mockResolvedValue(configuredModel);
    api.getAtlasIndexStatus.mockResolvedValue(indexStatus);
    api.listAtlasIndexJobs.mockResolvedValue([runningJob, failedJob]);
    api.saveAtlasModel.mockResolvedValue(configuredModel);
    api.testAtlasModel.mockResolvedValue({ ok: true, dimensions: 1024, fingerprint: "fp-1" });
    api.rebuildAtlasIndex.mockResolvedValue({ created: true, job: runningJob });
    api.resumeAtlasIndex.mockResolvedValue({ requested: true, reason: "admitted" });
    api.cancelAtlasIndex.mockResolvedValue({ cancellationRequested: false });
    api.retryAtlasIndexJob.mockResolvedValue(runningJob);
  });

  it("renders target/active separation and real business plus native job receipts", async () => {
    renderPage();

    expect(await screen.findByText("atlas.settings.index.retrievable")).toBeInTheDocument();
    expect(screen.getByText("database-id")).toBeInTheDocument();
    expect(screen.getByText("/synthetic/atlas.sqlite", { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/"command": "atlas-mcp"/)).toHaveTextContent("/synthetic/atlas.sqlite");
    expect(screen.getByText("2.0 KB")).toBeInTheDocument();

    expect(await screen.findByText("job-dispatched")).toBeInTheDocument();
    expect(screen.getByText("atlas.settings.index.jobDispatchedNoNative")).toBeInTheDocument();
    expect(screen.getByText("job-failed")).toBeInTheDocument();
    expect(screen.getByText(/failed \/ failed/)).toBeInTheDocument();
    expect(screen.getByText("Atlas embedding request failed")).toBeInTheDocument();
    expect(screen.getAllByText(/atlas.settings.index.businessStatus/).length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("succeeded");
    expect(document.body.textContent).toContain("failed");
  });

  it("requires a new credential after an endpoint change and never renders the typed secret after save", async () => {
    const user = userEvent.setup();
    const updated = {
      ...configuredModel,
      config: {
        ...configuredModel.config,
        endpoint: "fedcba9876543210fedcba9876543210",
      },
    };
    api.saveAtlasModel.mockResolvedValue(updated);
    api.getAtlasModel
      .mockResolvedValueOnce(configuredModel)
      .mockResolvedValue(updated);
    renderPage();

    const account = await screen.findByLabelText("atlas.settings.model.accountId");
    await user.clear(account);
    await user.type(account, "fedcba9876543210fedcba9876543210");
    await user.click(screen.getByRole("button", { name: "atlas.settings.model.save" }));

    expect(api.saveAtlasModel).not.toHaveBeenCalled();
    expect(
      await screen.findByText("atlas.settings.model.endpointCredentialRequired"),
    ).toBeInTheDocument();
    expect(api.saveAtlasModel).not.toHaveBeenCalled();

    const credential = screen.getByLabelText("atlas.settings.model.credential");
    expect(credential).toHaveAttribute("type", "password");
    await user.type(credential, "secret-value");
    const consent = screen.getByRole("checkbox");
    expect(consent).not.toBeChecked();
    expect(screen.getByRole("button", { name: "atlas.settings.model.test" })).toBeDisabled();
    await user.click(consent);
    await user.click(screen.getByRole("button", { name: "atlas.settings.model.save" }));

    await waitFor(() => expect(api.saveAtlasModel).toHaveBeenCalledTimes(1));
    expect(api.saveAtlasModel).toHaveBeenCalledWith({
      provider: "cloudflare",
      model: "@cf/baai/bge-m3",
      dimensions: 1024,
      endpoint: "fedcba9876543210fedcba9876543210",
      allowCloudTextEgress: true,
      credential: "secret-value",
    });
    await waitFor(() => expect(screen.getByLabelText("atlas.settings.model.credential")).toHaveValue(""));
    expect(screen.queryByDisplayValue("secret-value")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("secret-value");
  });

  it("defaults egress authorization off and saves it only after explicit consent", async () => {
    const user = userEvent.setup();
    api.getAtlasModel.mockResolvedValue(unconfiguredModel);
    api.saveAtlasModel.mockResolvedValue({
      ...configuredModel,
      config: { ...configuredModel.config, allowCloudTextEgress: true },
    });
    renderPage(unconfiguredModel);

    const consent = await screen.findByRole("checkbox");
    expect(consent).not.toBeChecked();
    await user.type(screen.getByLabelText("atlas.settings.model.model"), "@cf/baai/bge-m3");
    await user.type(
      screen.getByLabelText("atlas.settings.model.accountId"),
      "0123456789abcdef0123456789abcdef",
    );
    await user.type(screen.getByLabelText("atlas.settings.model.credential"), "secret-value");
    await user.click(consent);
    await user.click(screen.getByRole("button", { name: "atlas.settings.model.save" }));

    await waitFor(() => expect(api.saveAtlasModel).toHaveBeenCalledTimes(1));
    expect(api.saveAtlasModel).toHaveBeenCalledWith(
      expect.objectContaining({ allowCloudTextEgress: true, credential: "secret-value" }),
    );
  });

  it("revokes egress authorization through the real save route without resending a credential", async () => {
    const user = userEvent.setup();
    api.saveAtlasModel.mockResolvedValue({
      ...configuredModel,
      config: { ...configuredModel.config, allowCloudTextEgress: false },
    });
    renderPage();

    await user.click(await screen.findByRole("button", { name: "atlas.settings.model.revoke" }));
    const dialog = screen.getAllByRole("dialog").find((item) => within(item).queryByText("atlas.settings.model.revokeDescription"))!;
    expect(within(dialog).getByText("atlas.settings.model.revokeDescription")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "atlas.common.confirm" }));

    await waitFor(() => expect(api.saveAtlasModel).toHaveBeenCalledTimes(1));
    expect(api.saveAtlasModel).toHaveBeenCalledWith({
      provider: "cloudflare",
      model: "@cf/baai/bge-m3",
      dimensions: 1024,
      endpoint: "0123456789abcdef0123456789abcdef",
      allowCloudTextEgress: false,
    });
    expect(api.saveAtlasModel.mock.calls[0][0]).not.toHaveProperty("credential");
  });

  it("gates connection tests on an authorized provider and states that success is not an index", async () => {
    const user = userEvent.setup();
    api.getAtlasModel.mockResolvedValue(unconfiguredModel);
    const first = renderPage(unconfiguredModel);
    expect(
      await screen.findByRole("button", { name: "atlas.settings.model.test" }),
    ).toBeDisabled();
    expect(screen.getByText("atlas.settings.model.testNotIndex")).toBeInTheDocument();
    first.unmount();

    api.getAtlasModel.mockResolvedValue(configuredModel);
    renderPage();
    const testButton = await screen.findByRole("button", { name: "atlas.settings.model.test" });
    await waitFor(() => expect(testButton).toBeEnabled());
    await user.click(testButton);
    await waitFor(() => expect(api.testAtlasModel).toHaveBeenCalledTimes(1));
    expect(screen.getByText("atlas.settings.model.testSuccessTitle")).toBeInTheDocument();
    expect(screen.getByText("atlas.settings.model.testNotIndex")).toBeInTheDocument();
  });

  it("maps rebuild, resume, cancel, and retry acknowledgements to the real APIs", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole("button", { name: "atlas.settings.index.rebuild" }));
    expect(await screen.findByText("atlas.settings.index.rebuildQueued")).toBeInTheDocument();
    expect(api.rebuildAtlasIndex).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "atlas.settings.index.resume" }));
    expect(await screen.findByText("atlas.settings.index.resumeAdmitted")).toBeInTheDocument();
    expect(api.resumeAtlasIndex).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "atlas.settings.index.cancel" }));
    expect(await screen.findByText("atlas.settings.index.cancelNone")).toBeInTheDocument();
    expect(api.cancelAtlasIndex).toHaveBeenCalledTimes(1);

    const retry = await screen.findByRole("button", { name: "atlas.settings.index.retry" });
    await user.click(retry);
    await waitFor(() => expect(api.retryAtlasIndexJob).toHaveBeenCalledWith("job-failed"));
    expect(await screen.findByText("atlas.settings.index.retryQueued")).toBeInTheDocument();
  });

  it("shows a load failure with retry and never fabricates storage fields", async () => {
    const user = userEvent.setup();
    api.getAtlasModel.mockRejectedValueOnce(new Error("settings offline"));
    renderPage();

    expect(await screen.findByText("settings offline")).toBeInTheDocument();
    api.getAtlasModel.mockResolvedValue(configuredModel);
    await user.click(screen.getByRole("button", { name: "atlas.common.retry" }));
    await waitFor(() => expect(screen.queryByText("settings offline")).not.toBeInTheDocument());
    expect(screen.getByText("database-id")).toBeInTheDocument();
  });

  it("closes a clean settings dialog and protects unsaved changes on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderPage(configuredModel, indexStatus, onClose);
    const modelInput = await screen.findByLabelText("atlas.settings.model.model");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    onClose.mockClear();
    await user.type(modelInput, "-draft");
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("atlas.settings.unsavedDescription")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("atlas.settings.unsavedDescription")).not.toBeInTheDocument();
    expect(modelInput).toHaveValue(configuredModel.config.model + "-draft");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "atlas.common.confirm" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.saveAtlasModel).not.toHaveBeenCalled();
  });
});
