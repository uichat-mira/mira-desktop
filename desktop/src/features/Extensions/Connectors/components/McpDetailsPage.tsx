import { BookOpenText, ExternalLink, Loader2, PlugZap, Radar, Settings2, Trash2 } from "lucide-react";
import { isConnectorEnabled } from "../externalActivation";
import Badge from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { useState } from "react";
import { ChevronDown, Terminal } from "lucide-react";
import InternalConnectorWorkbenchLayout from "@/app/Layouts/InternalConnectorWorkbenchLayout";
import type { ExternalMcpServerRecord } from "@/shared/api/tools";
import { resolveGithubMirrorUrl } from "@/shared/github";

import { useTranslation } from "react-i18next";

import Alert from "@/shared/ui/Alert";

type McpDetailsPageProps = {
  server: ExternalMcpServerRecord | null;
  pendingServerId: string | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onToggleEnabled: (server: ExternalMcpServerRecord) => void;
  onRevoke: (server: ExternalMcpServerRecord) => void;
  onCancelSignIn: (server: ExternalMcpServerRecord) => void;
  onConfigure: (server: ExternalMcpServerRecord) => void;
  onDiscover: (server: ExternalMcpServerRecord) => void;
  onDelete: (server: ExternalMcpServerRecord) => void;
};

