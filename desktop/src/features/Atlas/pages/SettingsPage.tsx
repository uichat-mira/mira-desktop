import * as Tabs from "@radix-ui/react-tabs";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Ban,
  Database,
  FlaskConical,
  ListChecks,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldOff,
  Terminal,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import Alert from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import ExpandableSection from "@/shared/ui/ExpandableSection";
import { NumberInput, TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { ModalShell } from "@/shared/ui/Modal";
import Skeleton from "@/shared/ui/Skeleton";
import Slider from "@/shared/ui/Slider";
import {
  cancelAtlasIndex,
  getAtlasModel,
  getAtlasAgent, checkAtlasAgent, setAtlasAgent, type AtlasAgentAccess,
  getAtlasRetrieval,
  listAtlasIndexJobs,
  rebuildAtlasIndex,
  resetAtlasRetrieval,
  resumeAtlasIndex,
  retryAtlasIndexJob,
  saveAtlasModel,
  saveAtlasRetrieval,
  testAtlasModel,
  type AtlasIndexJob,
  type AtlasIndexStatus,
  type AtlasModelProvider,
  type AtlasModelStatus,
  type AtlasModelView,
  type AtlasRetrievalMode,
  type AtlasRetrievalPolicy,
  type AtlasRetrievalView,
} from "@/shared/api/atlas";
import { useVisiblePolling } from "@/shared/lib/useVisiblePolling";
import { ApiError } from "@/shared/lib/request";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { AtlasConfirmDialog } from "../components/AtlasConfirmDialog";
import { AtlasPill, type AtlasPillTone } from "../components/AtlasPill";
import { deriveOverview, modelIsActive } from "../status";

interface ModelForm {
  provider: AtlasModelProvider;
  model: string;
  dimensions: number;
  endpoint: string;
  allowCloudTextEgress: boolean;
}

const emptyForm: ModelForm = {
  provider: "cloudflare",
  model: "",
  dimensions: 1024,
  endpoint: "",
  allowCloudTextEgress: false,
};

function formFromView(view: AtlasModelView | null): ModelForm {
  if (!view?.config) return emptyForm;
  return {
    provider: view.config.provider,
    model: view.config.model,
    dimensions: view.config.dimensions,
    endpoint: view.config.endpoint,
    allowCloudTextEgress: view.config.allowCloudTextEgress,
  };
}

type RetrievalForm = AtlasRetrievalPolicy;

function retrievalFormFromPolicy(policy: AtlasRetrievalPolicy): RetrievalForm {
  return {
    mode: policy.mode,
    lexicalWeight: policy.lexicalWeight,
    vectorWeight: policy.vectorWeight,
    rrfK: policy.rrfK,
    candidateLimit: policy.candidateLimit,
    defaultLimit: policy.defaultLimit,
  };
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusTone(status: AtlasModelStatus): AtlasPillTone {
  if (status === "configured") return "success";
  if (status === "unavailable") return "danger";
  return "warning";
}

function jobTone(job: AtlasIndexJob): AtlasPillTone {
  if (job.status === "succeeded") return "success";
  if (job.status === "failed") return "danger";
  return "warning";
}

function errorText(error: unknown, fallback: string) {
  if (error instanceof ApiError) return `${error.code ?? "ERROR"} · ${error.message}`;
  if (error instanceof Error) return error.message;
  return fallback;
}

export default function SettingsPage({
  model,
  indexStatus: status,
  indexError,
  onRefreshOverview,
  onClose,
}: {
  model: AtlasModelView | null;
  indexStatus: AtlasIndexStatus | null;
  indexError?: string;
  onRefreshOverview: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const egressId = useId();
  const [modelView, setModelView] = useState<AtlasModelView | null>(model);
  const [retrievalView, setRetrievalView] = useState<AtlasRetrievalView | null>(null);
  const [retrievalForm, setRetrievalForm] = useState<RetrievalForm | null>(null);
  const [tab, setTab] = useState("model");
  const [jobs, setJobs] = useState<AtlasIndexJob[] | null>(null);
  const [jobsError, setJobsError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<ModelForm>(() => formFromView(model));
  const [credential, setCredential] = useState("");
  const [formError, setFormError] = useState("");
  const [retrievalError, setRetrievalError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retrievalSaving, setRetrievalSaving] = useState(false);
  const [agent, setAgent] = useState<AtlasAgentAccess>();
  const [checking, setChecking] = useState(false);
  const agentRequest = useRef(0);
  const refreshAgent = useCallback(async (operation = getAtlasAgent) => {
    const request = ++agentRequest.current;
    try {
      const result = await operation();
      if (request === agentRequest.current) setAgent(result);
    } catch {
      if (request === agentRequest.current) setAgent(undefined);
    }
  }, []);
  const updateAgent = async (operation: typeof getAtlasAgent) => {
    setChecking(true);
    try { await refreshAgent(operation); }
    finally { setChecking(false); }
  };
  const [testing, setTesting] = useState(false);
  useEffect(() => { void refreshAgent(); }, [modelView, testing, refreshAgent]);
  const [testResult, setTestResult] = useState("");
  const [testError, setTestError] = useState("");
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");
  const formInitialized = useRef(false);
  const formTouched = useRef(false);
  const retrievalTouched = useRef(false);

  const applyModelView = useCallback((view: AtlasModelView, initializeForm: boolean) => {
    setModelView(view);
    if (initializeForm || !formInitialized.current) {
      setForm(formFromView(view));
      formInitialized.current = true;
    }
  }, []);

  const loadAll = useCallback(
    async (initializeForm = false) => {
      setLoading(true);
      setLoadError("");
      try {
        const [nextModel, nextRetrieval] = await Promise.all([
          getAtlasModel(),
          getAtlasRetrieval(),
        ]);
        applyModelView(nextModel, initializeForm && !formTouched.current);
        setRetrievalView(nextRetrieval);
        if (!retrievalTouched.current) {
          setRetrievalForm(retrievalFormFromPolicy(nextRetrieval.policy));
        }
      } catch (error) {
        setLoadError(errorText(error, t("atlas.settings.loadFailed")));
      } finally {
        setLoading(false);
      }
    },
    [applyModelView, t],
  );

  useEffect(() => {
    void loadAll(true);
  }, [loadAll]);

  const readJobs = useCallback(async (signal: AbortSignal) => {
    try {
      const next = await listAtlasIndexJobs(undefined, { signal });
      if (signal.aborted) return;
      setJobs(next);
      setJobsError("");
    } catch (error) {
      if (!signal.aborted) setJobsError(errorText(error, t("atlas.settings.loadFailed")));
    }
  }, [t]);
  const refreshJobs = useVisiblePolling(readJobs, tab === "index" ? 5000 : null);
  const refreshIndex = () => Promise.all([onRefreshOverview(), refreshJobs()]);

  const config = modelView?.config ?? null;
  const providerEndpointChanged =
    !config ||
    config.provider !== form.provider ||
    config.endpoint !== form.endpoint.trim();
  const local = form.provider === "builtin";
  const credentialRequired = !config || providerEndpointChanged || !config.hasCredential;
  const overview = deriveOverview(status, modelView, loading);
  const retrievalMode = retrievalForm?.mode ?? "hybrid";
  const effectiveLexicalWeight =
    retrievalMode === "lexical"
      ? 100
      : retrievalMode === "vector"
        ? 0
        : retrievalForm?.lexicalWeight ?? 0;
  const effectiveVectorWeight = 100 - effectiveLexicalWeight;

  const updateForm = (patch: Partial<ModelForm>) => {
    formTouched.current = true;
    setForm((current) => {
      const next = { ...current, ...patch };
      // A grant belongs to the disclosed destination and model, not the form.
      if (next.provider !== current.provider || next.endpoint.trim() !== current.endpoint.trim()
        || next.model.trim() !== current.model.trim() || next.dimensions !== current.dimensions) {
        next.allowCloudTextEgress = false;
      }
      return next;
    });
    setTestResult("");
    setTestError("");
    setFormError("");
  };

  const saveModel = async () => {
    const trimmedModel = form.model.trim();
    const trimmedEndpoint = form.endpoint.trim();
    if (!trimmedModel) {
      setFormError(t("atlas.settings.model.modelRequired"));
      return;
    }
    if (!local && !trimmedEndpoint) {
      setFormError(
        form.provider === "cloudflare"
          ? t("atlas.settings.model.accountRequired")
          : t("atlas.settings.model.endpointRequired"),
      );
      return;
    }
    if (!Number.isInteger(form.dimensions) || form.dimensions < 1 || form.dimensions > 8192) {
      setFormError(t("atlas.settings.model.dimensionsInvalid"));
      return;
    }
    if (!local && credentialRequired && !credential.trim()) {
      setFormError(
        providerEndpointChanged
          ? t("atlas.settings.model.endpointCredentialRequired")
          : t("atlas.settings.model.credentialRequired"),
      );
      return;
    }
    setSaving(true);
    setFormError("");
    setTestResult("");
    setTestError("");
    try {
      const next = await saveAtlasModel({
        provider: form.provider,
        model: trimmedModel,
        dimensions: form.dimensions,
        endpoint: trimmedEndpoint,
        allowCloudTextEgress: form.allowCloudTextEgress,
        ...(credential.trim() ? { credential: credential.trim() } : {}),
      });
      setCredential("");
      formTouched.current = false;
      applyModelView(next, true);
      setActionNotice(t("atlas.settings.model.saved"));
      await loadAll(false);
      await onRefreshOverview();
    } catch (error) {
      setFormError(errorText(error, t("atlas.settings.model.saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const revokeEgress = async () => {
    if (!config) return;
    setSaving(true);
    setFormError("");
    setTestResult("");
    setTestError("");
    try {
      const next = await saveAtlasModel({
        provider: config.provider,
        model: config.model,
        dimensions: config.dimensions,
        endpoint: config.endpoint,
        allowCloudTextEgress: false,
      });
      setCredential("");
      formTouched.current = false;
      applyModelView(next, true);
      setRevokeOpen(false);
      setActionNotice(t("atlas.settings.model.revoked"));
      await loadAll(false);
      await onRefreshOverview();
    } catch (error) {
      setRevokeOpen(false);
      setFormError(errorText(error, t("atlas.settings.model.revokeFailed")));
    } finally {
      setSaving(false);
    }
  };

  const runConnectionTest = async () => {
    setTesting(true);
    setTestResult("");
    setTestError("");
    try {
      const result = await testAtlasModel();
      setTestResult(
        t("atlas.settings.model.testSuccess", {
          dimensions: result.dimensions,
          fingerprint: result.fingerprint,
        }),
      );
    } catch (error) {
      setTestError(errorText(error, t("atlas.settings.model.testFailed")));
    } finally {
      setTesting(false);
    }
  };

  const updateRetrievalForm = (patch: Partial<RetrievalForm>) => {
    retrievalTouched.current = true;
    setRetrievalForm((current) => (current ? { ...current, ...patch } : current));
    setRetrievalError("");
  };

  const retrievalPolicyValid = (form: RetrievalForm, view: AtlasRetrievalView): string | null => {
    const { limits } = view;
    if (
      !Number.isInteger(form.lexicalWeight) ||
      !Number.isInteger(form.vectorWeight) ||
      form.lexicalWeight < limits.minWeight ||
      form.lexicalWeight > limits.maxWeight ||
      form.vectorWeight < limits.minWeight ||
      form.vectorWeight > limits.maxWeight ||
      form.lexicalWeight + form.vectorWeight !== 100
    ) {
      return t("atlas.settings.retrieval.invalidWeights");
    }
    if (!Number.isInteger(form.rrfK) || form.rrfK < 1 || form.rrfK > limits.maxRrfK) {
      return t("atlas.settings.retrieval.invalidRrfK", { max: limits.maxRrfK });
    }
    if (
      !Number.isInteger(form.candidateLimit) ||
      form.candidateLimit < 1 ||
      form.candidateLimit > limits.maxCandidateLimit
    ) {
      return t("atlas.settings.retrieval.invalidCandidateLimit", {
        max: limits.maxCandidateLimit,
      });
    }
    if (
      !Number.isInteger(form.defaultLimit) ||
      form.defaultLimit < 1 ||
      form.defaultLimit > limits.maxDefaultLimit
    ) {
      return t("atlas.settings.retrieval.invalidDefaultLimit", { max: limits.maxDefaultLimit });
    }
    if (form.candidateLimit < form.defaultLimit) {
      return t("atlas.settings.retrieval.candidateBelowLimit");
    }
    return null;
  };

  const saveRetrieval = async () => {
    if (!retrievalView || !retrievalForm) return;
    const validation = retrievalPolicyValid(retrievalForm, retrievalView);
    if (validation) {
      setRetrievalError(validation);
      return;
    }
    setRetrievalSaving(true);
    setRetrievalError("");
    try {
      const next = await saveAtlasRetrieval(retrievalForm);
      setRetrievalView(next);
      setRetrievalForm(retrievalFormFromPolicy(next.policy));
      retrievalTouched.current = false;
      setActionNotice(t("atlas.settings.retrieval.saved"));
      await onRefreshOverview();
    } catch (error) {
      setRetrievalError(errorText(error, t("atlas.settings.retrieval.saveFailed")));
    } finally {
      setRetrievalSaving(false);
    }
  };

  const restoreRetrieval = async () => {
    setRetrievalSaving(true);
    setRetrievalError("");
    try {
      const next = await resetAtlasRetrieval();
      setRetrievalView(next);
      setRetrievalForm(retrievalFormFromPolicy(next.policy));
      retrievalTouched.current = false;
      setActionNotice(t("atlas.settings.retrieval.restored"));
      await onRefreshOverview();
    } catch (error) {
      setRetrievalError(errorText(error, t("atlas.settings.retrieval.restoreFailed")));
    } finally {
      setRetrievalSaving(false);
    }
  };

  const runIndexAction = async (key: string, action: () => Promise<string>) => {
    setActionLoading(key);
    setActionError("");
    setActionNotice("");
    try {
      const notice = await action();
      setActionNotice(notice);
      await refreshIndex();
    } catch (error) {
      setActionError(errorText(error, t("atlas.settings.index.actionFailed")));
    } finally {
      setActionLoading(null);
    }
  };

  const rebuild = () =>
    runIndexAction("rebuild", async () => {
      const result = await rebuildAtlasIndex();
      return t(
        result.created
          ? "atlas.settings.index.rebuildQueued"
          : "atlas.settings.index.rebuildExisting",
      );
    });

  const resume = () =>
    runIndexAction("resume", async () => {
      const result = await resumeAtlasIndex();
      if (result.reason === "admitted") return t("atlas.settings.index.resumeAdmitted");
      if (result.reason === "already-running") return t("atlas.settings.index.resumeRunning");
      return t("atlas.settings.index.resumeNoWork");
    });

  const cancel = () =>
    runIndexAction("cancel", async () => {
      const result = await cancelAtlasIndex();
      return result.cancellationRequested
        ? t("atlas.settings.index.cancelRequested")
        : t("atlas.settings.index.cancelNone");
    });

  const retryJob = (job: AtlasIndexJob) =>
    runIndexAction(`retry-${job.id}`, async () => {
      await retryAtlasIndexJob(job.id);
      return t("atlas.settings.index.retryQueued");
    });

  const activeJobs = status ? status.jobs.queued + status.jobs.dispatched : 0;
  const failedJobs = (jobs ?? []).filter((job) => job.status === "failed");
  const hasFailure = Boolean(status?.driverFailure) || failedJobs.length > 0;

  const jobStatusLabel = (job: AtlasIndexJob) => {
    if (job.status === "queued") return t("atlas.settings.index.jobQueued");
    if (job.status === "dispatched") {
      return job.nativeTask
        ? t("atlas.settings.index.jobNative", { status: job.nativeTask.status })
        : t("atlas.settings.index.jobDispatchedNoNative");
    }
    if (job.status === "succeeded") {
      return job.nativeTask && !["completed", "failed", "aborted"].includes(job.nativeTask.status)
        ? t("atlas.settings.index.jobPublishedFinishing")
        : t("atlas.settings.index.jobSucceeded");
    }
    return t("atlas.settings.index.jobFailed");
  };

  const target = status?.indexTarget ?? null;
  const generation = status?.activeGeneration ?? null;

  const mcpConfig = status?.database.dbPath
    ? JSON.stringify({ mcpServers: { atlas: { command: "atlas-mcp", args: ["--db", status.database.dbPath] } } }, null, 2)
    : null;
  const copyMcpConfig = async () => {
    if (!mcpConfig) return;
    try {
      setCopyNotice(t(await copyTextToClipboard(mcpConfig) ? "atlas.settings.mcp.copied" : "atlas.settings.mcp.copyFailed"));
    } catch {
      setCopyNotice(t("atlas.settings.mcp.copyFailed"));
    }
  };
  const mcpTools = useMemo(
    () => [
      { name: "atlas_list", description: t("atlas.settings.mcp.tools.list") },
      { name: "atlas_search", description: t("atlas.settings.mcp.tools.search") },
      { name: "atlas_read", description: t("atlas.settings.mcp.tools.read") },
    ],
    [t],
  );

  const busy = saving || retrievalSaving || testing || actionLoading !== null;
  const requestClose = () => {
    if (busy || revokeOpen || discardOpen) return;
    if (formTouched.current || retrievalTouched.current) setDiscardOpen(true);
    else onClose();
  };

  return (
    <>
      <ModalShell
        open
        title={t("atlas.settings.title")}
        width={960}
        bodyClassName="!pt-0"
        height="min(760px, calc(100vh - 3rem))"
        maxHeight="calc(100vh - 3rem)"
        maskClosable={false}
        closable={!busy}
        enableEscapeClose={!revokeOpen && !discardOpen}
        footer={null}
        onClose={requestClose}
      >
      {loading && !modelView && !status ? <Skeleton height={360} /> : (
      <Tabs.Root value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-col">
        <Tabs.List aria-label={t("atlas.settings.title")}
          className="flex shrink-0 gap-5 overflow-x-auto border-b border-border sm:gap-7">
          {(["model", "index", "retrieval", "mcp", "storage"] as const).map(tab => (
            <Tabs.Trigger key={tab} value={tab}
              className="shrink-0 whitespace-nowrap border-b-2 border-transparent py-3 text-sm font-medium text-text-secondary hover:text-text-primary focus-visible:outline-offset-[-3px] data-[state=active]:border-primary data-[state=active]:text-primary">
              {t(`atlas.settings.${tab}.section`)}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="shrink-0 space-y-2 empty:hidden [&:not(:empty)]:mt-3">
        {loadError ? (
          <Alert
            variant="danger"
            title={t("atlas.settings.loadFailed")}
            action={
              <Button size="xs" variant="outline" onClick={() => void loadAll(true)}>
                {t("atlas.common.retry")}
              </Button>
            }
          >
            {loadError}
          </Alert>
        ) : null}
        {indexError && (
          <Alert variant="danger" title={t("atlas.settings.loadFailed")}
            action={<Button size="xs" variant="outline" onClick={() => void onRefreshOverview()}>{t("atlas.common.retry")}</Button>}>
            {indexError}
          </Alert>
        )}
        {actionError ? (
          <Alert variant="danger" title={t("atlas.settings.index.actionFailed")} onClose={() => setActionError("")}>
            {actionError}
          </Alert>
        ) : null}
        {actionNotice ? (
          <Alert variant="info" title={t("atlas.settings.actionAcknowledged")} onClose={() => setActionNotice("")}>
            {actionNotice}
          </Alert>
        ) : null}

        </div>
        <Tabs.Content value="model" forceMount className="stable-scrollbar min-h-0 flex-1 overflow-y-auto py-4 pr-1 data-[state=inactive]:hidden">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-sm leading-6 text-text-secondary">
                {t("atlas.settings.model.description")}
              </p>
            </div>
            {modelView ? (
              <AtlasPill tone={statusTone(modelView.status)}>
                {t(`atlas.settings.model.status.${modelView.status}`)}
              </AtlasPill>
            ) : null}
          </div>

          {modelView ? (
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-tertiary">
              <span>
                {t("atlas.settings.model.storage")}:{" "}
                {modelView.storageAvailable ? t("atlas.settings.model.storageAvailable") : t("atlas.settings.model.storageUnavailable")}
              </span>
              <span>
                {t("atlas.settings.model.storedCredential")}:{" "}
                {config?.hasCredential ? t("atlas.settings.model.credentialPresent") : t("atlas.settings.model.credentialAbsent")}
              </span>
            </div>
          ) : null}
          {modelView?.status === "unavailable" ? (
            <Alert variant="danger" className="mt-3" title={t("atlas.settings.model.unavailableTitle")}>
              {t("atlas.settings.model.unavailableDescription")}
            </Alert>
          ) : null}

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label={t("atlas.settings.model.provider")}
              value={form.provider}
              onChange={(value) => {
                if (value === "builtin") {
                  updateForm({ ...emptyForm, provider: "builtin", model: "bge-small-zh-v1.5", dimensions: 512 });
                } else {
                  updateForm({ ...emptyForm, provider: value as AtlasModelProvider });
                }
                setCredential("");
              }}
              options={[
                { value: "builtin", label: t("atlas.settings.model.providerBuiltin") },
                { value: "cloudflare", label: t("atlas.settings.model.providerCloudflare") },
                { value: "openai-compatible", label: t("atlas.settings.model.providerOpenAi") },
              ]}
            />
            {!local && (
              <>
                <TextInput
                  label={t("atlas.settings.model.model")}
                  value={form.model}
                  onChange={(value) => updateForm({ model: value })}
                  placeholder={form.provider === "cloudflare" ? "@cf/baai/bge-m3" : "embedding-model"}
                />
                <TextInput
                  label={
                    form.provider === "cloudflare"
                      ? t("atlas.settings.model.accountId")
                      : t("atlas.settings.model.endpoint")
                  }
                  value={form.endpoint}
                  onChange={(value) => updateForm({ endpoint: value })}
                  placeholder={
                    form.provider === "cloudflare"
                      ? t("atlas.settings.model.accountPlaceholder")
                      : "https://example.com/v1"
                  }
                />
                <TextInput
                  label={t("atlas.settings.model.credential")}
                  value={credential}
                  onChange={(value) => {
                    formTouched.current = true;
                    setCredential(value);
                  }}
                  type="password"
                  autoComplete="new-password"
                  placeholder={t("atlas.settings.model.credentialPlaceholder")}
                />
              </>
            )}
          </div>
          {local ? (
            <p className="mt-2 text-xs leading-5 text-text-secondary">{t("atlas.settings.model.localHint")}</p>
          ) : (
            <>
              <p className="mt-2 text-xs leading-5 text-text-tertiary">
                {t("atlas.settings.model.credentialHint")}
              </p>
              <ExpandableSection
                className="mt-2"
                collapsedLabel={t("atlas.settings.model.advanced")}
                expandedLabel={t("atlas.common.collapse")}
                contentClassName="pt-2"
              >
                <NumberInput
                  label={t("atlas.settings.model.dimensions")}
                  value={form.dimensions}
                  onChange={(value) => updateForm({ dimensions: value })}
                />
                <p className="mt-2 text-xs leading-5 text-text-tertiary">
                  {t("atlas.settings.model.dimensionsHint", {
                    provider:
                      form.provider === "cloudflare"
                        ? "Cloudflare Workers AI"
                        : "OpenAI-compatible",
                  })}
                </p>
                {modelView?.providerFingerprint && (
                  <p className="mt-2 break-all font-mono text-xs text-text-tertiary">
                    {t("atlas.settings.model.providerFingerprint")}: {modelView.providerFingerprint}
                  </p>
                )}
              </ExpandableSection>

              <label htmlFor={egressId} className="mt-4 flex items-start gap-2 border-t border-border pt-4 text-sm text-text-secondary">
                <input
                  type="checkbox"
                  className="mt-1"
                  id={egressId}
                  checked={form.allowCloudTextEgress}
                  onChange={(event) => updateForm({ allowCloudTextEgress: event.target.checked })}
                />
                <span className="min-w-0">
                  <span className="font-medium text-text-primary">
                    {t("atlas.settings.model.egress")}
                  </span>
                  <span className="mt-0.5 block break-words text-xs leading-5 text-text-tertiary">
                    {t("atlas.settings.model.egressDescription", {
                      endpoint: form.endpoint.trim() || t("atlas.settings.model.endpointUnset"),
                      model: form.model.trim() || t("atlas.settings.model.modelUnset"),
                    })}
                  </span>
                </span>
              </label>
            </>
          )}

          {formError ? (
            <p className="mt-2 text-sm text-danger-text" role="alert">
              {formError}
            </p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => void saveModel()} disabled={saving || modelView?.changing}>
              {saving ? t("atlas.common.saving") : t("atlas.settings.model.save")}
            </Button>
            <Button
              variant="outline"
              onClick={() => void runConnectionTest()}
              disabled={testing || saving || formTouched.current || modelView?.changing || modelView?.status !== "configured"}
            >
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
              {testing ? t("atlas.settings.model.testing") : t("atlas.settings.model.test")}
            </Button>
            {config?.allowCloudTextEgress ? (
              <Button variant="danger-ghost" onClick={() => setRevokeOpen(true)} disabled={saving}>
                <ShieldOff className="h-4 w-4" aria-hidden="true" />
                {t("atlas.settings.model.revoke")}
              </Button>
            ) : null}
            <span className="text-xs text-text-tertiary">
              {modelView?.status === "configured"
                ? t("atlas.settings.model.testHint")
                : t("atlas.settings.model.testRequiresAuthorization")}
            </span>
          </div>
          <p className="mt-1 text-xs leading-5 text-text-tertiary">
            {t("atlas.settings.model.testNotIndex")}
          </p>
          <p className="mt-1 text-xs leading-5 text-text-tertiary">
            {t("atlas.settings.model.saveImpact")}
          </p>
          {testResult ? (
            <Alert variant="success" className="mt-3" title={t("atlas.settings.model.testSuccessTitle")}>
              {testResult}
            </Alert>
          ) : null}
          {testError ? (
            <Alert variant="danger" className="mt-3" title={t("atlas.settings.model.testFailedTitle")}>
              {testError}
            </Alert>
          ) : null}
        </Tabs.Content>
        <Tabs.Content value="index" className="stable-scrollbar min-h-0 flex-1 overflow-y-auto py-4 pr-1 data-[state=inactive]:hidden">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-sm leading-6 text-text-secondary">
                {t("atlas.settings.index.description")}
              </p>
            </div>
            <AtlasPill tone={overview.indexReady ? "success" : "warning"}>
              {overview.indexReady
                ? t("atlas.settings.index.retrievable")
                : t("atlas.settings.index.notRetrievable")}
            </AtlasPill>
          </div>

          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm text-text-secondary">
            <span>
              {t("atlas.settings.index.indexedDocuments")}:{" "}
              <span className="tabular-nums text-text-primary">{status?.documents.indexed ?? "—"}</span>
            </span>
            <span>
              {t("atlas.settings.index.pendingDocuments")}:{" "}
              <span className="tabular-nums text-text-primary">{status?.documents.pending ?? "—"}</span>
            </span>
            <span>
              {t("atlas.settings.index.pendingJobs")}:{" "}
              <span className="tabular-nums text-text-primary">{activeJobs}</span>
            </span>
            <span>
              {t("atlas.settings.index.targetModel")}:{" "}
              <span className="break-all text-text-primary">
                {target?.descriptor.model ?? t("atlas.settings.index.notAvailable")}
              </span>
            </span>
            <span>
              {t("atlas.settings.index.activeModel")}:{" "}
              <span className="break-all text-text-primary">
                {generation?.model ?? t("atlas.settings.index.notAvailable")}
              </span>
            </span>
          </div>

          {jobsError && (
            <Alert variant="danger" className="mt-3" title={t("atlas.settings.loadFailed")}>
              {jobsError}
            </Alert>
          )}
          {generation?.stale ? (
            <Alert variant="warning" className="mt-3" title={t("atlas.settings.index.staleTitle")}>
              {t("atlas.settings.index.staleDescription")}
            </Alert>
          ) : null}
          {status?.driverFailure ? (
            <Alert variant="danger" className="mt-3" title={t("atlas.settings.index.driverFailureTitle")}>
              {status.driverFailure}
            </Alert>
          ) : null}
          {failedJobs.length > 0 ? (
            <Alert variant="danger" className="mt-3" title={t("atlas.settings.index.failedJobsTitle")}>
              {t("atlas.settings.index.failedJobsDescription", { count: failedJobs.length })}
            </Alert>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void rebuild()}
              disabled={!modelIsActive(modelView) || actionLoading !== null}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {t("atlas.settings.index.rebuild")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void resume()}
              disabled={!modelIsActive(modelView) || actionLoading !== null}
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              {t("atlas.settings.index.resume")}
            </Button>
            <Button
              size="sm"
              variant="danger-ghost"
              onClick={() => void cancel()}
              disabled={actionLoading !== null}
            >
              <Ban className="h-3.5 w-3.5" aria-hidden="true" />
              {t("atlas.settings.index.cancel")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void refreshIndex()}
              disabled={loading}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              {t("atlas.common.refresh")}
            </Button>
          </div>
          <p className="mt-1 text-xs leading-5 text-text-tertiary">
            {t("atlas.settings.index.actionsHint")}
          </p>

          <ExpandableSection
            key={hasFailure ? "atlas-index-failure" : "atlas-index-normal"}
            className="mt-3"
            collapsedLabel={t("atlas.settings.index.diagnostics")}
            expandedLabel={t("atlas.common.collapse")}
            defaultExpanded={hasFailure}
            contentClassName="pt-3"
          >
            <div className="space-y-3">
              <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs text-text-secondary sm:grid-cols-2">
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.settings.index.targetFingerprint")}</dt>
                  <dd className="break-all text-right font-mono">
                    {target?.descriptor.fingerprint ?? t("atlas.settings.index.notAvailable")}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.settings.index.activeFingerprint")}</dt>
                  <dd className="break-all text-right font-mono">
                    {generation?.fingerprint ?? t("atlas.settings.index.notAvailable")}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.settings.index.generation")}</dt>
                  <dd className="break-all text-right">
                    {generation
                      ? `${generation.id} · ${new Intl.NumberFormat().format(generation.chunks)} ${t("atlas.settings.index.chunks")}`
                      : t("atlas.settings.index.notAvailable")}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.settings.index.corpusVersion")}</dt>
                  <dd className="tabular-nums text-right">{status?.corpusVersion ?? "—"}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.settings.index.jobCounts")}</dt>
                  <dd className="text-right">
                    {status
                      ? `${t("atlas.settings.index.queued")} ${status.jobs.queued} · ${t("atlas.settings.index.dispatched")} ${status.jobs.dispatched} · ${t("atlas.settings.index.succeeded")} ${status.jobs.succeeded} · ${t("atlas.settings.index.failed")} ${status.jobs.failed}`
                      : "—"}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.settings.index.chunkStrategy")}</dt>
                  <dd className="break-all text-right">
                    {generation?.chunkStrategy ?? target?.chunkStrategy ?? t("atlas.settings.index.notAvailable")}
                  </dd>
                </div>
              </dl>

              <div>
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-text-secondary">
                  <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("atlas.settings.index.jobsTitle")}
                </div>
                {jobs === null ? (jobsError ? null : <Skeleton height={32} />) : jobs.length === 0 ? (
                  <p className="text-xs text-text-tertiary">{t("atlas.settings.index.noJobs")}</p>
                ) : (
                  <ul className="divide-y divide-border rounded-ui-panel border border-border">
                    {jobs.map((job) => (
                      <li key={job.id} className="space-y-1 px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <AtlasPill tone={jobTone(job)}>{jobStatusLabel(job)}</AtlasPill>
                            <span className="break-all text-xs text-text-tertiary">{job.id}</span>
                          </div>
                          {job.status === "failed" ? (
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => void retryJob(job)}
                              disabled={actionLoading !== null}
                            >
                              {t("atlas.settings.index.retry")}
                            </Button>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-text-secondary">
                          <span>
                            {t("atlas.settings.index.attempt")}: {job.attempt}
                          </span>
                          <span className="break-all">{job.model}</span>
                          <span>
                            {t("atlas.settings.index.businessStatus")}: {job.status}
                          </span>
                          <span>
                            {t("atlas.settings.index.nativeTask")}:{" "}
                            {job.nativeTask
                              ? `${job.nativeTask.status}${job.nativeTask.outcome ? ` / ${job.nativeTask.outcome}` : ""} (abortRequested=${String(job.nativeTask.abortRequested)}, restarts=${job.nativeTask.restarts})`
                              : t("atlas.settings.index.nativeTaskAbsent")}
                          </span>
                          {job.embeddingReceipt ? (
                            <span>
                              {t("atlas.settings.index.embeddingReceipt", {
                                requests: job.embeddingReceipt.providerRequests,
                                texts: job.embeddingReceipt.textsSent,
                                cache: job.embeddingReceipt.cacheHits,
                              })}
                            </span>
                          ) : null}
                          {job.failureReason ? (
                            <span className="text-danger-text">{job.failureReason}</span>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </ExpandableSection>
          <div className="mt-5 flex items-center gap-3 border-t border-border pt-4 text-sm text-text-secondary">
            {t("atlas.settings.rerank.section")}
            <AtlasPill tone="neutral">{t("atlas.settings.rerank.notConfigured")}</AtlasPill>
          </div>
        </Tabs.Content>
        <Tabs.Content value="retrieval" className="stable-scrollbar min-h-0 flex-1 overflow-y-auto py-4 pr-1 data-[state=inactive]:hidden">
          <p className="mt-1 text-sm leading-6 text-text-secondary">
            {t("atlas.settings.retrieval.description")}
          </p>
          {retrievalView && retrievalForm ? (
            <div className="mt-3 space-y-3">
              <fieldset>
                <legend className="text-xs font-medium text-text-secondary">
                  {t("atlas.settings.retrieval.modeLabel")}
                </legend>
                <div className="mt-1.5 flex flex-wrap items-center gap-4">
                  {(["hybrid", "lexical", "vector"] as AtlasRetrievalMode[]).map((mode) => (
                    <label
                      key={mode}
                      className="inline-flex items-center gap-1.5 text-sm text-text-secondary"
                    >
                      <input
                        type="radio"
                        name="atlas-retrieval-mode"
                        checked={retrievalForm.mode === mode}
                        onChange={() => updateRetrievalForm({ mode })}
                      />
                      {t(`atlas.settings.retrieval.modes.${mode}`)}
                    </label>
                  ))}
                </div>
                <p className="mt-1 text-xs leading-5 text-text-tertiary">
                  {t("atlas.settings.retrieval.modesHint")}
                </p>
              </fieldset>

              <div className="max-w-md space-y-1.5">
                <Slider
                  label={t("atlas.settings.retrieval.lexicalWeight")}
                  value={effectiveLexicalWeight}
                  min={retrievalForm.mode === "hybrid" ? retrievalView.limits.minWeight : 0}
                  max={retrievalForm.mode === "hybrid" ? retrievalView.limits.maxWeight : 100}
                  step={1}
                  disabled={retrievalForm.mode !== "hybrid" || retrievalSaving}
                  valueFormatter={(value) => `${value}%`}
                  onChange={(lexicalWeight) =>
                    updateRetrievalForm({
                      lexicalWeight,
                      vectorWeight: 100 - lexicalWeight,
                    })
                  }
                />
                <p className="text-xs leading-5 text-text-secondary">
                  {t("atlas.settings.retrieval.weightSummary", {
                    lexical: effectiveLexicalWeight,
                    vector: effectiveVectorWeight,
                  })}
                </p>
                {retrievalForm.mode !== "hybrid" ? (
                  <p className="text-xs leading-5 text-text-tertiary">
                    {t(
                      retrievalForm.mode === "lexical"
                        ? "atlas.settings.retrieval.pureLexicalWeights"
                        : "atlas.settings.retrieval.pureVectorWeights",
                    )}
                  </p>
                ) : null}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <NumberInput
                  label={t("atlas.settings.retrieval.rrfK")}
                  value={retrievalForm.rrfK}
                  step={1}
                  disabled={retrievalSaving}
                  onChange={(value) =>
                    updateRetrievalForm({ rrfK: Number.isFinite(value) ? value : 0 })
                  }
                />
                <NumberInput
                  label={t("atlas.settings.retrieval.candidateLimit")}
                  value={retrievalForm.candidateLimit}
                  step={1}
                  disabled={retrievalSaving}
                  onChange={(value) =>
                    updateRetrievalForm({ candidateLimit: Number.isFinite(value) ? value : 0 })
                  }
                />
                <NumberInput
                  label={t("atlas.settings.retrieval.defaultLimit")}
                  value={retrievalForm.defaultLimit}
                  step={1}
                  disabled={retrievalSaving}
                  onChange={(value) =>
                    updateRetrievalForm({ defaultLimit: Number.isFinite(value) ? value : 0 })
                  }
                />
              </div>
              <p className="text-xs leading-5 text-text-tertiary">
                {t("atlas.settings.retrieval.limitsHint", {
                  maxRrfK: retrievalView.limits.maxRrfK,
                  maxCandidateLimit: retrievalView.limits.maxCandidateLimit,
                  maxDefaultLimit: retrievalView.limits.maxDefaultLimit,
                })}
              </p>
              {retrievalError ? (
                <p className="text-sm text-danger-text" role="alert">
                  {retrievalError}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  onClick={() => void saveRetrieval()}
                  disabled={retrievalSaving}
                >
                  {retrievalSaving
                    ? t("atlas.common.saving")
                    : t("atlas.settings.retrieval.save")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void restoreRetrieval()}
                  disabled={retrievalSaving}
                >
                  {t("atlas.settings.retrieval.restore")}
                </Button>
                <span className="text-xs text-text-tertiary">
                  {t("atlas.settings.retrieval.defaultsHint", {
                    rrfK: retrievalView.defaults.rrfK,
                    candidateLimit: retrievalView.defaults.candidateLimit,
                    defaultLimit: retrievalView.defaults.defaultLimit,
                  })}
                </span>
              </div>
              <p className="text-xs leading-5 text-text-tertiary">
                {t("atlas.settings.retrieval.noRebuild")}
              </p>
            </div>
          ) : null}
        </Tabs.Content>
        <Tabs.Content value="mcp" className="stable-scrollbar min-h-0 flex-1 overflow-y-auto py-4 pr-1 data-[state=inactive]:hidden">
          <div className="flex items-start gap-2">
            <Terminal className="mt-0.5 h-4 w-4 shrink-0 text-icon-secondary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm leading-6 text-text-secondary">
                {t("atlas.settings.mcp.description")}
              </p>
            </div>
          </div>
          <div className="mt-3 space-y-2 text-sm">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={agent?.agentEnabled ?? false}
                disabled={!agent || checking} onChange={event => {
                  const enabled = event.currentTarget.checked;
                  void updateAgent(() => setAtlasAgent(enabled));
                }} />
              {t("atlas.settings.agent.grant")}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <span role="status">{t("atlas.settings.agent." + (checking ? "checking" : agent?.state ?? "host"))}</span>
              <Button size="sm" variant="outline" disabled={checking} onClick={() => void updateAgent(checkAtlasAgent)}>
                {t("atlas.settings.agent.check")}
              </Button>
            </div>
          </div>
          <ul className="mt-3 space-y-1 text-sm text-text-secondary">
            {mcpTools.map((tool) => (
              <li key={tool.name} className="flex flex-wrap gap-x-2">
                <code className="rounded-ui-control bg-surface-secondary px-1.5 py-0.5 font-mono text-xs text-text-primary">
                  {tool.name}
                </code>
                <span className="text-xs leading-5">{tool.description}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 space-y-1.5 text-xs leading-5 text-text-tertiary">
            <p>{t("atlas.settings.mcp.commandVerified")}</p>
            {mcpConfig ? (
              <div className="space-y-2">
                <pre className="overflow-x-auto rounded-ui-control bg-surface-secondary p-2 font-mono text-text-secondary">{mcpConfig}</pre>
                <Button size="sm" variant="outline" onClick={() => void copyMcpConfig()}>{t("atlas.settings.mcp.copy")}</Button>
                {copyNotice && <span role="status" className="ml-2">{copyNotice}</span>}
              </div>
            ) : <p>{t("atlas.settings.mcp.pathUnavailable")}</p>}
            <p>{t("atlas.settings.mcp.notTested")}</p>
          </div>
        </Tabs.Content>
        <Tabs.Content value="storage" className="stable-scrollbar min-h-0 flex-1 overflow-y-auto py-4 pr-1 data-[state=inactive]:hidden">
          <div className="flex items-start gap-2">
            <Database className="mt-0.5 h-4 w-4 shrink-0 text-icon-secondary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm leading-6 text-text-secondary">
                {t("atlas.settings.storage.description")}
              </p>
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs text-text-secondary sm:grid-cols-2">
            <div className="flex justify-between gap-3">
              <dt>{t("atlas.settings.storage.databaseId")}</dt>
              <dd className="break-all text-right font-mono">
                {status?.database.databaseId ?? t("atlas.settings.index.notAvailable")}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>{t("atlas.settings.storage.schemaVersion")}</dt>
              <dd className="tabular-nums text-right">
                {status?.database.schemaVersion ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>{t("atlas.settings.storage.sqliteVersion")}</dt>
              <dd className="text-right">{status?.database.sqliteVersion ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>{t("atlas.settings.storage.size")}</dt>
              <dd className="tabular-nums text-right">
                {status ? formatBytes(status.database.sizeBytes) : "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>{t("atlas.settings.storage.egress")}</dt>
              <dd className="text-right">
                {config?.provider === "builtin" ? t("atlas.settings.model.providerBuiltin") : config?.allowCloudTextEgress
                  ? t("atlas.settings.storage.egressGranted")
                  : t("atlas.settings.storage.egressNotGranted")}
              </dd>
            </div>
          </dl>
          <p className="mt-2 text-xs leading-5 text-text-tertiary">
            {status?.database.dbPath ? <span className="break-all font-mono">{status.database.dbPath}</span> : t("atlas.settings.storage.pathUnavailable")}
          </p>
        </Tabs.Content>
      </Tabs.Root>
      )}
      </ModalShell>

      <AtlasConfirmDialog
        open={discardOpen}
        title={t("atlas.settings.unsavedTitle")}
        description={t("atlas.settings.unsavedDescription")}
        tone="warning"
        onCancel={() => setDiscardOpen(false)}
        onConfirm={onClose}
      />
      <AtlasConfirmDialog
        open={revokeOpen}
        title={t("atlas.settings.model.revokeTitle")}
        description={t("atlas.settings.model.revokeDescription")}
        tone="danger"
        loading={saving}
        onCancel={() => setRevokeOpen(false)}
        onConfirm={revokeEgress}
      />
    </>
  );
}
