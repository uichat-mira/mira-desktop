import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Pencil, Plus, Server, Trash2 } from "lucide-react";
import SettingsPageLayout from "../../components/SettingsPageLayout";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import GroupedSearchSelect from "@/shared/ui/GroupedSearchSelect";
import { Select } from "@/shared/ui/Select";
import { Modal } from "@/shared/ui/Modal";
import { message } from "@/shared/ui/Message";
import ConfirmDialog from "@/shared/ui/ConfirmDialog";
import { workersAiAccount, workersAiEndpoint, languageModelProtocols, type LanguageModelEntry as Model, type LanguageModelProtocol, type LanguageModelProvider as Provider, type LanguageModelProviderInput as Input } from "@ui-chat-mira/core/language-models";
import { listPiTemplates, testModelVision, listLanguageModelProviders, createLanguageModelProvider, updateLanguageModelProvider, deleteLanguageModelProvider, discoverLanguageModelProviders, testLanguageModelProvider } from "@/shared/api/languageModels";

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

function ProtocolField({ value, onChange }: { value: Preset; onChange: (value: Preset) => void }) {
  const { t } = useTranslation();
  return <Select compact label={t(key + "protocol")} value={value} onChange={value => onChange(value as Preset)} options={protocols} />;
}

function ModelEditor({ protocol, initial, models, onClose, onSave }: { protocol: LanguageModelProtocol; initial: Model | null; models: Model[]; onClose: () => void; onSave: (model: Model) => void }) {
  const { t } = useTranslation();
  const [model, setModel] = useState<Model>(initial ?? { id: "", name: "" });
  const [templates, setTemplates] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    listPiTemplates().then(data => { if (active) setTemplates(data[protocol]); })
      .catch(() => { if (active) message.error(t(key + "templateError")); });
    return () => { active = false; };
  }, [protocol]);
  const id = model.id.trim();
  const [windowText, setWindow] = useState(String(initial?.contextWindow ?? ""));
  const [outputText, setOutput] = useState(String(initial?.maxTokens ?? ""));
  const valid = (text: string) => !text || (/^[1-9][0-9]*$/.test(text) && Number.isSafeInteger(Number(text)));
  const validLimits = valid(windowText) && valid(outputText) &&
    (!windowText || !outputText || Number(outputText) < Number(windowText));
  const discovered = initial?.id === id ? initial.discovered : undefined;
  const canSave = Boolean(validLimits && id && !models.some(item => item.id === id && item.id !== initial?.id));
  return (
    <div className="space-y-3 rounded-ui-control border border-border bg-surface-secondary p-3">
      <div className="text-xs font-medium text-text-primary">{t(key + (initial ? "editModel" : "addModel"))}</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextInput compact label={t(key + "modelId")} value={model.id} onChange={id => setModel({ ...model, id })} autoFocus />
        <TextInput compact label={t(key + "modelName")} value={model.name} onChange={name => setModel({ ...model, name })} />
        <TextInput compact label={t(key + "contextWindow")} value={windowText} onChange={setWindow}
          placeholder={String(discovered?.contextWindow ?? t(key + "automatic"))} />
        <TextInput compact label={t(key + "maxTokens")} value={outputText} onChange={setOutput}
          placeholder={String(discovered?.maxTokens ?? t(key + "automatic"))} />
        <Select compact label={t(key + "vision")} value={model.input ? model.input.length === 2 ? "image" : "text" : ""}
          options={[{value:"", label:t(key + "automatic")}, {value:"image", label:t(key + "withImages")}, {value:"text", label:t(key + "textOnly")}]}
          onChange={value => setModel({...model, input: value === "image" ? ["text","image"] : value === "text" ? ["text"] : undefined})} />
        <Select compact label={t(key + "reasoning")} value={String(model.reasoning ?? "")}
          options={[{value:"", label:t(key + "automatic")}, {value:"true", label:t(key + "supported")}, {value:"false", label:t(key + "unsupported")}]}
          onChange={value => setModel({...model, reasoning: value ? value === "true" : undefined})} />
      </div>
      <div className="space-y-1">
        <div className="text-xs text-text-secondary">{t(key + "piTemplate")}</div>
        <GroupedSearchSelect ariaLabel={t(key + "piTemplate")} value={model.piTemplate ?? ""}
          selectedLabel={model.piTemplate || t(key + "automatic")} searchPlaceholder={t(key + "searchTemplate")} emptyText={t(key + "noTemplate")}
          groups={[{id:"auto", options:[{value:"", label:t(key + "automatic")}]},
            {id:"pi", options:templates.map(value => ({value, label:value}))}]}
          onChange={value => setModel({...model, piTemplate: value || undefined})} />
        <p className="text-xs text-text-tertiary">{t(key + "templateHint")}</p>
      </div>
      {!validLimits && <p role="alert" className="text-xs text-danger">{t(key + "invalidLimits")}</p>}
      <div className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" onClick={onClose}>{t("common.actions.cancel")}</Button>
        <Button size="xs" variant="primary" disabled={!canSave} onClick={() => onSave({ id, name: model.name.trim() || id,
          ...(model.input ? {input:model.input} : {}),
          ...(model.reasoning !== undefined ? {reasoning:model.reasoning} : {}),
          ...(model.piTemplate ? {piTemplate:model.piTemplate} : {}),
          ...(discovered ? { discovered } : {}),
          ...(windowText ? { contextWindow: Number(windowText) } : {}),
          ...(outputText ? { maxTokens: Number(outputText) } : {}),
        })}>{t(key + "confirmDraft")}</Button>
      </div>
    </div>
  );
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
    draft.models.map(({piTemplate, discovered, ...model}) => model);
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
  const [editing, setEditing] = useState<{ model: Model | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const connectionChanged = Boolean(provider && (draft.endpoint.trim() !== provider.endpoint || draft.protocol !== provider.protocol || draft.apiKey !== undefined));
  const credentialsNeedUpdate = Boolean(provider?.hasApiKey && draft.apiKey === undefined && (draft.endpoint.trim() !== provider.endpoint || draft.protocol !== provider.protocol));
  const canSave = Boolean(draft.name.trim() && draft.endpoint.trim() && (!isWorkersAi || workersAiAccount(draft)) && !credentialsNeedUpdate && !editing && !busy);
  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      const sourceChanged = provider && (draft.endpoint.trim() !== provider.endpoint || draft.protocol !== provider.protocol);
      const data = sourceChanged ? { ...draft, models: draft.models.map(({discovered, ...model}) => model) } : draft;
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
          else {
            const { discovered: previous, ...manual } = existing;
            models.set(item.id, item.discovered ? { ...manual, discovered: item.discovered } : manual);
          }
        }
        return { ...current, models: [...models.values()] };
      });
    } catch (err) { message.error(err instanceof Error ? err.message : t(key + "operationFailed")); }
    finally { setBusy(false); }
  };
  const test = async (modelId: string, vision = false) => {
    if (!provider || busy || connectionChanged || !provider.models.some(item => item.id === modelId)) return;
    setBusy(true);
    try {
      const response = await (vision ? testModelVision : testLanguageModelProvider)(provider.id, modelId);
      message.success(`${modelId} · ${t(key + (vision ? "visionSucceeded" : "testSucceeded"))} · ${response.usage.totalTokens} tokens`);
    } catch (err) { message.error(`${modelId} · ${err instanceof Error ? err.message : t(key + "operationFailed")}`); }
    finally { setBusy(false); }
  };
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
          <fieldset disabled={busy} className={provider ? "grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2" : "space-y-3"}>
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
              <p className="text-xs text-text-tertiary">{t(key + (draft.protocol === "anthropic-messages" ? "anthropicEndpointHint" : "openaiEndpointHint"))}</p>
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
            {connectionChanged && <p className="pb-2 text-xs text-text-tertiary">{t(key + "saveBeforeOperation")}</p>}
            <div className="divide-y divide-border">
              {draft.models.length === 0 && <p className="py-3 text-xs text-text-tertiary">{t(key + "emptyModels")}</p>}
              {draft.models.map(model => <div key={model.id} className="flex min-w-0 items-center gap-2 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] text-text-primary" title={model.name}>{model.name}</div>
                  {model.name !== model.id && <div className="truncate font-mono text-[11px] text-text-tertiary" title={model.id}>{model.id}</div>}
                </div>
                <Button size="xs" variant="ghost" disabled={busy || connectionChanged || Boolean(editing) || !provider.models.some(item => item.id === model.id)} onClick={() => test(model.id)}>{t(key + "testModel")}</Button>
                <Button size="xs" variant="ghost" title={t(key + "visionHint")} disabled={busy || connectionChanged || Boolean(editing) || !provider.models.some(item => item.id === model.id)} onClick={() => test(model.id, true)}>{t(key + "testVision")}</Button>
                <IconButton size="xs" disabled={busy || Boolean(editing)} ariaLabel={t(key + "editModel")} onClick={() => setEditing({ model })}><Pencil size={13} /></IconButton>
                <IconButton size="xs" tone="danger" disabled={busy || Boolean(editing)} ariaLabel={t(key + "removeModel", { id: model.id })} onClick={() => setDraft({ ...draft, models: draft.models.filter(item => item.id !== model.id) })}><Trash2 size={13} /></IconButton>
              </div>)}
            </div>
            {editing && <ModelEditor protocol={draft.protocol} key={editing.model?.id ?? "new"} initial={editing.model} models={draft.models} onClose={() => setEditing(null)} onSave={model => {
              setDraft({ ...draft, models: editing.model ? draft.models.map(item => item.id === editing.model?.id ? model : item) : [...draft.models, model] });
              setEditing(null);
            }} />}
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