export default function McpDetailsPage({
  server,
  pendingServerId,
  loading,
  error,
  onRetry,
  onToggleEnabled,
  onRevoke,
  onCancelSignIn,
  onConfigure,
  onDiscover,
  onDelete,
}: McpDetailsPageProps) {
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
  if (!server) {
    return (
      <InternalConnectorWorkbenchLayout title={t("app.navigation.connectors")} back={back}>
        {loading ? <Loader2 role="status" className="animate-spin" /> : warning}
      </InternalConnectorWorkbenchLayout>
    );
  }
  const enabled = isConnectorEnabled(server);
  const isPending = pendingServerId === server.id;
  const local = server.transport.kind === "stdio";
  return (
    <InternalConnectorWorkbenchLayout
      title={server.displayName}
      icon={local ? <Terminal /> : <PlugZap />}
      back={back}
      slot={
        <Button size="xs" variant="secondary" disabled={isPending} onClick={() => onToggleEnabled(server)}>
          {isPending && <Loader2 size={14} className="animate-spin" />}
          {t(server.oauth === "required" ? "app.connectors.authorize" : enabled ? "app.connectors.disable" : "app.connectors.enable")}
        </Button>
      }
    >
      <div className="stable-scrollbar h-full space-y-6 overflow-y-auto pb-6 [overflow-wrap:anywhere]">
        {error && warning}
        <section className="space-y-4 rounded-ui-panel bg-surface-secondary p-5">
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={enabled ? "success" : "muted"}>
                  {enabled ? t("app.connectors.enabled") : t("app.connectors.disabled")}
                </Badge>
                {enabled && <Badge variant="muted">{t("settings.mcp.installed." + server.status)}</Badge>}
                {server.discoveredTools.length > 0 ? (
                  <Badge variant="success">
                    {t("settings.mcp.installed.discovered")}: {server.discoveredTools.length}
                  </Badge>
                ) : null}
                {server.protocolVersion ? (
                  <Badge variant="muted">
                    {t("settings.mcp.installed.protocol")}: {server.protocolVersion}
                  </Badge>
                ) : null}
              </div>

            </div>

            <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
              {server.oauth === "authorized" && (
                <Button variant="outline" size="sm" disabled={isPending} onClick={() => onRevoke(server)}>
                  {t("app.connectors.revoke")}
                </Button>
              )}
              {server.oauth === "required" && isPending && (
                <Button variant="outline" size="sm" onClick={() => onCancelSignIn(server)}>
                  {t("app.connectors.cancelSignIn")}
                </Button>
              )}
              {!server.oauth && (
                <Button variant="outline" size="sm" disabled={isPending} onClick={() => onConfigure(server)}>
                  <Settings2 className="h-4 w-4" />
                  {t("settings.mcp.installed.configure")}
                </Button>
              )}
              {enabled && (
                <Button variant="secondary" size="sm" disabled={isPending} onClick={() => onDiscover(server)}>
                  {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radar className="h-4 w-4" />}
                  {t("settings.mcp.installed.discover")}
                </Button>
              )}
              <Button variant="danger-outline" size="sm" disabled={isPending} onClick={() => onDelete(server)}>
                <Trash2 className="h-4 w-4" />
                {t("settings.mcp.installed.remove")}
              </Button>
            </div>
          </div>

          <div className="min-w-0">
            {server.description ? (
              <div className="mt-1 text-sm leading-5 text-text-secondary">{server.description}</div>
            ) : null}

            {server.remoteServerInfo || server.version || server.documentationUrl || server.repositoryUrl ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-tertiary">
                {server.remoteServerInfo ? (
                  <>
                    <span>{t("settings.mcp.installed.remote")}:</span>
                    {server.remoteServerInfo.title || server.remoteServerInfo.name ? (
                      <span>
                        {server.remoteServerInfo.title ?? server.remoteServerInfo.name}
                        {server.remoteServerInfo.name &&
                        server.remoteServerInfo.title &&
                        server.remoteServerInfo.name !== server.remoteServerInfo.title
                          ? ` (${server.remoteServerInfo.name})`
                          : ""}
                      </span>
                    ) : null}
                  </>
                ) : null}

                {(server.remoteServerInfo?.version || server.version) && (
                  <span>v{server.remoteServerInfo?.version || server.version}</span>
                )}
                {server.documentationUrl || server.repositoryUrl ? (
                  <span className="inline-flex items-center gap-2 border-l border-border pl-2">
                    {server.documentationUrl ? (
                      <a
                        href={server.documentationUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-text-secondary underline underline-offset-4 hover:text-text-primary"
                      >
                        <BookOpenText className="h-3.5 w-3.5" />
                        Docs
                      </a>
                    ) : null}
                    {server.repositoryUrl ? (
                      <a
                        href={resolveGithubMirrorUrl(server.repositoryUrl)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-text-secondary underline underline-offset-4 hover:text-text-primary"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        GitHub
                      </a>
                    ) : null}
                  </span>
                ) : null}
              </div>
            ) : null}

            {server.remoteCapabilities ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-text-tertiary">
                <span>{t("settings.mcp.installed.capabilities")}:</span>
                {server.remoteCapabilities.hasTools ? (
                  <Badge variant="muted">{t("settings.mcp.installed.tools")}</Badge>
                ) : null}
                {server.remoteCapabilities.hasResources ? (
                  <Badge variant="muted">{t("settings.mcp.installed.resources")}</Badge>
                ) : null}
                {server.remoteCapabilities.hasPrompts ? (
                  <Badge variant="muted">{t("settings.mcp.installed.prompts")}</Badge>
                ) : null}
              </div>
            ) : null}

            {server.lastError ? (
              <div className="mt-2 rounded-ui-control border border-danger/20 bg-danger/5 px-3 py-2 text-xs text-danger">
                {server.lastError}
              </div>
            ) : null}
          </div>
        </section>
        <div className="grid gap-6 md:grid-cols-2">
          <section className="space-y-2">
            <h2 className="font-semibold">{t("app.connectors.detail.connection")}</h2>
            <p className="text-sm">
              {server.transport.kind} · {server.id}
            </p>
            {server.packageName && <p className="text-sm">{server.packageName}</p>}
            <p className="text-sm text-text-secondary">
              {server.transport.kind === "streamable-http"
                ? endpointHost(server.transport.url)
                : server.transport.command}
            </p>
            {server.lastConnectedAt && (
              <p className="text-xs text-text-secondary">
                {t("app.connectors.detail.last")} · {new Date(server.lastConnectedAt).toLocaleString()}
              </p>
            )}
            {!local && <p className="text-xs text-text-secondary">{t("app.connectors.detail.account")}</p>}
          </section>
          <section className="space-y-2">
            <h2 className="font-semibold">{t("app.connectors.detail.skills")}</h2>
            <p className="text-sm text-text-secondary">{t("app.connectors.detail.noSkills")}</p>
          </section>
        </div>
        <ToolList key={server.id} tools={server.discoveredTools} />
      </div>
    </InternalConnectorWorkbenchLayout>
  );
}

// Keep URL credentials, query parameters and stdio arguments out of the overview.
function endpointHost(value: string) {
  try {
    return new URL(value).host;
  } catch {
    return null;
  }
}

function ToolList({ tools }: { tools: ExternalMcpServerRecord["discoveredTools"] }) {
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
          <ToolRow key={tool.projectedCapabilityId} tool={tool} />
        ))}
      </div>
    </section>
  );
}

function ToolRow({ tool }: { tool: ExternalMcpServerRecord["discoveredTools"][number] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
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
