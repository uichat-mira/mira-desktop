import { BookOpenText, ExternalLink, Loader2, PlugZap, Power, Radar, Settings2, Trash2 } from "lucide-react";
import Badge from "@/shared/ui/Badge";
import { Button, IconButton } from "@/shared/ui/Button";
import CollapsiblePanel from "@/shared/ui/CollapsiblePanel";
import type { ExternalMcpServerRecord } from "@/shared/api/tools";
import { resolveGithubMirrorUrl } from "@/shared/github";

import { useTranslation } from "react-i18next";
import { ModalShell } from "@/shared/ui/Modal";
import Alert from "@/shared/ui/Alert";

type McpManagementModalProps = {
  server: ExternalMcpServerRecord | null;
  pendingServerId: string | null;
  onClose: () => void;
  error: string | null;
  onRetry: () => void;
  onToggleEnabled: (server: ExternalMcpServerRecord) => void;
  onConfigure: (server: ExternalMcpServerRecord) => void;
  onConnect: (serverId: string) => void;
  onDiscover: (serverId: string) => void;
  onDelete: (server: ExternalMcpServerRecord) => void;
  onToggleAgentAccess: (server: ExternalMcpServerRecord, enabled: boolean) => void;
};

export default function McpManagementModal({
  server, pendingServerId, onClose, error, onRetry, onToggleEnabled,
  onConfigure, onConnect, onDiscover, onDelete, onToggleAgentAccess,
}: McpManagementModalProps) {
  const { t } = useTranslation();
  if (!server) return null;
  const isPending = pendingServerId === server.id;

  return (
    <ModalShell open onClose={onClose} width={760} footer={null}
      title={
        <div className="flex items-center justify-between gap-3">
          <span className="truncate">{server.displayName}</span>
          <Button size="xs" variant="secondary" disabled={isPending} onClick={() => onToggleEnabled(server)}>
            {t(server.enabled ? "app.connectors.disable" : "app.connectors.enable")}
          </Button>
        </div>
      }>
      {error && (
        <Alert variant="warning" title={error}
          action={<Button size="xs" onClick={onRetry}>{t("app.connectors.refresh")}</Button>} />
      )}
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={server.enabled ? "success" : "muted"}>
                {server.enabled ? t("app.connectors.enabled") : t("app.connectors.disabled")}
              </Badge>
              <Badge variant="muted">{t("settings.mcp.installed." + server.status)}</Badge>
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

            <div className="mt-1 break-all text-xs text-text-tertiary">{server.id}</div>
          </div>

          <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={isPending}
              onClick={() => onConfigure(server)}
            >
              <Settings2 className="h-4 w-4" />
              {t("settings.mcp.installed.configure")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={isPending || !server.enabled}
              onClick={() => onConnect(server.id)}
            >
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />}
              {t("settings.mcp.installed.connect")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={isPending || !server.enabled}
              onClick={() => onDiscover(server.id)}
            >
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radar className="h-4 w-4" />}
              {t("settings.mcp.installed.discover")}
            </Button>
            <IconButton
              size="sm"
              styleType={server.agentEnabled ? "filled" : "outline"}
              tone={server.agentEnabled ? "primary" : "default"}
              onClick={() => onToggleAgentAccess(server, !server.agentEnabled)}
              disabled={isPending || !server.enabled}
              ariaLabel={t("app.connectors.agentAccess")}
              aria-pressed={server.agentEnabled}
              title={t("app.connectors.agentAccess")}
            >
              <Power className="h-4 w-4" />
            </IconButton>
            <Button
              variant="danger-outline"
              size="sm"
              disabled={isPending}
              onClick={() => onDelete(server)}
            >
              <Trash2 className="h-4 w-4" />
              {t("settings.mcp.installed.remove")}
            </Button>
          </div>
        </div>

        <div className="min-w-0">
          {server.description ? (
            <div className="mt-1 text-sm leading-5 text-text-secondary">
              {server.description}
            </div>
          ) : null}

          {server.remoteServerInfo || server.documentationUrl || server.repositoryUrl ? (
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
                  {server.remoteServerInfo.version ? <span>v{server.remoteServerInfo.version}</span> : null}
                </>
              ) : null}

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

          <div className="mt-2 text-xs leading-5 text-text-tertiary">
            {t("settings.mcp.installed.endpoint")}:{" "}
            {server.transport.kind === "streamable-http"
              ? server.transport.url
              : `${server.transport.command}${
                  server.transport.args?.length
                    ? ` ${server.transport.args.join(" ")}`
                    : ""
                }`}
          </div>

          {server.packageName ? (
            <div className="mt-1 text-xs text-text-tertiary">
              Package: {server.packageName}
            </div>
          ) : null}

          {server.remoteCapabilities ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-text-tertiary">
              <span>{t("settings.mcp.installed.capabilities")}:</span>
              {server.remoteCapabilities.hasTools ? <Badge variant="muted">{t("settings.mcp.installed.tools")}</Badge> : null}
              {server.remoteCapabilities.hasResources ? (
                <Badge variant="muted">{t("settings.mcp.installed.resources")}</Badge>
              ) : null}
              {server.remoteCapabilities.hasPrompts ? <Badge variant="muted">{t("settings.mcp.installed.prompts")}</Badge> : null}
            </div>
          ) : null}

          {server.lastError ? (
          <div className="mt-2 rounded-ui-control border border-danger/20 bg-danger/5 px-3 py-2 text-xs text-danger">
              {server.lastError}
            </div>
          ) : null}

          {server.discoveredTools.length > 0 ? (
            <CollapsiblePanel
              className="mt-2"
              title={`${t("app.connectors.discovered")} ${server.discoveredTools.length} ${t("settings.mcp.installed.tools")}`}
              meta={server.discoveredTools.map((tool) => tool.title).join(" / ")}
              contentClassName="border-t border-border bg-surface-primary px-3 py-2"
            >
              {server.discoveredTools.map((tool) => (
                <div
                  key={`${server.id}-${tool.projectedCapabilityId}`}
                  className="border-b border-border py-2 last:border-b-0"
                >
                  <div className="text-xs font-medium text-text-primary">
                    {tool.title}
                  </div>
                  <div className="mt-1 break-all text-xs text-text-tertiary">
                    {t("settings.mcp.installed.projectedId")}: {tool.projectedCapabilityId}
                  </div>
                </div>
              ))}
            </CollapsiblePanel>
          ) : null}
        </div>
      </div>
    </ModalShell>
  );
}
