import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, TextInput } from "@/shared/ui";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import SettingsPageLayout from "../../components/SettingsPageLayout";
import { getAgentBudgetSettings, updateAgentBudgetSettings, type AgentBudgetSnapshot } from "@/shared/api/agentBudget";

export default function AgentSettings() {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<AgentBudgetSnapshot>();
  const [requests, setRequests] = useState("");
  const [seconds, setSeconds] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  function apply(next: AgentBudgetSnapshot) {
    setSnapshot(next);
    setRequests(String(next.settings.maxRequests));
    setSeconds(String(next.settings.maxWallSeconds));
  }
  useEffect(() => {
    let live = true;
    getAgentBudgetSettings().then(next => { if (live) apply(next); }).catch(() => {
      if (live) setError("settings.agent.loadFailed");
    });
    return () => { live = false; };
  }, []);
  const valid = (value: string, max: number) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= max;
  const allowed = Boolean(snapshot && valid(requests, snapshot.limits.maxRequests) && valid(seconds, snapshot.limits.maxWallSeconds));
  const dirty = Boolean(snapshot && (Number(requests) !== snapshot.settings.maxRequests || Number(seconds) !== snapshot.settings.maxWallSeconds));
  async function save() {
    if (!allowed || !dirty || saving) return;
    setSaving(true); setError(""); setSaved(false);
    try { apply(await updateAgentBudgetSettings({ maxRequests: Number(requests), maxWallSeconds: Number(seconds) })); setSaved(true); }
    catch { setError("settings.agent.saveFailed"); }
    finally { setSaving(false); }
  }
  return (
    <SettingsPageLayout miniTitle="Agent" title={t("settings.navigation.agent")} contentMode="flow">
      {!snapshot && !error ? <p className="text-sm text-text-secondary">{t("settings.agent.loading")}</p> : null}
      {snapshot ? (
        <>
          <SectionCard title={t("settings.agent.budget")} divided>
            <SectionCardRow>
              <div><div className="text-sm font-medium text-text-primary">{t("settings.agent.requests")}</div><div className="mt-1 text-xs text-text-secondary">{t("settings.agent.requestsHint")}</div></div>
              <div className="w-40"><TextInput ariaLabel={t("settings.agent.requests")} type="number" step={1} value={requests} onChange={v => { setRequests(v); setSaved(false); }} disabled={saving} error={!valid(requests, snapshot.limits.maxRequests) ? t("settings.agent.range", { max: snapshot.limits.maxRequests }) : undefined} /></div>
            </SectionCardRow>
            <SectionCardRow>
              <div><div className="text-sm font-medium text-text-primary">{t("settings.agent.seconds")}</div><div className="mt-1 text-xs text-text-secondary">{t("settings.agent.timeHint")}</div></div>
              <div className="w-40"><TextInput ariaLabel={t("settings.agent.seconds")} type="number" step={1} value={seconds} onChange={v => { setSeconds(v); setSaved(false); }} disabled={saving} error={!valid(seconds, snapshot.limits.maxWallSeconds) ? t("settings.agent.range", { max: snapshot.limits.maxWallSeconds }) : undefined} /></div>
            </SectionCardRow>
          </SectionCard>
          <p className="mt-3 text-xs text-text-secondary">{t("settings.agent.scope")}</p>
          <div className="mt-4 flex items-center justify-end gap-2">
            {saved ? <span role="status" className="text-sm text-text-secondary">{t("settings.agent.saved")}</span> : null}
            <Button disabled={saving} onClick={() => { setRequests(String(snapshot.defaults.maxRequests)); setSeconds(String(snapshot.defaults.maxWallSeconds)); setSaved(false); }}>{t("settings.agent.reset")}</Button>
            <Button variant="primary" disabled={!allowed || !dirty || saving} onClick={() => void save()}>{t("settings.agent.save")}</Button>
          </div>
        </>
      ) : null}
      {error ? <p role="alert" className="mt-3 text-sm text-danger">{t(error)}</p> : null}
    </SettingsPageLayout>
  );
}
