import { useEffect, useState } from "react";
import { listLanguageModelProviders } from "@/shared/api/languageModels";
import type { AgentLanguageModelBinding, LanguageModelProvider } from "@ui-chat-mira/core/language-models";
import GroupedSearchSelect from "@/shared/ui/GroupedSearchSelect";
import { Button } from "@/shared/ui/Button";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

export function usePreviewCatalog(active: boolean) {
  const [providers, setProviders] = useState<LanguageModelProvider[] | null>();
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const reload = () => refresh(n => n + 1);
    window.addEventListener("role-model-config-changed", reload);
    setProviders(undefined);
    listLanguageModelProviders(controller.signal).then(list => {
      if (!controller.signal.aborted) setProviders(list.filter(provider => provider.hasApiKey && provider.models.length));
    }).catch(() => { if (!controller.signal.aborted) setProviders(null); });
    return () => {
      controller.abort();
      window.removeEventListener("role-model-config-changed", reload);
    };
  }, [active, revision]);
  return { providers, retry: () => refresh(n => n + 1) };
}

type Catalog = ReturnType<typeof usePreviewCatalog>;

export function modelLabel(catalog: Catalog, binding?: AgentLanguageModelBinding) {
  const provider = catalog.providers?.find(item => item.id === binding?.providerId);
  if (!provider || !binding || !provider.models.some(item => item.id === binding.modelId)) return;
  return provider.name + " · " + binding.modelId;
}

export function PreviewPicker({ catalog, binding, disabled, onChange, allowMain, side = "" }: {
  catalog: Catalog;
  binding?: AgentLanguageModelBinding;
  disabled: boolean;
  allowMain?: boolean;
  side?: string;
  onChange: (binding?: AgentLanguageModelBinding) => void;
}) {
  const t = useRoleTranslation();
  const { providers } = catalog;
  if (!providers?.length) return (
    <div className="text-xs text-text-secondary">
      {t(providers === undefined ? "preview.loading" : providers === null ? "compare.unavailable" : "compare.empty")}
      {providers !== undefined && <Button size="sm" variant="ghost" onClick={catalog.retry}>{t("preview.reload")}</Button>}
      {allowMain && <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange()}>{t("compare.main")}</Button>}
    </div>
  );
  const groups = providers.map(provider => ({
    id: provider.id, label: provider.name,
    options: provider.models.map(model => ({
      value: JSON.stringify([provider.id, model.id]), label: model.id, keywords: [model.name],
    })),
  }));
  const placeholder = t(allowMain ? "compare.main" : "compare.model");
  return <GroupedSearchSelect ariaLabel={side + t("compare.model")} disabled={disabled}
    selectedLabel={binding ? modelLabel(catalog, binding) ?? t("compare.unavailable") : placeholder}
    value={binding ? JSON.stringify([binding.providerId, binding.modelId]) : "main"}
    groups={allowMain ? [{ id: "main", options: [{ value: "main", label: placeholder }] }, ...groups] : groups}
    searchPlaceholder={t("compare.search")} emptyText={t("compare.empty")}
    onChange={value => {
      if (value === "main") return onChange();
      const [providerId, modelId] = JSON.parse(value);
      onChange({ providerId, modelId });
    }} />;
}
