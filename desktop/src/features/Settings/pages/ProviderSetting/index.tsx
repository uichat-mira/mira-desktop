import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AGENT_EFFORT_LEVELS } from "@ui-chat-mira/core/agent-effort";
import { ArrowUpRight, ChevronDown, ChevronRight, Plus, Server, Trash2 } from "lucide-react";
import SettingsPageLayout from "../../components/SettingsPageLayout";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import { ModelEditor, formatLimit, useCapabilities } from "./ModelEditor";
import { Select } from "@/shared/ui/Select";
import { Modal } from "@/shared/ui/Modal";
import { message } from "@/shared/ui/Message";
import ConfirmDialog from "@/shared/ui/ConfirmDialog";
import { isOpenAiRequestUrl, isOpenAiBaseCorrection, openAiBaseUrl, workersAiAccount, workersAiEndpoint, languageModelProtocols, type LanguageModelEntry as Model, type LanguageModelProtocol, type LanguageModelProvider as Provider, type LanguageModelProviderInput as Input } from "@ui-chat-mira/core/language-models";
import { testModelVision, listLanguageModelProviders, createLanguageModelProvider, updateLanguageModelProvider, deleteLanguageModelProvider, discoverLanguageModelProviders, testLanguageModelProvider } from "@/shared/api/languageModels";

const key = "settings.providers.";
const labels: Record<LanguageModelProtocol, string> = { "openai-completions": "OpenAI (v1)", "openai-responses": "OpenAI (Responses)", "anthropic-messages": "Claude" };
const workersAi = "cloudflare-workers-ai";
const workersAiLabel = "Cloudflare Workers AI";
type Preset = LanguageModelProtocol | typeof workersAi;
const protocols = [
  ...languageModelProtocols.map(value => ({ value, label: labels[value] })),
  { value: workersAi, label: workersAiLabel },
];
const empty: Input = { name: "", endpoint: "", protocol: "openai-completions", apiKey: "", models: [] };

function sameCapabilities(a: Model["discovered"], b: Model["discovered"]) {
  return a?.input?.join() === b?.input?.join() && a?.reasoning === b?.reasoning &&
    a?.contextWindow === b?.contextWindow && a?.maxTokens === b?.maxTokens;
}

function sameModel(saved: Model | undefined, model: Model) {
  return saved === model || (!!saved && saved.name === model.name && saved.piTemplate === model.piTemplate &&
    sameCapabilities(saved, model) && sameCapabilities(saved.discovered, model.discovered) &&
    AGENT_EFFORT_LEVELS.every(level => saved.thinkingLevelMap?.[level] === model.thinkingLevelMap?.[level]));
}

function ProtocolField({ value, onChange }: { value: Preset; onChange: (value: Preset) => void }) {
  const { t } = useTranslation();
  return <Select compact label={t(key + "protocol")} value={value} onChange={value => onChange(value as Preset)} options={protocols} />;
}

function ProviderCard({ provider, onOpen }: { provider: Provider; onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" aria-haspopup="dialog" onClick={onOpen}
      className="group flex min-w-0 flex-col rounded-ui-panel border border-border bg-surface-primary p-4 text-left transition-colors hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20">
      <div className="flex w-full items-center justify-between gap-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-ui-control bg-surface-secondary text-text-secondary"><Server size={19} strokeWidth={1.6} /></span>
        <ArrowUpRight size={15} className="text-text-tertiary transition-colors group-hover:text-text-primary" />
      </div>
      <span className="mt-3 block w-full truncate text-sm font-semibold text-text-primary">{provider.name}</span>
      <span className="mt-1 block w-full truncate text-xs text-text-secondary">{workersAiAccount(provider) ? workersAiLabel : labels[provider.protocol]}</span>
      <span className="mt-1.5 block w-full truncate text-[11px] text-text-tertiary" title={provider.endpoint}>{provider.endpoint}</span>
      <span className="mt-4 flex w-full items-center justify-between gap-2 border-t border-border pt-3 text-xs text-text-tertiary">
        <span>{t(key + "modelCount", { count: provider.models.length })}</span>
        <span>{t(key + (provider.hasApiKey ? "keyConfigured" : "keyNotConfigured"))}</span>
      </span>
    </button>
  );
}

