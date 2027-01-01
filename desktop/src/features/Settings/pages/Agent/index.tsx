import { TOOL_APPROVAL_THRESHOLDS, isToolApprovalThreshold, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { getAgentApprovalSettings, setAgentApprovalSettings } from "@/shared/api/agentExecution";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAgentExecutionSettings, updateAgentExecutionSettings, isAgentExecutionStrength, type AgentExecutionSettings } from "@/shared/api/agentExecution";
import ContextPreferencesDialog from "@/features/context/ContextPreferencesDialog";
import Switch from "@/shared/ui/Switch";
import { TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import GroupedSearchSelect from "@/shared/ui/GroupedSearchSelect";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import { Button } from "@/shared/ui/Button";
import { message } from "@/shared/ui/Message";
import { agentLanguageModelRoles, type AgentLanguageModelBindings, type AgentLanguageModelBinding, type AgentLanguageModelRole, type LanguageModelProvider } from "@ui-chat-mira/core/language-models";
import { getAgentLanguageModelBindings, listLanguageModelProviders, setAgentLanguageModelBinding } from "@/shared/api/languageModels";
import SettingsPageLayout from "../../components/SettingsPageLayout";

const modelKey = (binding: AgentLanguageModelBinding) => JSON.stringify([binding.providerId, binding.modelId]);

function AgentModelSettings() {
  const { t } = useTranslation();
  const [providers, setProviders] = useState<LanguageModelProvider[]>([]);
  const [bindings, setBindings] = useState<AgentLanguageModelBindings | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(false);
  const saving = useRef(false);
  const load = async () => {
    setError(false);
    try {
      const [catalog, saved] = await Promise.all([listLanguageModelProviders(), getAgentLanguageModelBindings()]);
      if (alive.current) { setProviders(catalog); setBindings(saved); }
    } catch (err) {
      if (alive.current) { setError(true); message.error(err instanceof Error ? err.message : t("settings.agentModels.loadFailed")); }
    }
  };
  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, []);
  const models = providers.flatMap(provider => provider.models.map(model => ({
    binding: { providerId: provider.id, modelId: model.id },
    label: `${provider.name} · ${model.name}`,
  })));
  const groups = [
    { id: "unconfigured", options: [{ value: "", label: t("settings.agentModels.unconfigured") }] },
    ...providers.map(provider => ({
      id: provider.id, label: provider.name,
      options: provider.models.map(model => ({
        value: modelKey({ providerId: provider.id, modelId: model.id }),
        label: model.name, keywords: [model.id],
      })),
    })),
  ];
  const change = async (role: AgentLanguageModelRole, value: string) => {
    if (!bindings || saving.current) return;
    const binding = value === "" ? null : models.find(model => modelKey(model.binding) === value)?.binding;
    if (binding === undefined) return;
    saving.current = true;
    setBusy(true);
    try {
      const saved = await setAgentLanguageModelBinding(role, binding);
      if (alive.current) {
        setBindings(current => current ? { ...current, [role]: saved } : current);
        message.success(t("settings.agentModels.saved"));
      }
    } catch (err) {
      if (alive.current) message.error(err instanceof Error ? err.message : t("settings.agentModels.saveFailed"));
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return <SectionCard title={t("settings.agentModels.title")} divided>
    {!bindings ? <SectionCardRow>
      <span className="text-sm text-text-secondary">{t(error ? "settings.agentModels.loadFailed" : "common.status.loading")}</span>
      {error && <Button size="sm" variant="secondary" onClick={() => void load()}>{t("settings.agentExecution.retry")}</Button>}
    </SectionCardRow> : agentLanguageModelRoles.map(role => {
      const binding = bindings[role];
      const value = binding ? modelKey(binding) : "";
      const selectedLabel = binding ? models.find(model => modelKey(model.binding) === value)?.label ?? t("settings.agentModels.unavailable") + " · " + binding.modelId : t("settings.agentModels.unconfigured");
      return <SectionCardRow key={role}>
        <div className="min-w-0 text-sm font-medium text-text-primary">{t("settings.agentModels." + role)}</div>
        <div className="w-64 max-w-[40vw] shrink-0"><GroupedSearchSelect ariaLabel={t("settings.agentModels." + role)} value={value} selectedLabel={selectedLabel} groups={groups} searchPlaceholder={t("settings.agentModels.search")} emptyText={t("settings.agentModels.noMatches")} disabled={busy} onChange={next => void change(role, next)} /></div>
      </SectionCardRow>;
    })}
  </SectionCard>;
}

function ApprovalSettings() {
  const { t } = useTranslation();
  const [threshold, setThreshold] = useState<ToolApprovalThreshold | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const saving = useRef(false);
  const load = async () => {
    const id = ++generation.current;
    setError(false);
    try {
      const result = await getAgentApprovalSettings();
      if (!isToolApprovalThreshold(result.threshold)) throw Error("Invalid approval threshold");
      if (generation.current === id) setThreshold(result.threshold);
    } catch { if (generation.current === id) setError(true); }
  };
  useEffect(() => { void load(); return () => { generation.current++; }; }, []);
  const change = async (value: string) => {
    if (!isToolApprovalThreshold(value) || saving.current || threshold === value) return;
    const id = ++generation.current;
    saving.current = true;
    setBusy(true); setError(false);
    try {
      const result = await setAgentApprovalSettings(value);
      if (generation.current === id) setThreshold(result.threshold);
    } catch { if (generation.current === id) setError(true); }
    finally { saving.current = false; if (generation.current === id) setBusy(false); }
  };
  return <SectionCard title={t("settings.agentApproval.defaultThreshold")} divided>
    <SectionCardRow>
      <div className="min-w-0">
        <div className="text-sm font-medium text-text-primary">{t("settings.agentApproval.title")}</div>
        <div className="mt-0.5 text-xs leading-5 text-text-secondary">{t("settings.agentApproval.description")}</div>
      </div>
      {threshold === null ? <Button size="sm" variant="secondary" onClick={() => void load()} disabled={!error}>{error ? t("settings.agentExecution.retry") : t("common.status.loading")}</Button> :
        <div className="w-[168px] max-w-[40vw] shrink-0"><Select compact ariaLabel={t("settings.agentApproval.defaultThreshold")} value={threshold} options={TOOL_APPROVAL_THRESHOLDS.map(value=>({value,label:t("settings.agentApproval."+value)}))} disabled={busy} onChange={value=>void change(value)} /></div>}
    </SectionCardRow>
    {error && <p role="alert" className="px-4 pb-3 text-xs text-danger">{t("settings.agentApproval.saveFailed")}</p>}
  </SectionCard>;
}

export default function AgentSettings() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<AgentExecutionSettings | null>(null);
  const [turns, setTurns] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const levels=settings?.effort.levels??[];
  const strength=settings?.strength&&levels.includes(settings.strength)?settings.strength:"model-default";
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(false);
  const saving = useRef(false);
  const load = async () => {
    setError(false);
    try {
      const result = await getAgentExecutionSettings();
      if ((result.strength!==null&&!isAgentExecutionStrength(result.strength))||!Array.isArray(result.effort?.levels)||!result.effort.levels.every(isAgentExecutionStrength)||!isAgentExecutionStrength(result.effort.defaultLevel)||typeof result.autoCompaction!=="boolean"||!Number.isSafeInteger(result.maxTurns)||result.maxTurns<1) throw Error("Invalid Agent settings response");
      if (alive.current) {setSettings(result);setTurns(String(result.maxTurns));}
    } catch { if (alive.current) setError(true); }
  };
  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, []);
  const change = async (patch: Partial<Omit<AgentExecutionSettings,"effort">>) => {
    if (!settings || saving.current) return;
    saving.current = true;
    setBusy(true); setError(false);
    try {
      const result = await updateAgentExecutionSettings(patch);
      if (alive.current) {setSettings(result);setTurns(String(result.maxTurns));}
    } catch { if (alive.current) setError(true); }
    finally { saving.current = false; if (alive.current) setBusy(false); }
  };
  const parsedTurns=Number(turns);
  const validTurns=turns.trim()!==""&&Number.isSafeInteger(parsedTurns)&&parsedTurns>=1;
  return <SettingsPageLayout miniTitle={t("settings.navigation.agent")} title={t("settings.navigation.agent")} contentMode="flow" contentClassName="space-y-4 pt-6">
    <AgentModelSettings />
    {contextOpen && <ContextPreferencesDialog onClose={() => setContextOpen(false)} />}
    <SectionCard title={t("settings.agentExecution.runtimeTitle")} divided>
      <SectionCardRow>
        <div className="min-w-0">
          <div className="text-sm font-medium text-text-primary">{t("settings.contextAllocation.title")}</div>
          <div className="mt-0.5 text-xs leading-5 text-text-secondary">{t("settings.contextAllocation.hint")}</div>
        </div>
        <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setContextOpen(true)}>
          {t("settings.contextAllocation.open")}
        </Button>
      </SectionCardRow>
      {settings&&levels.length>1&&<SectionCardRow>
        <div className="min-w-0 text-sm font-medium text-text-primary">{t("settings.agentExecution.threadStrength")}</div>
        <div className="w-[168px] max-w-[40vw] shrink-0"><Select compact ariaLabel={t("settings.agentExecution.defaultStrength")} value={strength}
          options={[{value:"model-default",label:t("settings.agentExecution.modelDefault")+" · "+t("settings.agentExecution."+settings.effort.defaultLevel)},...levels.map(value=>({value,label:t("settings.agentExecution."+value)}))]}
          disabled={busy} onChange={value=>{if(value==="model-default")void change({strength:null});else if(isAgentExecutionStrength(value)&&levels.includes(value)&&value!==strength)void change({strength:value});}}/></div>
      </SectionCardRow>}
      <SectionCardRow>
        <div className="min-w-0"><div className="text-sm font-medium text-text-primary">{t("settings.agentExecution.autoCompaction")}</div><div className="mt-0.5 text-xs leading-5 text-text-secondary">{t("settings.agentExecution.autoCompactionDescription")}</div></div>
        {settings && <Switch checked={settings.autoCompaction} disabled={busy} ariaLabel={t("settings.agentExecution.autoCompaction")} onChange={()=>void change({autoCompaction:!settings.autoCompaction})}/>}
      </SectionCardRow>
      <SectionCardRow>
        <div className="min-w-0"><div className="text-sm font-medium text-text-primary">{t("settings.agentExecution.maxTurns")}</div><div className="mt-0.5 text-xs leading-5 text-text-secondary">{t("settings.agentExecution.maxTurnsDescription")}</div></div>
        {settings && <div className="flex shrink-0 items-center justify-end gap-2"><div className="w-24"><TextInput compact type="number" min={1} step={1} ariaLabel={t("settings.agentExecution.maxTurns")} disabled={busy} value={turns} onChange={setTurns}/></div><Button size="sm" variant="secondary" disabled={busy||!validTurns||parsedTurns===settings.maxTurns} onClick={()=>void change({maxTurns:parsedTurns})}>{t("settings.agentExecution.save")}</Button></div>}
      </SectionCardRow>
    </SectionCard>
    {error&&<p role="alert" className="px-4 text-xs text-danger">{t("settings.agentExecution.saveFailed")} {!settings&&<Button size="sm" variant="secondary" onClick={()=>void load()}>{t("settings.agentExecution.retry")}</Button>}</p>}
    <ApprovalSettings />
  </SettingsPageLayout>;
}
