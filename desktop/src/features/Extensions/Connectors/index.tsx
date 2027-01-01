import { openExternalUrl } from "@/shared/platform/desktopRuntime";
import { catalog, catalogEntryMatchesUrl, describeEntry, type CatalogEntry } from "./catalog";
import { useCloudCatalog } from "@/features/mira-id/useCloudCatalog";
import { cloudEntries, CloudConnectorCard, CloudMcpDetails } from "./CloudConnectors";
import { useBuiltin } from "./useBuiltin";
import { getWenshuAgent } from "@/shared/api/wenshu";
import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, FileText, PlugZap, Plus, RefreshCw, Search, Terminal } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { IconButton, TextInput } from "@/shared/ui";
import ExtensionCard from "../ExtensionCard";
import { EXTENSION_CATALOG_GRID_CLASS, EXTENSION_CATALOG_SCROLL_CLASS } from "../catalogStyles";
import { getAtlasAgent } from "@/shared/api/atlas";
import { useTranslation } from "react-i18next";
import Alert from "@/shared/ui/Alert";
import { message } from "@/shared/ui/Message";
import { Modal } from "@/shared/ui/Modal";
import { Button } from "@/shared/ui/Button";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import {
  importExternalMcpServers,
  startMcpOAuth, updateMcpOAuth,
  deleteExternalMcpServer,
  discoverExternalMcpServer,
  getExternalMcpServers,
  updateExternalMcpEnabled,
  type ExternalMcpServerRecord,
} from "@/shared/api/tools";
import McpConfigModalContent from "./components/McpConfigModalContent";
import { enableConnector, isConnectorEnabled } from "./externalActivation";
import ExternalMcpDetails from "./components/ExternalMcpDetails";
import CustomMcpConfigModalContent from "./components/CustomMcpConfigModalContent";

