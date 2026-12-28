import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Brain } from "lucide-react";
import MemoryEmbeddingSettings from "./MemoryEmbeddingSettings";
import { Switch } from "@/shared/ui";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import {
  getMemoryOverview,
  setAutoRemember,
  updateMemorySettings,
  type MemoryOverview,
} from "@/shared/api/memory";

export default function MemorySettingsSection() {
  const { t } = useTranslation();
  const [memory, setMemory] = useState<MemoryOverview>();
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryError, setMemoryError] = useState("");

  useEffect(() => {
    let active = true;
    getMemoryOverview().then(
      (value) => {
        if (active) setMemory(value);
      },
      (error) => {
        if (active) setMemoryError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const toggle = async (automatic: boolean) => {
    if (!memory || memorySaving) return;
    setMemorySaving(true);
    setMemoryError("");
    try {
      setMemory(
        automatic
          ? await setAutoRemember(!memory.autoRemember)
          : await updateMemorySettings(!memory.enabled),
      );
    } catch (error) {
      setMemoryError(String(error));
    } finally {
      setMemorySaving(false);
    }
  };

  return (
    <SectionCard
      title={t("settings.personalization.memory.title")}
      icon={<Brain className="h-4 w-4" />}
      divided
    >
      <SectionCardRow>
        <div className="min-w-0">
          <div className="text-sm font-medium text-text-primary">
            {t("settings.personalization.memory.enable")}
          </div>
          <div className="mt-0.5 max-w-2xl text-xs leading-5 text-text-secondary">
            {t("settings.personalization.memory.enableDescription")}
          </div>
        </div>
        <Switch
          checked={memory?.enabled ?? false}
          onChange={() => void toggle(false)}
          disabled={!memory || memorySaving}
          ariaLabel={t("settings.personalization.memory.enable")}
        />
      </SectionCardRow>

      <SectionCardRow>
        <div className="min-w-0">
          <div className="text-sm font-medium text-text-primary">
            {t("settings.personalization.memory.auto")}
          </div>
          <div className="mt-0.5 max-w-2xl text-xs leading-5 text-text-secondary">
            {t(
              memory && memory.autoRemember === undefined
                ? "settings.personalization.memory.upgrade"
                : "settings.personalization.memory.autoHint",
            )}
          </div>
        </div>
        <Switch
          checked={memory?.autoRemember ?? false}
          onChange={() => void toggle(true)}
          disabled={!memory?.enabled || memory.autoRemember === undefined || memorySaving}
          ariaLabel={t("settings.personalization.memory.auto")}
        />
      </SectionCardRow>

      {memory && <MemoryEmbeddingSettings />}
      {memoryError ? (
        <div className="border-t border-border px-4 py-3 text-xs text-danger-text">{memoryError}</div>
      ) : null}
    </SectionCard>
  );
}
