import { ChevronDown, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import CloudBrand from "@/features/mira-id/CloudBrand";
import { useCloudCatalog } from "@/features/mira-id/useCloudCatalog";
import { Button } from "@/shared/ui/Button";
import SectionCard from "@/shared/ui/SectionCard";

export default function AuthorizedApps() {
  const { t } = useTranslation();
  const { apps, visible, busy, loading, warning, brand, refresh } = useCloudCatalog();
  if (!visible) return null;

  return (
    <SectionCard title={t("app.connectors.cloud.apps")}
      action={<Button variant="ghost" size="xs" disabled={loading || busy} onClick={() => void refresh()}>
        <RefreshCw size={14} className={loading || busy ? "animate-spin" : ""} />
        {t("app.connectors.refresh")}
      </Button>} contentClassName="space-y-0">
      {warning && <p role="status" className="px-4 py-2 text-sm text-text-secondary">{warning}</p>}
      {!apps.length && !warning && (
        <p className="px-4 py-3 text-sm text-text-secondary">
          {t(loading ? "app.connectors.cloud.checking" : "app.connectors.cloud.empty")}
        </p>
      )}
      {apps.map(app => (
        <details key={app.appId} className="group px-4">
          <summary className="flex cursor-pointer list-none items-center gap-3 py-3">
            <CloudBrand app={app} brand={brand} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-text-primary">{app.name}</span>
              <span className="block truncate text-xs text-text-secondary">{app.origin}</span>
            </span>
            <span className="text-xs text-text-secondary">
              {app.services.filter(s => s.enabled).length} / {app.services.length} {t("app.connectors.enabled")}
            </span>
            <ChevronDown size={16} className="transition-transform group-open:rotate-180" />
          </summary>
          {app.services.map(service => (
            <div key={service.key} className="flex items-center justify-between gap-3 border-t border-border py-3 pl-11">
              <div className="min-w-0 break-words">
                <p className="text-sm text-text-primary">{service.name}</p>
                <p className="text-xs text-text-secondary">{service.scopes.join(" · ")}</p>
              </div>
              <span className="shrink-0 text-xs text-text-secondary">
                {t(service.enabled ? "app.connectors.enabled" : "app.connectors.disabled")}
              </span>
            </div>
          ))}
        </details>
      ))}
    </SectionCard>
  );
}