export default function ConnectorsPage() {
  const { t, i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const selectedServerId = params.get("server");
  const selectedCloudKey = params.get("cloud");
  const cloud = useCloudCatalog();
  const [installedServers, setInstalledServers] = useState<ExternalMcpServerRecord[]>([]);
  const [isInstalledLoading, setIsInstalledLoading] = useState(false);
  const [installedError, setInstalledError] = useState<string | null>(null);
  const [hasInstalledSnapshot, setHasInstalledSnapshot] = useState(false);
  const installedRequestSerialRef = useRef(0);
  const signInScope = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    signInScope.current = controller;
    return () => controller.abort();
  }, []);
  const [pendingServerId, setPendingServerId] = useState<string | null>(null);
  const loadInstalledServers = useCallback(async () => {
    const requestId = ++installedRequestSerialRef.current;
    setIsInstalledLoading(true);
    setInstalledError(null);
    try {
      const result = await getExternalMcpServers();
      if (requestId !== installedRequestSerialRef.current) return;
      setInstalledServers(result);
      setHasInstalledSnapshot(true);
    } catch (loadError) {
      if (requestId !== installedRequestSerialRef.current) return;
      setInstalledError(
        loadError instanceof Error ? loadError.message : t("settings.mcp.messages.installedLoadFailed"),
      );
    } finally {
      if (requestId === installedRequestSerialRef.current) setIsInstalledLoading(false);
    }
  }, [t]);

  useEffect(() => { void loadInstalledServers(); }, [loadInstalledServers]);
  const selectedServer = installedServers.find((server) => server.id === selectedServerId) ?? null;
  const runServerAction = async (server: ExternalMcpServerRecord, action: "enable" | "disable" | "refresh" | "revoke") => {
    setPendingServerId(server.id);
    try {
      if (action === "revoke") {
        await updateMcpOAuth(server.id, "revoke");
      } else if (action === "disable") {
        await updateExternalMcpEnabled(server.id, false);
      } else if (action === "enable") {
        if (server.oauth === "required") {
          const signal = signInScope.current!.signal;
          const { authorizationUrl, ticket, userCode, expiresIn } = await startMcpOAuth(server.id);
          let dialog: string | undefined;
          let closed = false;
          const cancel = () => {
            if (closed) return;
            closed = true;
            void updateMcpOAuth(server.id, "cancel", ticket).catch(() => {});
          };
          if (signal.aborted) {
            cancel();
            return;
          }
          const leave = () => {
            cancel();
            if (dialog) Modal.close(dialog);
          };
          signal.addEventListener("abort", leave, { once: true });
          try {
            if (userCode) {
              dialog = Modal.show({
                title: t("app.connectors.deviceTitle", { name: server.displayName }),
                width: 420, footer: null, maskClosable: false, onClose: cancel,
                content: (
                  <div className="space-y-3 text-center">
                    <p>{t("app.connectors.devicePrompt", { host: new URL(authorizationUrl).host })}</p>
                    <code className="block select-all text-2xl tracking-widest">{userCode}</code>
                    <Button variant="ghost" onClick={() => void openExternalUrl(authorizationUrl)}>
                      {t("app.connectors.deviceReopen")}
                    </Button>
                  </div>
                ),
              });
            }
            await openExternalUrl(authorizationUrl);
            if (closed) return;
            if (userCode) await updateMcpOAuth(server.id, "finish", ticket, expiresIn);
            else await updateMcpOAuth(server.id, "finish", ticket);
            if (closed) return;
          } catch (error) {
            if (closed) return;
            cancel();
            throw error;
          } finally {
            signal.removeEventListener("abort", leave);
            closed = true;
            if (dialog && !signal.aborted) Modal.close(dialog);
          }
        }
        await enableConnector(server.id);
      } else {
        await discoverExternalMcpServer(server.id);
        message.success(t("settings.mcp.messages.discoverSucceeded"));
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("settings.mcp.messages.configSaveFailed"));
    } finally {
      await loadInstalledServers();
      setPendingServerId(null);
    }
  };

  const removeServer = (server: ExternalMcpServerRecord) => {
    Modal.confirm({
      title: t("settings.mcp.deleteDialog.title"),
      description: t("settings.mcp.deleteDialog.description", {
        name: server.displayName,
      }),
      confirmText: t("settings.mcp.deleteDialog.confirm"),
      tone: "danger",
      onConfirm: async () => {
        try {
          await deleteExternalMcpServer(server.id);
          setInstalledServers((current) => current.filter((item) => item.id !== server.id));
          setParams({}, { replace: true });
          message.success(t("settings.mcp.messages.deleteSucceeded"));
          await loadInstalledServers();
        } catch (error) {
          message.error(error instanceof Error ? error.message : t("app.connectors.deleteFailed"));
          throw error;
        }
      },
    });
  };

  const openConfig = (server: ExternalMcpServerRecord) => {
    const modalKey = Modal.show({
      title: t("settings.mcp.config.title", { name: server.displayName }),
      width: 640,
      height: 720,
      bodyClassName: "h-full",
      content: (
        <McpConfigModalContent
          serverId={server.id}
          onCancel={() => Modal.close(modalKey)}
          onSaved={() => {
            Modal.close(modalKey);
            message.success(t("settings.mcp.messages.configSaveSucceeded"));
            void loadInstalledServers();
          }}
        />
      ),
      footer: null,
    });
  };

  const {access:atlas, busy, refresh:readAtlas} = useBuiltin(getAtlasAgent);
  const ws = useBuiltin(getWenshuAgent);
  const navigate = useNavigate();
  const wsState = ws.busy ? "checking" : ws.access?.state ?? "host";
  const wsStatus = t("app.connectors.wenshuState." + wsState);

  const addServer = (entry?: CatalogEntry) => {
    const key = Modal.show({
      title: entry?.name ?? t("app.connectors.custom.title"),
      width: 680,
      maxHeight: "88vh",
      bodyClassName: "overflow-y-auto",
      footer: null,
      content: (
        <CustomMcpConfigModalContent
          entry={entry}
          onCancel={() => Modal.close(key)}
          onSubmit={async (servers, accepted) => {
            const ids = await importExternalMcpServers(servers, accepted);
            Modal.close(key);
            setPendingServerId(ids[0] ?? null);
            if (ids[0]) setParams({ server: ids[0] });
            const results = await Promise.allSettled(ids.map(async (id, index) => {
              const config = servers[index].config;
              if (!("auth" in config && config.auth === "oauth")) await enableConnector(id);
            }));
            results.forEach((result, index) => {
              if (result.status === "rejected") {
                const reason = result.reason instanceof Error ? result.reason.message : t("settings.mcp.messages.discoverFailed");
                message.error(t("app.connectors.activationFailed", { name: ids[index], reason }));
              }
            });
            await loadInstalledServers();
            setPendingServerId(null);
            setFilter(entry ? "mine" : "all");
            setQuery("");
          }}
        />
      ),
    });
  };

  const [filter, setFilter] = useState<"all" | "builtin" | "discover" | "mine">("all");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const keyword = query.trim().toLowerCase();
  const atlasName = t("app.connectors.atlas");
  const atlasSummary = t("app.connectors.atlasSummary");
  const atlasStatus = t("atlas.settings.agent." + (busy ? "checking" : atlas?.state ?? "host"));
  const builtin = t("app.connectors.builtin");
  const mine = t("settings.mcp.installed.title");
  const showBuiltin = filter === "all" || filter === "builtin";
  const showMine = filter === "all" || filter === "mine";
  const showAtlas = showBuiltin && [atlasName, atlasSummary, "Atlas", "知屿", builtin]
    .some(value => value.toLowerCase().includes(keyword));
  const showWenshu = showBuiltin && [t("app.connectors.wenshu"), t("app.connectors.wenshuSummary"), "WenShu", "文枢", builtin]
    .some(value => value.toLowerCase().includes(keyword));
  const servers = !showMine ? [] : installedServers.filter(server =>
    [server.displayName, server.description, server.id, server.transport.kind]
      .some(value => value?.toLowerCase().includes(keyword)));
  const categories = { all: t("app.connectors.all"), builtin, discover: t("app.connectors.catalog.discover"), mine } as const;
  const installedForEntry = (entry: CatalogEntry) => installedServers.find(server =>
    server.transport.kind === "streamable-http" && catalogEntryMatchesUrl(entry.url, server.transport.url));
  const entries = filter === "all" || filter === "discover" ? catalog.filter(entry =>
    (filter === "discover" || !installedForEntry(entry)) &&
    [entry.name, entry.publisher, entry.category, ...Object.values(entry.description)]
      .some(value => value.toLowerCase().includes(keyword))
  ) : [];

  if (selectedCloudKey) {
    const entry = cloudEntries(cloud.apps).find(({ service }) => service.key === selectedCloudKey);
    return <CloudMcpDetails entry={entry} cloud={cloud} />;
  }
  if (selectedServerId) {
    return (
      <ExternalMcpDetails
        pendingServerId={pendingServerId}
        server={selectedServer}
        loading={(!hasInstalledSnapshot && !installedError) || pendingServerId === selectedServerId}
        error={installedError}
        onRetry={() => void loadInstalledServers()}
        onRevoke={server => void runServerAction(server, "revoke")}
        onCancelSignIn={server => void updateMcpOAuth(server.id, "cancel").catch(error => message.error(error.message))}
        onConfigure={openConfig}
        onDiscover={(server) => void runServerAction(server, "refresh")}
        onDelete={removeServer}
        onToggleEnabled={(server) => void runServerAction(server, isConnectorEnabled(server) ? "disable" : "enable")}
      />
    );
  }

  const cloudCards = showMine ? cloudEntries(cloud.apps, keyword) : [];
  const empty = !showAtlas && !showWenshu && !servers.length && !entries.length && !cloudCards.length &&
    (!showMine || (hasInstalledSnapshot && !installedError && !cloud.loading && !cloud.warning)) && (
      <p className="py-10 text-center text-sm text-text-secondary">
        {t(keyword ? "app.connectors.noMatches" : "app.connectors.custom.emptyTitle")}
      </p>
    );

  return (
    <AppPageLayout
      miniTitle={t("app.navigation.extensions")}
      title={t("app.navigation.connectors")}
      contentWidth="full"
      contentClassName="pt-6"
      scrollBody={false}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-5">
        <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-3">
          <div className="stable-scrollbar min-w-0 flex-1 overflow-x-auto pb-1">
            <div className="flex gap-1">
              {(["all", "builtin", "discover", "mine"] as const).map(key => (
                <Button key={key} size="xs" variant={filter === key ? "secondary" : "ghost"}
                  aria-pressed={filter === key} onClick={() => setFilter(key)} className="shrink-0">
                  {categories[key]}
                </Button>
              ))}
            </div>
          </div>
          <Button size="xs" variant="secondary" onClick={() => addServer()}>
            <Plus size={14} />{t("app.connectors.custom.title")}
          </Button>
          <IconButton size="sm" ariaLabel={t("app.connectors.refresh")}
            disabled={busy || isInstalledLoading || (showMine && (cloud.loading || cloud.busy))}
            onClick={() => {
              void readAtlas(getAtlasAgent);
              void ws.refresh(getWenshuAgent);
              void loadInstalledServers();
              if (showMine && cloud.visible) void cloud.refresh();
            }}>
            <RefreshCw size={16} />
          </IconButton>
          {searchOpen || query ? (
            <div className="w-40">
              <TextInput compact autoFocus ariaLabel={t("app.connectors.search")} placeholder={t("app.connectors.search")}
                value={query} onChange={setQuery} onBlur={() => setSearchOpen(false)} />
            </div>
          ) : (
            <IconButton size="sm" styleType="filled" ariaLabel={t("app.connectors.search")} onClick={() => setSearchOpen(true)}>
              <Search size={17} />
            </IconButton>
          )}
        </div>

        <div className={`${EXTENSION_CATALOG_SCROLL_CLASS} space-y-4`}>
          {showMine && installedError && <Alert variant="warning" title={installedError} />}
          {showMine && !hasInstalledSnapshot && isInstalledLoading && <p>{t("settings.mcp.config.loading")}</p>}
          {showMine && cloud.warning && <Alert variant="warning" title={cloud.warning} />}
          {empty}
          <div className={EXTENSION_CATALOG_GRID_CLASS}>
            {showAtlas && (
              <ExtensionCard name={atlasName} source={builtin + " · " + t("app.connectors.local")}
                icon={BookOpen} className="bg-emerald-50 text-emerald-500"
                status={atlasStatus} statusClass={atlas?.state === "ready" && !busy ? "text-success-text" : "text-text-tertiary"}
                description={atlasSummary} onOpen={() => navigate("/extensions/connectors/atlas")} />
            )}
            {showWenshu && (
              <ExtensionCard name={t("app.connectors.wenshu")} source={builtin + " · " + t("app.connectors.local")}
                icon={FileText} className="bg-blue-50 text-blue-500"
                status={wsStatus} statusClass={wsState === "ready" ? "text-success-text" : "text-text-tertiary"}
                description={t("app.connectors.wenshuSummary")} onOpen={() => navigate("/extensions/connectors/wenshu")} />
            )}
            {cloudCards.map(entry => (
              <CloudConnectorCard key={"cloud:" + entry.service.key} entry={entry} cloud={cloud}
                onOpen={() => setParams({ cloud: entry.service.key })} />
            ))}
            {servers.map(server => {
              const enabled = isConnectorEnabled(server);
              const transport = server.transport;
              const local = transport.kind === "stdio";
              const preset = !local && catalog.find(entry => catalogEntryMatchesUrl(entry.url, transport.url));
              return (
                <ExtensionCard key={"server:" + server.id} name={server.displayName}
                  source={mine + " · " + t(local ? "app.connectors.local" : "app.connectors.remote") + " · " + server.transport.kind}
                  icon={preset ? preset.logo : local ? Terminal : PlugZap}
                  className={preset ? "bg-white" : local ? "bg-violet-50 text-violet-500" : "bg-blue-50 text-blue-500"}
                  status={enabled ? t("settings.mcp.installed." + server.status) : t("app.connectors.disabled")}
                  statusClass={enabled && server.status === "failed" ? "text-danger-text" : "text-text-tertiary"}
                  description={server.description || server.remoteServerInfo?.title || server.remoteServerInfo?.name ||
                    (server.discoveredTools.length ? t("app.connectors.toolCount", { count: server.discoveredTools.length }) : server.id)}
                  onOpen={() => setParams({ server: server.id })} />
              );
            })}
            {entries.map(entry => {
              const existing = installedForEntry(entry)?.id;
              return (
                <ExtensionCard key={entry.url} name={entry.name} icon={entry.logo} className="bg-white"
                  source={[t("app.connectors.catalog." + entry.provider), entry.publisher,
                    t("app.connectors.catalog." + entry.auth)].join(" · ")}
                  status={t("app.connectors.catalog." + (existing ? "added" : entry.pricing))}
                  statusClass={existing ? "text-success-text" : "text-text-tertiary"}
                  description={describeEntry(entry, i18n?.language)}
                  onOpen={() => existing ? setParams({ server: existing }) : addServer(entry)} />
              );
            })}
          </div>
        </div>
      </div>

    </AppPageLayout>
  );
}