function ProviderDialog({ provider, onClose, onSaved, onDeleted }: { provider: Provider | null; onClose: () => void; onSaved: (provider: Provider) => void; onDeleted: (id: string) => void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Input>(() => provider ? { name: provider.name, endpoint: provider.endpoint, protocol: provider.protocol, models: provider.models } : empty);
  const [account, setAccount] = useState(() => workersAiAccount(draft));
  const isWorkersAi = account !== null;
  const modelsFor = (protocol: LanguageModelProtocol) => protocol === draft.protocol ? draft.models :
    draft.models.map(({piTemplate, thinkingLevelMap, discovered, ...model}) => model);
  const changePreset = (preset: Preset) => {
    if (preset === workersAi) {
      const id = workersAiAccount({ protocol: "openai-completions", endpoint: draft.endpoint });
      setAccount(id ?? "");
      setDraft({ ...draft, models: modelsFor("openai-completions"), protocol: "openai-completions", endpoint: id ? draft.endpoint : "",
        name: draft.name.trim() ? draft.name : workersAiLabel, apiKey: id ? draft.apiKey : undefined });
    } else {
      setAccount(null);
      setDraft({ ...draft, models: modelsFor(preset), protocol: preset, ...(isWorkersAi ? { endpoint: "", apiKey: undefined } : {}) });
    }
  };
  const [verified, setVerified] = useState<Model | null>(null);
  const savedModels = useMemo(() => new Map(provider?.models.map(model => [model.id, model])), [provider?.models]);
  const sourceChanged = Boolean(provider && (draft.endpoint.trim() !== provider.endpoint || draft.protocol !== provider.protocol));
  const preview = useMemo(() => sourceChanged ? draft.models.map(({discovered,...model})=>model) : draft.models,[sourceChanged,draft.models]);
  const {values: resolved,failed} = useCapabilities(draft.endpoint,draft.protocol,preview,provider ?? undefined);
  const [editing, setEditing] = useState<{ model: Model | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const address = { protocol: draft.protocol, endpoint: draft.endpoint.trim() };
  const fullOpenAiEndpoint = isOpenAiRequestUrl(address);
  const connectionChanged = fullOpenAiEndpoint || sourceChanged || Boolean(provider && draft.apiKey !== undefined);
  const credentialsNeedUpdate = sourceChanged && provider?.hasApiKey && draft.apiKey === undefined && !isOpenAiBaseCorrection(provider, address);
  const canSave = Boolean(!fullOpenAiEndpoint && draft.name.trim() && draft.endpoint.trim() && (!isWorkersAi || workersAiAccount(draft)) && !credentialsNeedUpdate && !editing && !busy);
  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      const data = {...draft, models:preview};
      const saved = provider ? await updateLanguageModelProvider(provider.id, data) : await createLanguageModelProvider(draft);
      onSaved(saved);
    } catch (err) { message.error(err instanceof Error ? err.message : t(key + "saveFailed")); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!provider || busy) return;
    setBusy(true);
    try { await deleteLanguageModelProvider(provider.id); onDeleted(provider.id); }
    catch (err) { message.error(err instanceof Error ? err.message : t(key + "saveFailed")); }
    finally { setBusy(false); }
  };
  const discover = async () => {
    if (!provider || busy || connectionChanged) return;
    setBusy(true);
    try {
      const found = await discoverLanguageModelProviders(provider.id);
      // Keep existing model names and manual entries; discovery does not silently delete them.
      setDraft(current => {
        const models = new Map(current.models.map(model => [model.id, model]));
        for (const item of found) {
          const existing = models.get(item.id);
          if (!existing) models.set(item.id, item);
          else if (item.discovered) {
            // A catalog can omit individual fields or return only model IDs.
            const discovered = { ...existing.discovered, ...item.discovered };
            if (!sameCapabilities(existing.discovered, discovered)) models.set(item.id, { ...existing, discovered });
          }
        }
        return { ...current, models: [...models.values()] };
      });
    } catch (err) { message.error(err instanceof Error ? err.message : t(key + "operationFailed")); }
    finally { setBusy(false); }
  };
  const isSaved = (model: Model) => sameModel(savedModels.get(model.id), model);
  const canTest = (model: Model) => !busy && !connectionChanged && !editing && isSaved(model);
  const test = async (model: Model, vision = false) => {
    const modelId = model.id;
    if (!provider || !canTest(model)) return;
    if (vision) setVerified(null);
    setBusy(true);
    try {
      const response = await (vision ? testModelVision : testLanguageModelProvider)(provider.id, modelId);
      if (vision) setVerified(model);
      message.success(`${modelId} · ${t(key + (vision ? "visionSucceeded" : "testSucceeded"))} · ${response.usage.totalTokens} tokens`);
    } catch (err) { message.error(`${modelId} · ${err instanceof Error ? err.message : t(key + "operationFailed")}`); }
    finally { setBusy(false); }
  };
  const editor = editing && <ModelEditor endpoint={draft.endpoint} protocol={draft.protocol} initial={preview.find(item => item.id === editing.model?.id) ?? null} models={preview}
    onClose={() => setEditing(null)} onSave={model => {
      setDraft({...draft, models: editing.model ? draft.models.map(item => item.id === editing.model?.id ? model : item) : [...draft.models,model]});
      setEditing(null);
    }} />;
  const close = () => { if (!busy) onClose(); };
  const keyPlaceholder = provider?.hasApiKey && draft.apiKey === undefined ? t(key + "retainKey") : undefined;
  return (
    <Modal open title={provider ? provider.name : t(key + "add")} width={provider ? 960 : 600} maxHeight="85vh" onClose={close} closable={!busy}
      footer={confirmDelete ? null : <div className="flex w-full items-center justify-end gap-2">
        {provider && <Button variant="danger-ghost" size="sm" className="mr-auto" disabled={busy} onClick={() => setConfirmDelete(true)}>{t(key + "deleteProvider")}</Button>}
        <Button variant="secondary" size="sm" disabled={busy} onClick={close}>{t("common.actions.cancel")}</Button>
        <Button variant="primary" size="sm" disabled={!canSave} onClick={save}>{t(key + (provider ? "save" : "add"))}</Button>
      </div>}>
      {confirmDelete ? <ConfirmDialog title={t(key + "deleteProvider")} description={t(key + "deleteConfirm")} confirmText={t(key + "deleteProvider")} cancelText={t("common.actions.cancel")} loading={busy} onCancel={() => setConfirmDelete(false)} onConfirm={remove} /> : (
        <div className="space-y-4 px-1">
          <fieldset disabled={busy || !!editing} className={provider ? "grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2" : "space-y-3"}>
            <TextInput compact={Boolean(provider)} label={t(key + "name")} value={draft.name} onChange={name => setDraft({ ...draft, name })} autoFocus={!provider} />
            <ProtocolField value={isWorkersAi ? workersAi : draft.protocol} onChange={changePreset} />
            {isWorkersAi ? (
              <TextInput compact={Boolean(provider)} label="Account ID" value={account} onChange={value => {
                const id = value.trim();
                setAccount(id);
                setDraft({ ...draft, endpoint: provider && workersAiAccount(provider) === id ? provider.endpoint : workersAiEndpoint(id) });
              }} />
            ) : (
            <div className="space-y-1">
              <TextInput compact={Boolean(provider)} label={t(key + "endpoint")} value={draft.endpoint} onChange={endpoint => setDraft({ ...draft, endpoint })} />
              {fullOpenAiEndpoint ? (
                <Button size="xs" variant="link" onClick={() => setDraft({ ...draft, endpoint: openAiBaseUrl })}>
                  {t(key + "fixOpenaiEndpoint")}
                </Button>
              ) : <p className="text-xs text-text-tertiary">{t(key + (draft.protocol === "anthropic-messages" ? "anthropicEndpointHint" : "openaiEndpointHint"))}</p>}
            </div>
            )}
            <div className="space-y-1">
              <TextInput compact={Boolean(provider)} label={isWorkersAi ? "API Token" : t(key + "apiKey")} type="password" autoComplete="off" placeholder={keyPlaceholder} value={draft.apiKey ?? ""} onChange={apiKey => setDraft({ ...draft, apiKey: apiKey || undefined })} />
              {provider?.hasApiKey && <Button size="xs" variant="link" onClick={() => setDraft({ ...draft, apiKey: draft.apiKey === "" ? undefined : "" })}>{t(key + (draft.apiKey === "" ? "retainExistingKey" : "clearKey"))}</Button>}
              {credentialsNeedUpdate && <p className="text-xs text-text-secondary">{t(key + "replaceKeyRequired")}</p>}
            </div>
          </fieldset>
          {provider && <div className="border-t border-border pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
              <h3 className="text-sm font-medium text-text-primary">{t(key + "directory")}</h3>
              <div className="flex items-center gap-1">
                <Button size="xs" variant="ghost" disabled={busy || connectionChanged || Boolean(editing)} title={connectionChanged ? t(key + "saveBeforeOperation") : undefined} onClick={discover}>{t(key + (isWorkersAi ? "importPiModels" : "discover"))}</Button>
                <Button size="xs" variant="outline" disabled={busy || Boolean(editing)} onClick={() => setEditing({ model: null })}><Plus size={14} />{t(key + "addModel")}</Button>
              </div>
            </div>
            {connectionChanged && !fullOpenAiEndpoint && <p className="pb-2 text-xs text-text-tertiary">{t(key + "saveBeforeOperation")}</p>}
            <div className="divide-y divide-border">
              {draft.models.length === 0 && <p className="py-3 text-xs text-text-tertiary">{t(key + "emptyModels")}</p>}
              {failed && <p className="text-xs text-danger">{t(key+"templateError")}</p>}
              {editing && !editing.model && editor}
              {draft.models.map(model => {
                const info = resolved?.[model.id];
                const expanded = editing?.model === model;
                const changed = !isSaved(model);
                const summary = info && [
                  t(key+(info.vision ? "withImages" : info.sources.input==="unknown" ? "unconfirmed" : "textOnly")),
                  info.reasoning && t(key+"reasoning"),
                  formatLimit(info.contextWindow),
                  model.piTemplate,
                ].filter(Boolean).join(" · ");
                return <div key={model.id}>
                <div className="flex min-w-0 items-center gap-2 py-1.5">
                <button type="button" aria-expanded={expanded} aria-label={t(key+"editModel")} disabled={busy || (!!editing && !expanded)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-ui-control text-left hover:bg-surface-secondary"
                  onClick={() => setEditing(expanded ? null : {model})}>
                {expanded ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-text-primary" title={model.name}>{model.name}</div>
                  {model.name !== model.id && <div className="truncate font-mono text-[11px] text-text-tertiary" title={model.id}>{model.id}</div>}
                  <div className="truncate text-[11px] text-text-secondary" title={summary || undefined}>
                    {info === null ? t(key+"templateError") : summary}
                    {changed && <span className="ml-2">{t(key+"draft")}</span>}
                  </div>
                </div>
                </button>
                <Button size="xs" variant="ghost" title={changed ? t(key + "saveBeforeOperation") : undefined} disabled={!canTest(model)} onClick={() => test(model)}>{t(key + "testModel")}</Button>
                <Button size="xs" variant="ghost" title={t(key + (changed ? "saveBeforeOperation" : "visionHint"))} disabled={!canTest(model)} onClick={() => test(model, true)}>{t(key + "testVision")}</Button>
                <IconButton size="xs" tone="danger" disabled={busy || Boolean(editing)} ariaLabel={t(key + "removeModel", { id: model.id })} onClick={() => setDraft({ ...draft, models: draft.models.filter(item => item.id !== model.id) })}><Trash2 size={13} /></IconButton>
                </div>
                {verified === model && !connectionChanged && !editing && <div className="flex items-center gap-3 pb-2 pl-6 text-xs text-text-secondary">
                  {t(key+"visionSucceeded")}
                  {!info?.vision && <Button size="xs" variant="outline" disabled={busy} onClick={() => {
                    setDraft({...draft,models:draft.models.map(item=>item===model ? {...item,input:["text","image"]} : item)});
                    setVerified(null);
                  }}>{t(key+"applyVision")}</Button>}
                </div>}
                {expanded && editor}
                </div>;
              })}
            </div>
          </div>}
        </div>
      )}
    </Modal>
  );
}

export default function ProviderSettings() {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [selected, setSelected] = useState<{ provider: Provider | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    listLanguageModelProviders().then(items => { if (active) setProviders(items); }).catch(err => { if (active) setError(err instanceof Error ? err.message : "Unable to load providers"); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reload]);
  return (
    <SettingsPageLayout miniTitle="Language Models" title={t(key + "title")} contentMode="flow" contentClassName="pt-5">
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2 pb-2">
          <h2 className="text-sm font-medium text-text-primary">{t(key + "providersHeading")}</h2>
          <span className="text-right text-xs text-text-tertiary">{t(key + "supportedProtocols")} · {protocols.map(protocol => protocol.label).join(" / ")}</span>
        </div>
        {loading ? <p className="text-sm text-text-secondary">{t(key + "loading")}</p> : error ? <div className="flex items-center gap-2"><p role="alert" className="text-sm text-danger-text">{error}</p><Button size="sm" variant="ghost" onClick={() => { setLoading(true); setError(""); setReload(value => value + 1); }}>{t(key + "retry")}</Button></div> : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-3">
            {providers.map(provider => <ProviderCard key={provider.id} provider={provider} onOpen={() => setSelected({ provider })} />)}
            <button type="button" aria-haspopup="dialog" onClick={() => setSelected({ provider: null })}
              className="group flex min-h-[160px] flex-col items-center justify-center gap-3 rounded-ui-panel border border-dashed border-border bg-surface-primary/40 p-4 text-text-secondary transition-colors hover:border-primary/50 hover:bg-surface-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20">
              <span className="flex h-10 w-10 items-center justify-center rounded-ui-control bg-surface-secondary text-text-tertiary transition-colors group-hover:text-primary"><Plus size={22} strokeWidth={1.5} /></span>
              <span className="text-sm font-medium">{t(key + "add")}</span>
            </button>
          </div>
        )}
      </div>
      {selected && <ProviderDialog key={selected.provider?.id ?? "new"} provider={selected.provider} onClose={() => setSelected(null)} onSaved={provider => {
        setProviders(items => items.some(item => item.id === provider.id) ? items.map(item => item.id === provider.id ? provider : item) : [...items, provider]);
        setSelected(selected.provider ? null : { provider });
      }} onDeleted={id => { setProviders(items => items.filter(item => item.id !== id)); setSelected(null); }} />}
    </SettingsPageLayout>
  );
}
