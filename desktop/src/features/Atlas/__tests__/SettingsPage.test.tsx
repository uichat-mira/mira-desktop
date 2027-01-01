// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getAtlasModel: vi.fn(),
  getAtlasAgent: vi.fn().mockResolvedValue({ state: "ready", agentEnabled: false }),
  checkAtlasAgent: vi.fn(), setAtlasAgent: vi.fn(),
  getAtlasIndexStatus: vi.fn(),
  getAtlasRetrieval: vi.fn(),
  listAtlasIndexJobs: vi.fn(),
  saveAtlasModel: vi.fn(),
  saveAtlasRetrieval: vi.fn(),
  resetAtlasRetrieval: vi.fn(),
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

const retrievalPolicy = {
  mode: "hybrid" as const,
  lexicalWeight: 50,
  vectorWeight: 50,
  rrfK: 60,
  candidateLimit: 40,
  defaultLimit: 8,
};

const retrievalView = {
  policy: retrievalPolicy,
  defaults: retrievalPolicy,
  limits: {
    minWeight: 1,
    maxWeight: 99,
    maxRrfK: 1000,
    maxCandidateLimit: 200,
    maxDefaultLimit: 20,
  },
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
    api.getAtlasAgent.mockResolvedValue({state:"ready",agentEnabled:false});
    api.getAtlasModel.mockResolvedValue(configuredModel);
    api.getAtlasIndexStatus.mockResolvedValue(indexStatus);
    api.getAtlasRetrieval.mockResolvedValue(retrievalView);
    api.listAtlasIndexJobs.mockResolvedValue([runningJob, failedJob]);
    api.saveAtlasModel.mockResolvedValue(configuredModel);
    api.saveAtlasRetrieval.mockImplementation(async (policy) => ({
      ...retrievalView,
      policy,
    }));
    api.resetAtlasRetrieval.mockResolvedValue(retrievalView);
    api.testAtlasModel.mockResolvedValue({ ok: true, dimensions: 1024, fingerprint: "fp-1" });
    api.rebuildAtlasIndex.mockResolvedValue({ created: true, job: runningJob });
    api.resumeAtlasIndex.mockResolvedValue({ requested: true, reason: "admitted" });
    api.cancelAtlasIndex.mockResolvedValue({ cancellationRequested: false });
    api.retryAtlasIndexJob.mockResolvedValue(runningJob);
  });

  it("only reads jobs on a visible index tab and never overlaps a slow poll", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.useFakeTimers();
    const { unmount } = renderPage();
    try {
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(api.listAtlasIndexJobs).not.toHaveBeenCalled();
      expect(api.getAtlasIndexStatus).not.toHaveBeenCalled();
      api.listAtlasIndexJobs.mockImplementationOnce(() => new Promise(() => {}));
      fireEvent.mouseDown(screen.getByRole("tab", { name: "atlas.settings.index.section" }));
      await act(() => vi.advanceTimersByTimeAsync(16_000));
      expect(api.listAtlasIndexJobs).toHaveBeenCalledTimes(1);
      const first = api.listAtlasIndexJobs.mock.calls[0][1].signal;
      hidden.mockReturnValue(true);
      fireEvent(document, new Event("visibilitychange"));
      expect(first.aborted).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(api.listAtlasIndexJobs).toHaveBeenCalledTimes(1);
      hidden.mockReturnValue(false);
      fireEvent(document, new Event("visibilitychange"));
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      expect(api.listAtlasIndexJobs).toHaveBeenCalledTimes(3);
      fireEvent.mouseDown(screen.getByRole("tab", { name: "atlas.settings.model.section" }));
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(api.listAtlasIndexJobs).toHaveBeenCalledTimes(3);
      api.listAtlasIndexJobs.mockImplementationOnce(() => new Promise(() => {}));
      fireEvent.mouseDown(screen.getByRole("tab", { name: "atlas.settings.index.section" }));
      const last = api.listAtlasIndexJobs.mock.calls[3][1].signal;
      unmount();
      expect(last.aborted).toBe(true);
      fireEvent(document, new Event("visibilitychange"));
      expect(api.listAtlasIndexJobs).toHaveBeenCalledTimes(4);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it("ignores an old job result after an explicit refresh and recovers from a read failure", async () => {
    let resolveOld!: (jobs: unknown[]) => void;
    api.listAtlasIndexJobs.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    api.listAtlasIndexJobs.mockRejectedValueOnce(new Error("jobs offline"));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("tab", { name: "atlas.settings.index.section" }));
    await user.click(screen.getByRole("button", { name: "atlas.common.refresh" }));
    expect(await screen.findByText("jobs offline")).toBeVisible();
    expect(api.listAtlasIndexJobs.mock.calls[0][1].signal.aborted).toBe(true);
    await user.click(screen.getByRole("button", { name: "atlas.common.refresh" }));
    expect(await screen.findByText("job-failed")).toBeVisible();
    await act(async () => { resolveOld([]); });
    expect(screen.getByText("job-failed")).toBeVisible();
    expect(screen.queryByText("jobs offline")).not.toBeInTheDocument();
  });

  it("keeps Agent consent separate from embedding consent and supports recheck", async () => {
    api.setAtlasAgent.mockResolvedValue({state:"ready",agentEnabled:true});
    api.checkAtlasAgent.mockResolvedValue({state:"unverified",agentEnabled:true});
    renderPage();
    await userEvent.setup().click(await screen.findByRole("tab", {name:"atlas.settings.mcp.section"}));
    const grant = await screen.findByLabelText("atlas.settings.agent.grant");
    await waitFor(() => expect(grant).toBeEnabled());
    expect(grant).not.toBeChecked();
    fireEvent.click(grant);
    await waitFor(() => expect(grant).toBeChecked());
    expect(api.setAtlasAgent).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByText("atlas.settings.agent.check"));
    expect(await screen.findByText("atlas.settings.agent.unverified")).toBeInTheDocument();
    expect(api.testAtlasModel).not.toHaveBeenCalled();
  });

  it("renders target/active separation and real business plus native job receipts", async () => {
    renderPage();

    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "atlas.settings.storage.section" }));
    expect(screen.getByText("database-id")).toBeVisible();
    expect(screen.getByText("/synthetic/atlas.sqlite", { exact: true })).toBeVisible();
    expect(screen.getByText("2.0 KB")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "atlas.settings.mcp.section" }));
    expect(screen.getByText(/"command": "atlas-mcp"/)).toHaveTextContent("/synthetic/atlas.sqlite");
    await user.click(screen.getByRole("tab", { name: "atlas.settings.index.section" }));
    expect(screen.getByText("atlas.settings.index.retrievable")).toBeVisible();
    expect(screen.getByText("atlas.settings.rerank.notConfigured")).toBeVisible();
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
    const consent = screen.getByRole("checkbox", { name: /atlas.settings.model.egress/ });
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

  it("switches to the built-in model without a key or cloud permission", async () => {
    const user = userEvent.setup();
    renderPage();
    const provider = await screen.findByLabelText("atlas.settings.model.provider");
    await user.click(provider);
    await user.click(await screen.findByText("atlas.settings.model.providerBuiltin"));
    expect(screen.queryByLabelText("atlas.settings.model.credential")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /atlas.settings.model.egress/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "atlas.settings.model.save" }));
    expect(api.saveAtlasModel).toHaveBeenCalledWith({
      provider: "builtin", model: "bge-small-zh-v1.5", dimensions: 512, endpoint: "", allowCloudTextEgress: false,
    });
  });

  it("defaults egress authorization off and saves it only after explicit consent", async () => {
    const user = userEvent.setup();
    api.getAtlasModel.mockResolvedValue(unconfiguredModel);
    api.saveAtlasModel.mockResolvedValue({
      ...configuredModel,
      config: { ...configuredModel.config, allowCloudTextEgress: true },
    });
    renderPage(unconfiguredModel);

    const consent = await screen.findByRole("checkbox", { name: /atlas.settings.model.egress/ });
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

  it("revokes the saved grant without submitting or dropping draft edits", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const revoked = {
      ...configuredModel,
      config: { ...configuredModel.config, allowCloudTextEgress: false },
    };
    api.saveAtlasModel.mockResolvedValue(revoked);
    api.getAtlasModel.mockResolvedValueOnce(configuredModel).mockResolvedValue(revoked);
    renderPage(configuredModel, indexStatus, onClose);

    const model = await screen.findByLabelText("atlas.settings.model.model");
    await user.clear(model);
    await user.type(model, "draft-model");
    await user.type(screen.getByLabelText("atlas.settings.model.credential"), "draft-key");
    await user.click(screen.getByRole("checkbox", { name: /atlas.settings.model.egress/ }));
    await user.click(screen.getByRole("button", { name: "atlas.settings.model.revoke" }));
    const dialog = screen.getAllByRole("dialog").find((item) =>
      within(item).queryByText("atlas.settings.model.revokeDescription"),
    )!;
    await user.click(within(dialog).getByRole("button", { name: "atlas.common.confirm" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "atlas.settings.model.save" })).toBeEnabled());
    expect(api.saveAtlasModel).toHaveBeenCalledTimes(1);
    expect(api.saveAtlasModel).toHaveBeenCalledWith({
      provider: "cloudflare", model: "@cf/baai/bge-m3", dimensions: 1024,
      endpoint: "0123456789abcdef0123456789abcdef", allowCloudTextEgress: false,
    });
    expect(screen.getByLabelText("atlas.settings.model.model")).toHaveValue("draft-model");
    expect(screen.getByLabelText("atlas.settings.model.credential")).toHaveValue("draft-key");
    expect(screen.getByRole("checkbox", { name: /atlas.settings.model.egress/ })).not.toBeChecked();
    await user.keyboard("{Escape}");
    expect(await screen.findByText("atlas.settings.unsavedDescription")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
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

    await user.click(await screen.findByRole("tab", { name: "atlas.settings.index.section" }));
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
    await user.click(screen.getByRole("tab", { name: "atlas.settings.storage.section" }));
    expect(screen.getByText("database-id")).toBeInTheDocument();
  });

  it("keeps unsaved model edits when navigating the settings tabs by keyboard", async () => {
    const user = userEvent.setup();
    renderPage();
    const tab = await screen.findByRole("tab", { name: "atlas.settings.model.section" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    const input = screen.getByLabelText("atlas.settings.model.model");
    await user.type(input, "-draft");
    await user.click(tab);
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("tabpanel", { name: "atlas.settings.index.section" })).toBeVisible();
    await user.keyboard("{Home}");
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    expect(input).toHaveValue(configuredModel.config.model + "-draft");
    expect(api.saveAtlasModel).not.toHaveBeenCalled();
  });

  it("links weights, saves the full retrieval policy and acknowledges persistence", async () => {
    const user = userEvent.setup();
    renderPage();
    await userEvent.setup().click(await screen.findByRole("tab", {name:"atlas.settings.retrieval.section"}));
    const slider = await screen.findByLabelText("atlas.settings.retrieval.lexicalWeight");
    expect(slider).toHaveValue("50");
    fireEvent.change(slider, { target: { value: "30" } });
    expect(slider).toHaveValue("30");

    const rrfK = screen.getByLabelText("atlas.settings.retrieval.rrfK");
    await user.clear(rrfK);
    await user.type(rrfK, "5");
    const candidates = screen.getByLabelText("atlas.settings.retrieval.candidateLimit");
    await user.clear(candidates);
    await user.type(candidates, "50");
    const defaultLimit = screen.getByLabelText("atlas.settings.retrieval.defaultLimit");
    await user.clear(defaultLimit);
    await user.type(defaultLimit, "10");

    await user.click(screen.getByRole("button", { name: "atlas.settings.retrieval.save" }));
    await waitFor(() =>
      expect(api.saveAtlasRetrieval).toHaveBeenCalledWith({
        mode: "hybrid",
        lexicalWeight: 30,
        vectorWeight: 70,
        rrfK: 5,
        candidateLimit: 50,
        defaultLimit: 10,
      }),
    );
    expect(await screen.findByText("atlas.settings.retrieval.saved")).toBeInTheDocument();
  });

  it("disables weight editing in pure modes while retaining the hybrid split", async () => {
    const user = userEvent.setup();
    renderPage();
    await userEvent.setup().click(await screen.findByRole("tab", {name:"atlas.settings.retrieval.section"}));
    await screen.findByRole("button", { name: "atlas.settings.retrieval.save" });
    await user.click(screen.getByLabelText("atlas.settings.retrieval.modes.lexical"));
    const slider = screen.getByLabelText("atlas.settings.retrieval.lexicalWeight");
    expect(slider).toBeDisabled();
    expect(slider).toHaveValue("100");
    await user.click(screen.getByRole("button", { name: "atlas.settings.retrieval.save" }));
    await waitFor(() =>
      expect(api.saveAtlasRetrieval).toHaveBeenCalledWith({
        mode: "lexical",
        lexicalWeight: 50,
        vectorWeight: 50,
        rrfK: 60,
        candidateLimit: 40,
        defaultLimit: 8,
      }),
    );

    api.saveAtlasRetrieval.mockClear();
    await user.click(screen.getByLabelText("atlas.settings.retrieval.modes.vector"));
    const vectorSlider = screen.getByLabelText("atlas.settings.retrieval.lexicalWeight");
    expect(vectorSlider).toBeDisabled();
    expect(vectorSlider).toHaveValue("0");
    await user.click(screen.getByRole("button", { name: "atlas.settings.retrieval.save" }));
    await waitFor(() =>
      expect(api.saveAtlasRetrieval).toHaveBeenCalledWith({
        mode: "vector",
        lexicalWeight: 50,
        vectorWeight: 50,
        rrfK: 60,
        candidateLimit: 40,
        defaultLimit: 8,
      }),
    );
  });

  it("rejects incoherent retrieval bounds before saving", async () => {
    const user = userEvent.setup();
    renderPage();
    await userEvent.setup().click(await screen.findByRole("tab", {name:"atlas.settings.retrieval.section"}));
    const candidates = await screen.findByLabelText("atlas.settings.retrieval.candidateLimit");
    await user.clear(candidates);
    await user.type(candidates, "5");
    await user.click(screen.getByRole("button", { name: "atlas.settings.retrieval.save" }));
    expect(
      await screen.findByText("atlas.settings.retrieval.candidateBelowLimit"),
    ).toBeInTheDocument();
    expect(api.saveAtlasRetrieval).not.toHaveBeenCalled();
  });

  it("restores retrieval defaults through the reset API and protects unsaved retrieval changes", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const customView = {
      ...retrievalView,
      policy: {
        mode: "vector" as const,
        lexicalWeight: 30,
        vectorWeight: 70,
        rrfK: 5,
        candidateLimit: 50,
        defaultLimit: 10,
      },
    };
    api.getAtlasRetrieval.mockResolvedValue(customView);
    api.resetAtlasRetrieval.mockResolvedValue(retrievalView);
    renderPage(configuredModel, indexStatus, onClose);
    await userEvent.setup().click(await screen.findByRole("tab", {name:"atlas.settings.retrieval.section"}));

    await screen.findByRole("button", { name: "atlas.settings.retrieval.restore" });
    expect(screen.getByLabelText("atlas.settings.retrieval.rrfK")).toHaveValue(5);
    await user.click(screen.getByRole("button", { name: "atlas.settings.retrieval.restore" }));
    await waitFor(() => expect(api.resetAtlasRetrieval).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("atlas.settings.retrieval.restored")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText("atlas.settings.retrieval.rrfK")).toHaveValue(60),
    );
    expect(screen.getByLabelText("atlas.settings.retrieval.modes.hybrid")).toBeChecked();

    await user.click(screen.getByLabelText("atlas.settings.retrieval.modes.lexical"));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("atlas.settings.unsavedDescription")).toBeInTheDocument();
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
