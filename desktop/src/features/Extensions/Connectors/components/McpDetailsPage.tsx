import { ChevronDown, Loader2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import InternalConnectorWorkbenchLayout from "@/app/Layouts/InternalConnectorWorkbenchLayout";
import Alert from "@/shared/ui/Alert";
import Badge from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";

type ConnectorTool = {
  name: string;
  title?: string;
  description?: string;
  projectedCapabilityId?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
};

type Connector = {
  id: string;
  title: string;
  icon: ReactNode;
  enabled: boolean;
  status: string;
  protocolVersion?: string;
  tools: ConnectorTool[];
  toggleLabel?: string;
  toggleDisabled?: boolean;
  onToggle: () => void;
  actions: ReactNode;
  summary: ReactNode;
  connection: ReactNode;
};

type Props = {
  connector: Connector | null;
  pending: boolean;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
};

export default function McpDetailsPage({ connector, pending, loading, error, onRetry }: Props) {
  const { t } = useTranslation();
  const back = { to: "/extensions/connectors", label: t("app.connectors.detail.back") };
  const warning = (
    <Alert
      variant="warning"
      title={error ?? t("app.connectors.detail.missing")}
      action={
        <Button size="xs" onClick={onRetry}>
          {t("app.connectors.refresh")}
        </Button>
      }
    />
  );
  if (!connector) {
    return (
      <InternalConnectorWorkbenchLayout title={t("app.navigation.connectors")} back={back}>
        {loading ? <Loader2 role="status" className="animate-spin" /> : warning}
      </InternalConnectorWorkbenchLayout>
    );
  }
  const { enabled, tools, protocolVersion } = connector;
  return (
    <InternalConnectorWorkbenchLayout
      title={connector.title}
      icon={connector.icon}
      back={back}
      slot={
        <Button size="xs" variant="secondary" disabled={pending || connector.toggleDisabled} onClick={connector.onToggle}>
          {pending && <Loader2 size={14} className="animate-spin" />}
          {connector.toggleLabel ?? t(enabled ? "app.connectors.disable" : "app.connectors.enable")}
        </Button>
      }
    >
      <div className="stable-scrollbar h-full space-y-6 overflow-y-auto pb-6 [overflow-wrap:anywhere]">
        {error && warning}
        <section className="space-y-4 rounded-ui-panel bg-surface-secondary p-5">
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Badge variant={enabled ? "success" : "muted"}>
                {t(enabled ? "app.connectors.enabled" : "app.connectors.disabled")}
              </Badge>
              {enabled && <Badge variant="muted">{connector.status}</Badge>}
              {tools.length > 0 && (
                <Badge variant="success">{t("settings.mcp.installed.discovered")}: {tools.length}</Badge>
              )}
              {protocolVersion && (
                <Badge variant="muted">{t("settings.mcp.installed.protocol")}: {protocolVersion}</Badge>
              )}
            </div>
            <div className="flex max-w-full flex-wrap items-center gap-2">{connector.actions}</div>
          </div>
          {connector.summary}
        </section>
        <div className="grid gap-6 md:grid-cols-2">
          <section className="space-y-2">
            <h2 className="font-semibold">{t("app.connectors.detail.connection")}</h2>
            {connector.connection}
          </section>
          <section className="space-y-2">
            <h2 className="font-semibold">{t("app.connectors.detail.skills")}</h2>
            <p className="text-sm text-text-secondary">{t("app.connectors.detail.noSkills")}</p>
          </section>
        </div>
        <ToolList key={connector.id} tools={tools} />
      </div>
    </InternalConnectorWorkbenchLayout>
  );
}

function ToolList({ tools }: { tools: ConnectorTool[] }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = tools.filter((tool) =>
    [tool.name, tool.title, tool.description].some((value) => value?.toLowerCase().includes(needle)),
  );
  return (
    <section className="border-t border-border pt-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">
          {t("settings.mcp.installed.tools")} · {tools.length}
        </h2>
        {tools.length > 0 && (
          <input
            type="search"
            aria-label={t("app.connectors.detail.search")}
            placeholder={t("app.connectors.detail.search")}
            className="w-64 max-w-full rounded-ui-control border border-border bg-transparent px-3 py-1.5 text-sm focus-visible:outline-primary"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
      </div>
      {!matches.length && (
        <p className="text-sm text-text-secondary">
          {t(tools.length ? "app.connectors.detail.noMatch" : "app.connectors.detail.empty")}
        </p>
      )}
      <div className="divide-y divide-border">
        {matches.map((tool) => (
          <ToolRow key={tool.projectedCapabilityId ?? tool.name} tool={tool} />
        ))}
      </div>
    </section>
  );
}

function ToolRow({ tool }: { tool: ConnectorTool }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!tool.projectedCapabilityId) {
    return <p className="py-4 text-sm font-medium">{tool.name}</p>;
  }
  return (
    <details className="group" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 space-y-1">
          <span className="block text-sm font-medium">{tool.title || tool.name}</span>
          {tool.title && tool.title !== tool.name && (
            <code className="block text-xs text-text-tertiary">{tool.name}</code>
          )}
          {tool.description && (
            <span className="block whitespace-pre-line text-sm leading-6 text-text-secondary">
              {tool.description}
            </span>
          )}
        </span>
        <ChevronDown size={16} className="shrink-0 text-text-tertiary group-open:rotate-180" />
      </summary>
      {open && (
        <div className="space-y-3 pb-4 text-xs text-text-secondary">
          <p>
            {t("settings.mcp.installed.projectedId")} · <code>{tool.projectedCapabilityId}</code>
          </p>
          {(["inputSchema", "outputSchema"] as const).map(
            (key) =>
              tool[key] && (
                <div key={key}>
                  <h3 className="mb-2 font-medium">{t("app.connectors.detail." + key)}</h3>
                  <pre className="whitespace-pre-wrap break-all rounded-ui-control bg-surface-secondary p-3">
                    {JSON.stringify(tool[key], null, 2)}
                  </pre>
                </div>
              ),
          )}
        </div>
      )}
    </details>
  );
}
