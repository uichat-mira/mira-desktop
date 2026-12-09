import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, TextInput } from "@/shared/ui";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import SettingsPageLayout from "../../components/SettingsPageLayout";
import SettingsNotice from "../../components/SettingsNotice";
import {
  getAgentBudgetSettings,
  updateAgentBudgetSettings,
  type AgentBudgetSnapshot,
  type AgentBudgetSettings,
} from "@/shared/api/agentBudget";

type BudgetDraft = Record<keyof AgentBudgetSettings, string>;

const BUDGET_FIELDS = [
  { key: "maxRequests", label: "settings.agent.requests", hint: "settings.agent.requestsHint" },
  { key: "maxWallSeconds", label: "settings.agent.seconds", hint: "settings.agent.timeHint" },
] as const;

function toDraft(settings: AgentBudgetSettings): BudgetDraft {
  return {
    maxRequests: String(settings.maxRequests),
    maxWallSeconds: String(settings.maxWallSeconds),
  };
}

function isValidBudgetValue(value: string, max: number) {
  const number = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(number) && number >= 1 && number <= max;
}

export default function AgentSettings() {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<AgentBudgetSnapshot>();
  const [draft, setDraft] = useState<BudgetDraft>({ maxRequests: "", maxWallSeconds: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  function apply(next: AgentBudgetSnapshot) {
    setSnapshot(next);
    setDraft(toDraft(next.settings));
  }

  useEffect(() => {
    let live = true;
    getAgentBudgetSettings()
      .then((next) => { if (live) apply(next); })
      .catch(() => { if (live) setError("settings.agent.loadFailed"); });
    return () => { live = false; };
  }, []);

  const allowed = snapshot !== undefined && BUDGET_FIELDS.every(
    ({ key }) => isValidBudgetValue(draft[key], snapshot.limits[key]),
  );
  const dirty = snapshot !== undefined && BUDGET_FIELDS.some(
    ({ key }) => Number(draft[key]) !== snapshot.settings[key],
  );

  async function save() {
    if (!allowed || !dirty || saving) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      apply(await updateAgentBudgetSettings({
        maxRequests: Number(draft.maxRequests),
        maxWallSeconds: Number(draft.maxWallSeconds),
      }));
      setSaved(true);
    } catch {
      setError("settings.agent.saveFailed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsPageLayout
      miniTitle="Agent"
      title={t("settings.navigation.agent")}
      contentClassName="space-y-4 pt-6"
      contentMode="flow"
    >
      {!snapshot && !error ? (
        <p role="status" className="text-sm text-text-secondary">{t("settings.agent.loading")}</p>
      ) : null}
      {!snapshot && error ? (
        <SettingsNotice tone="danger"><span role="alert">{t(error)}</span></SettingsNotice>
      ) : null}
      {snapshot ? (
        <SectionCard title={t("settings.agent.budget")} divided>
          {BUDGET_FIELDS.map(({ key, label, hint }) => (
            <SectionCardRow key={key} className="!grid-cols-1 sm:!grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0">
                <div className="text-sm font-medium text-text-primary">{t(label)}</div>
                <p className="mt-1 text-xs text-text-secondary">{t(hint)}</p>
              </div>
              <div className="w-full max-w-[168px]">
                <TextInput
                  ariaLabel={t(label)}
                  type="number"
                  step={1}
                  min={1}
                  max={snapshot.limits[key]}
                  value={draft[key]}
                  onChange={(value) => {
                    setDraft((previous) => ({ ...previous, [key]: value }));
                    setSaved(false);
                    setError("");
                  }}
                  disabled={saving}
                  compact
                  error={!isValidBudgetValue(draft[key], snapshot.limits[key])
                    ? t("settings.agent.range", { max: snapshot.limits[key] })
                    : undefined}
                />
                <p className="mt-1 text-xs text-text-tertiary">
                  {t("settings.agent.rangeHint", { max: snapshot.limits[key] })}
                </p>
              </div>
            </SectionCardRow>
          ))}
          <div className="space-y-3 p-4">
            <p className="text-xs text-text-secondary">{t("settings.agent.scope")}</p>
            {error ? (
              <SettingsNotice tone="danger" size="sm"><span role="alert">{t(error)}</span></SettingsNotice>
            ) : null}
            {saved ? (
              <SettingsNotice tone="success" size="sm"><span role="status">{t("settings.agent.saved")}</span></SettingsNotice>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setDraft(toDraft(snapshot.defaults));
                  setSaved(false);
                  setError("");
                }}
              >
                {t("settings.agent.reset")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!allowed || !dirty || saving}
                onClick={() => void save()}
              >
                {t(saving ? "settings.agent.saving" : "settings.agent.save")}
              </Button>
            </div>
          </div>
        </SectionCard>
      ) : null}
    </SettingsPageLayout>
  );
}
