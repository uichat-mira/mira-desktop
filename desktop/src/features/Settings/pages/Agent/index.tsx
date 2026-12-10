import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAgentExecutionSettings, setAgentExecutionSettings, agentExecutionStrengths, isAgentExecutionStrength, type AgentExecutionStrength } from "@/shared/api/agentExecution";
import { Select } from "@/shared/ui/Select";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import { Button } from "@/shared/ui/Button";
import SettingsPageLayout from "../../components/SettingsPageLayout";

export default function AgentSettings() {
  const { t } = useTranslation();
  const [strength, setStrength] = useState<AgentExecutionStrength | null>(null);
  const [legacyUnmapped, setLegacyUnmapped] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(false);
  const saving = useRef(false);
  const load = async () => {
    setError(false);
    try {
      const result = await getAgentExecutionSettings();
      if (!isAgentExecutionStrength(result.strength)) throw Error("Invalid strength response");
      if (alive.current) { setStrength(result.strength); setLegacyUnmapped(result.legacyUnmapped); }
    } catch { if (alive.current) setError(true); }
  };
  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, []);
  const change = async (next: string) => {
    if (!isAgentExecutionStrength(next) || saving.current || (next === strength && !legacyUnmapped)) return;
    saving.current = true;
    setBusy(true); setError(false);
    try {
      const result = await setAgentExecutionSettings(next);
      if (alive.current) { setStrength(result.strength); setLegacyUnmapped(result.legacyUnmapped); }
    } catch { if (alive.current) setError(true); }
    finally { saving.current = false; if (alive.current) setBusy(false); }
  };
  return <SettingsPageLayout miniTitle={t("settings.navigation.agent")} title={t("settings.navigation.agent")} contentMode="flow" contentClassName="space-y-4 pt-6">
    <SectionCard title={t("settings.agentExecution.defaultStrength")}>
      <SectionCardRow>
        <span className="text-sm font-medium">{t("settings.agentExecution.threadStrength")}</span>
        {strength === null ? <Button size="sm" variant="secondary" onClick={() => void load()} disabled={!error}>{error ? t("settings.agentExecution.retry") : t("common.status.loading")}</Button> :
          <div className="w-36"><Select compact ariaLabel={t("settings.agentExecution.defaultStrength")} value={strength} options={agentExecutionStrengths.map(value => ({value,label:t("settings.agentExecution."+value)}))} disabled={busy} onChange={value => void change(value)} /></div>}
      </SectionCardRow>
      {legacyUnmapped && <SectionCardRow><span className="text-xs text-text-secondary">{t("settings.agentExecution.legacyUnmapped")}</span><Button size="sm" variant="secondary" disabled={busy || strength===null} onClick={()=>strength && void change(strength)}>{t("settings.agentExecution.confirm")}</Button></SectionCardRow>}
      {error && <p role="alert" className="px-4 pb-3 text-xs text-danger">{t("settings.agentExecution.saveFailed")}</p>}
    </SectionCard>
  </SettingsPageLayout>;
}
