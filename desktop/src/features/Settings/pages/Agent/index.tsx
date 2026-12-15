import { TOOL_APPROVAL_THRESHOLDS, isToolApprovalThreshold, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { getAgentApprovalSettings, setAgentApprovalSettings } from "@/shared/api/agentExecution";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAgentExecutionSettings, updateAgentExecutionSettings, isAgentExecutionStrength, type AgentExecutionSettings } from "@/shared/api/agentExecution";
import Switch from "@/shared/ui/Switch";
import { TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import { Button } from "@/shared/ui/Button";
import SettingsPageLayout from "../../components/SettingsPageLayout";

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
  return <SectionCard title={t("settings.agentApproval.defaultThreshold")}>
    <SectionCardRow>
      <span className="text-sm font-medium">{t("settings.agentApproval.title")}</span>
      {threshold === null ? <Button size="sm" variant="secondary" onClick={() => void load()} disabled={!error}>{error ? t("settings.agentExecution.retry") : t("common.status.loading")}</Button> :
        <div className="w-36"><Select compact ariaLabel={t("settings.agentApproval.defaultThreshold")} value={threshold} options={TOOL_APPROVAL_THRESHOLDS.map(value=>({value,label:t("settings.agentApproval."+value)}))} disabled={busy} onChange={value=>void change(value)} /></div>}
    </SectionCardRow>
    <p className="px-4 pb-3 text-xs text-text-secondary">{t("settings.agentApproval.description")}</p>
    {error && <p role="alert" className="px-4 pb-3 text-xs text-danger">{t("settings.agentApproval.saveFailed")}</p>}
  </SectionCard>;
}

export default function AgentSettings() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<AgentExecutionSettings | null>(null);
  const [turns, setTurns] = useState("");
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
    {settings&&levels.length>1&&<SectionCard title={t("settings.agentExecution.defaultStrength")}>
      <SectionCardRow>
        <span className="text-sm font-medium">{t("settings.agentExecution.threadStrength")}</span>
        <div className="w-40"><Select compact ariaLabel={t("settings.agentExecution.defaultStrength")} value={strength}
          options={[{value:"model-default",label:t("settings.agentExecution.modelDefault")+" · "+t("settings.agentExecution."+settings.effort.defaultLevel)},...levels.map(value=>({value,label:t("settings.agentExecution."+value)}))]}
          disabled={busy} onChange={value=>{if(value==="model-default")void change({strength:null});else if(isAgentExecutionStrength(value)&&levels.includes(value)&&value!==strength)void change({strength:value});}}/></div>
      </SectionCardRow>
    </SectionCard>}
    <SectionCard title={t("settings.agentExecution.runtimeTitle")}>
      <SectionCardRow>
        <div className="space-y-1"><span className="text-sm font-medium">{t("settings.agentExecution.autoCompaction")}</span><p className="text-xs text-text-secondary">{t("settings.agentExecution.autoCompactionDescription")}</p></div>
        {settings && <Switch checked={settings.autoCompaction} disabled={busy} ariaLabel={t("settings.agentExecution.autoCompaction")} onChange={()=>void change({autoCompaction:!settings.autoCompaction})}/>}
      </SectionCardRow>
      <SectionCardRow>
        <div className="space-y-1"><span className="text-sm font-medium">{t("settings.agentExecution.maxTurns")}</span><p className="text-xs text-text-secondary">{t("settings.agentExecution.maxTurnsDescription")}</p></div>
        {settings && <div className="flex items-center gap-2"><div className="w-24"><TextInput compact type="number" min={1} step={1} ariaLabel={t("settings.agentExecution.maxTurns")} disabled={busy} value={turns} onChange={setTurns}/></div><Button size="sm" variant="secondary" disabled={busy||!validTurns||parsedTurns===settings.maxTurns} onClick={()=>void change({maxTurns:parsedTurns})}>{t("settings.agentExecution.save")}</Button></div>}
      </SectionCardRow>
    </SectionCard>
    {error&&<p role="alert" className="px-4 text-xs text-danger">{t("settings.agentExecution.saveFailed")} {!settings&&<Button size="sm" variant="secondary" onClick={()=>void load()}>{t("settings.agentExecution.retry")}</Button>}</p>}
    <ApprovalSettings />
  </SettingsPageLayout>;
}
