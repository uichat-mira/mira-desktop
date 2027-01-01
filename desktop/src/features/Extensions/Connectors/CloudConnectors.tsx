import { useTranslation } from "react-i18next";
import type { CloudApplication, CloudService } from "@/shared/platform/cloudServices";
import { Button } from "@/shared/ui/Button";
import Switch from "@/shared/ui/Switch";
import CloudBrand from "@/features/mira-id/CloudBrand";
import type { CloudCatalogState } from "@/features/mira-id/useCloudCatalog";
import ExtensionCard from "../ExtensionCard";
import McpDetailsPage from "./components/McpDetailsPage";

type Entry = { app: CloudApplication; service: CloudService };

export function cloudEntries(apps: CloudApplication[], keyword = ""): Entry[] {
  return apps.flatMap(app => app.services
    .filter(service => !keyword || [app.name, app.origin, service.name, service.serviceId, "Mira ID"]
      .some(text => text.toLowerCase().includes(keyword)))
    .map(service => ({ app, service })));
}

function statusKey(service: CloudService, stale: boolean) {
  if (!service.enabled) return "app.connectors.disabled";
  if (stale) return "app.connectors.cloud.paused";
  if (service.state === "failed") return "settings.mcp.installed.failed";
  if (service.state === "ready") return "settings.mcp.installed.connected";
  return "app.connectors.cloud.discovering";
}

export function CloudConnectorCard({ entry, cloud, onOpen }: {
  entry: Entry;
  cloud: Pick<CloudCatalogState, "brand" | "stale">;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { app, service } = entry;
  return (
    <ExtensionCard
      name={service.name}
      source={t("app.connectors.cloud.source")}
      icon={<CloudBrand app={app} brand={cloud.brand} />}
      className="bg-surface-secondary"
      status={t(statusKey(service, cloud.stale))}
      statusClass={service.state === "failed" ? "text-danger-text" : "text-text-tertiary"}
      description={app.name + " · " + app.origin}
      onOpen={onOpen}
    />
  );
}

export function CloudMcpDetails({ entry, cloud }: { entry?: Entry; cloud: CloudCatalogState }) {
  const { t } = useTranslation();
  const { busy, loading, stale, warning, refresh, change } = cloud;
  if (!entry) {
    return <McpDetailsPage connector={null} loading={loading} pending={busy} error={warning} onRetry={refresh} />;
  }

  const { app, service } = entry;
  const { key, enabled, allowAgent } = service;
  const canChange = !busy && !loading && !stale;
  return (
    <McpDetailsPage loading={loading} pending={busy} error={warning} onRetry={refresh}
      connector={{
        id: key,
        title: service.name,
        icon: <CloudBrand app={app} brand={cloud.brand} className="size-5" />,
        enabled,
        status: t(statusKey(service, stale)),
        tools: stale ? [] : service.tools.map(name => ({ name })),
        toggleDisabled: !enabled && !canChange,
        onToggle: () => void change(key, enabled ? "disable" : "enable"),
        actions: enabled && !stale && (
          <>
            {service.state === "failed" && (
              <Button variant="secondary" size="sm" disabled={!canChange} onClick={() => void change(key, "retry")}>
                {t("app.connectors.cloud.retry")}
              </Button>
            )}
            <div className="flex items-center gap-2 text-sm">
              {t("app.connectors.cloud.allow")}
              <Switch size="sm" checked={allowAgent} disabled={!canChange}
                ariaLabel={t("app.connectors.cloud.allow") + " " + service.name}
                onChange={() => void change(key, allowAgent ? "deny" : "allow")} />
            </div>
          </>
        ),
        summary: (
          <div className="space-y-1">
            <p className="text-sm">{app.name}</p>
            {service.scopes.length > 0 && (
              <p className="text-xs text-text-secondary">{t("app.connectors.cloud.scopes")} · {service.scopes.join(" · ")}</p>
            )}
          </div>
        ),
        connection: (
          <>
            <p className="text-sm">{t("app.connectors.cloud.source")} · {service.serviceId}</p>
            <p className="text-sm text-text-secondary">{app.origin}</p>
          </>
        ),
      }}
    />
  );
}
