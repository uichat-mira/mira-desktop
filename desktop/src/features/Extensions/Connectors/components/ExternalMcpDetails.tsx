import { BookOpenText, ExternalLink, Loader2, PlugZap, Radar, Settings2, Terminal, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ExternalMcpServerRecord } from "@/shared/api/tools";
import { resolveGithubMirrorUrl } from "@/shared/github";
import Badge from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { isConnectorEnabled } from "../externalActivation";
import McpDetailsPage from "./McpDetailsPage";

type ExternalMcpDetailsProps = {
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

export default function ExternalMcpDetails({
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
}: ExternalMcpDetailsProps) {
  const { t } = useTranslation();
  const isPending = pendingServerId === server?.id;
  const local = server?.transport.kind === "stdio";
  const enabled = !!server && isConnectorEnabled(server);
  return (
    <McpDetailsPage loading={loading} error={error} onRetry={onRetry} pending={isPending}
      connector={server && {
        id: server.id,
        title: server.displayName,
        icon: local ? <Terminal /> : <PlugZap />,
        enabled,
        status: t("settings.mcp.installed." + server.status),
        protocolVersion: server.protocolVersion,
        tools: server.discoveredTools,
        toggleLabel: server.oauth === "required" ? t("app.connectors.authorize") : undefined,
        onToggle: () => onToggleEnabled(server),
        actions: (
          <>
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
          </>
        ),
        summary: (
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
        ),
        connection: (
          <>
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
          </>
        ),
      }}
    />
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
