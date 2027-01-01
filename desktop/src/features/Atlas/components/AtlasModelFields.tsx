import type { EmbeddingSettings } from "@ui-chat-mira/core";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { AtlasModelProvider } from "@/shared/api/atlas";
import ExpandableSection from "@/shared/ui/ExpandableSection";
import { NumberInput, TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { initialModelForm } from "../modelForm";

interface AtlasModelFieldsProps {
  form: EmbeddingSettings;
  credential: string;
  providerFingerprint?: string | null;
  updateForm: (patch: Partial<EmbeddingSettings>) => void;
  onCredential: (value: string) => void;
}

export function AtlasModelFields({
  form,
  credential,
  providerFingerprint,
  updateForm,
  onCredential,
}: AtlasModelFieldsProps) {
  const { t } = useTranslation();
  const egressId = useId();
  const local = form.provider === "builtin";
  return (
    <>
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Select
          label={t("atlas.settings.model.provider")}
          value={form.provider}
          onChange={(value) => {
            updateForm(initialModelForm(value as AtlasModelProvider));
            onCredential("");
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
              onChange={onCredential}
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
            {providerFingerprint && (
              <p className="mt-2 break-all font-mono text-xs text-text-tertiary">
                {t("atlas.settings.model.providerFingerprint")}: {providerFingerprint}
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
    </>
  );
}
