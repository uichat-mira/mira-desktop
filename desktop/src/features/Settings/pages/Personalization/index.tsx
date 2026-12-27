import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Brain, Sparkles } from "lucide-react";
import MemoryEmbeddingSettings from "./MemoryEmbeddingSettings";
import SettingsPageLayout from "../../components/SettingsPageLayout";
import { Select, Switch, TextArea, TextInput } from "@/shared/ui";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import {
  getMemoryOverview,
  setAutoRemember,
  updateMemorySettings,
  type MemoryOverview,
} from "@/shared/api/memory";

type TonePreset = "friendly" | "professional" | "concise" | "direct";

export default function PersonalizationSettings() {
  const { t } = useTranslation();
  const [tone, setTone] = useState<TonePreset>("friendly");
  const [customInstructions, setCustomInstructions] = useState("");
  const [nickname, setNickname] = useState("");
  const [occupation, setOccupation] = useState("");
  const [details, setDetails] = useState("");
  const [memory, setMemory] = useState<MemoryOverview>();
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryError, setMemoryError] = useState("");

  const toneOptions = useMemo(
    () =>
      (["friendly", "professional", "concise", "direct"] as const).map((value) => ({
        value,
        label: t(`settings.personalization.tone.options.${value}`),
      })),
    [t],
  );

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
    <>
      <SettingsPageLayout
        miniTitle={t("settings.personalization.page.miniTitle")}
        title={t("settings.personalization.page.title")}
        description={t("settings.personalization.page.description")}
        contentClassName="space-y-4 pt-6"
        contentMode="flow"
      >
        <SectionCard
          title={t("settings.personalization.communication.title")}
          icon={<Sparkles className="h-4 w-4" />}
          divided
        >
          <SectionCardRow>
            <div className="min-w-0">
              <div className="text-sm font-medium text-text-primary">
                {t("settings.personalization.tone.label")}
              </div>
              <div className="mt-0.5 max-w-2xl text-xs leading-5 text-text-secondary">
                {t("settings.personalization.tone.description")}
              </div>
            </div>
            <div className="w-full max-w-[190px] shrink-0">
              <Select
                value={tone}
                onChange={(value) => setTone(value as TonePreset)}
                options={toneOptions}
                compact
              />
            </div>
          </SectionCardRow>

          <div className="p-4">
            <TextArea
              label={t("settings.personalization.instructions.label")}
              value={customInstructions}
              onChange={setCustomInstructions}
              placeholder={t("settings.personalization.instructions.placeholder")}
              rows={4}
            />
          </div>
        </SectionCard>

        <SectionCard
          title={t("settings.personalization.aboutYou.title")}
          contentClassName="grid gap-4 p-4 md:grid-cols-2"
        >
          <TextInput
            label={t("settings.personalization.aboutYou.nickname")}
            value={nickname}
            onChange={setNickname}
            placeholder={t("settings.personalization.aboutYou.nicknamePlaceholder")}
          />
          <TextInput
            label={t("settings.personalization.aboutYou.occupation")}
            value={occupation}
            onChange={setOccupation}
            placeholder={t("settings.personalization.aboutYou.occupationPlaceholder")}
          />
          <div className="md:col-span-2">
            <TextArea
              label={t("settings.personalization.aboutYou.details")}
              value={details}
              onChange={setDetails}
              placeholder={t("settings.personalization.aboutYou.detailsPlaceholder")}
              rows={3}
            />
          </div>
        </SectionCard>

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
            <div className="border-t border-border px-4 py-3 text-xs text-danger-text">
              {memoryError}
            </div>
          ) : null}
        </SectionCard>
      </SettingsPageLayout>
    </>
  );
}
