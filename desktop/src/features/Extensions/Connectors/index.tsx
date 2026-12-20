import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, BookOpen, FileText, PlugZap, Plus, RefreshCw, Search, Terminal } from "lucide-react";
import { Link } from "react-router-dom";
import { IconButton, TextInput } from "@/shared/ui";
import ExtensionCard from "../ExtensionCard";
import { EXTENSION_CATALOG_GRID_CLASS, EXTENSION_CATALOG_SCROLL_CLASS } from "../catalogStyles";
import { getWenshuAgent, checkWenshuAgent, installWenshu, setWenshuAgent } from "@/shared/api/wenshu";
import { getAtlasAgent, checkAtlasAgent, setAtlasAgent } from "@/shared/api/atlas";
import { useTranslation } from "react-i18next";
import Alert from "@/shared/ui/Alert";
import { message } from "@/shared/ui/Message";
import { Modal, ModalShell } from "@/shared/ui/Modal";
import { Button } from "@/shared/ui/Button";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import {
  connectExternalMcpServer,
  importExternalMcpServers,
  deleteExternalMcpServer,
  discoverExternalMcpServer,
  getExternalMcpServers,
  updateExternalMcpAccess,
  updateExternalMcpEnabled,
  type ExternalMcpServerRecord,
} from "@/shared/api/tools";
import McpConfigModalContent from "./components/McpConfigModalContent";
import McpManagementModal from "./components/McpManagementModal";
import CustomMcpConfigModalContent from "./components/CustomMcpConfigModalContent";

function useBuiltin(load:typeof getAtlasAgent) {
  const { t } = useTranslation();
  const [access, setAccess] = useState<{state:string;agentEnabled:boolean} | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const serial = useRef(0);
  const refresh = useCallback(async (request: () => Promise<{state:string;agentEnabled:boolean}>) => {
    const id = ++serial.current;
    setBusy(true);
    setError(null);
    try {
      const status = await request();
      if (id === serial.current) setAccess(status);
    } catch (error) {
      if (id !== serial.current) return;
      setAccess(null);
      setError(error instanceof Error ? error.message : t("atlas.settings.agent.host"));
    } finally {
      if (id === serial.current) setBusy(false);
    }
  }, [t]);

  useEffect(() => { void refresh(load); }, [refresh, load]);

  return {access, busy, error, refresh};
}

export default function ConnectorsPage() {
  const { t } = useTranslation();
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [installedServers, setInstalledServers] = useState<ExternalMcpServerRecord[]>([]);
  const [isInstalledLoading, setIsInstalledLoading] = useState(false);
  const [installedError, setInstalledError] = useState<string | null>(null);
  const [hasInstalledSnapshot, setHasInstalledSnapshot] = useState(false);
  const installedRequestSerialRef = useRef(0);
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
      setSelectedServerId((id) => result.some((server) => server.id === id) ? id : null);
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
  const runServerAction = async (
    serverId: string,
    action: "connect" | "discover",
  ) => {
    setPendingServerId(serverId);
    try {
      if (action === "connect") {
        await connectExternalMcpServer(serverId);
        message.success(t("settings.mcp.messages.connectSucceeded"));
      } else {
        await discoverExternalMcpServer(serverId);
        message.success(t("settings.mcp.messages.discoverSucceeded"));
      }
      await loadInstalledServers();
    } catch (actionError) {
      const fallback = action === "connect" ? "settings.mcp.messages.connectFailed" : "settings.mcp.messages.discoverFailed";
      message.error(actionError instanceof Error && actionError.message ? actionError.message : t(fallback));
    } finally {
      setPendingServerId(null);
    }
  };

  const toggleAgentAccess = async (server: ExternalMcpServerRecord, agentEnabled: boolean) => {
    setPendingServerId(server.id);
    try {
      await updateExternalMcpAccess(server.id, agentEnabled);
      await loadInstalledServers();
      message.success(agentEnabled ? t("app.connectors.agentAllowed") : t("app.connectors.agentNotAllowed"));
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("settings.mcp.messages.configSaveFailed"));
    } finally {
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
          setSelectedServerId((current) => current === server.id ? null : current);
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

  const {access:atlas, busy, error:atlasError, refresh:readAtlas} = useBuiltin(getAtlasAgent);
  const ws = useBuiltin(getWenshuAgent);
  const [wenshuOpen,setWenshuOpen] = useState(false);
  const [installing,setInstalling] = useState(false);
  const wsState = installing ? "installing" : ws.busy ? "checking" : ws.access?.state ?? "host";
  const wsStatus = t("app.connectors.wenshuState." + wsState);

  const addServer = () => {
    const key = Modal.show({
      title: t("app.connectors.custom.title"),
      width: 680,
      maxHeight: "88vh",
      bodyClassName: "overflow-y-auto",
      footer: null,
      content: (
        <CustomMcpConfigModalContent
          onCancel={() => Modal.close(key)}
          onSubmit={async (servers, accepted) => {
            const ids = await importExternalMcpServers(servers, accepted);
            Modal.close(key);
            await loadInstalledServers();
            setFilter("all");
            setQuery("");
            setSelectedServerId(ids[0] ?? null);
          }}
        />
      ),
    });
  };

  const [atlasOpen, setAtlasOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | "builtin" | "mine">("all");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const keyword = query.trim().toLowerCase();
  const atlasName = t("app.connectors.atlas");
  const atlasSummary = t("app.connectors.atlasSummary");
  const atlasStatus = t("atlas.settings.agent." + (busy ? "checking" : atlas?.state ?? "host"));
  const builtin = t("app.connectors.builtin");
  const mine = t("settings.mcp.installed.title");
  const showAtlas = filter !== "mine" && [atlasName, atlasSummary, "Atlas", "知屿", builtin]
    .some(value => value.toLowerCase().includes(keyword));
  const showWenshu = filter !== "mine" && [t("app.connectors.wenshu"), t("app.connectors.wenshuSummary"), "WenShu", "文枢", builtin]
    .some(value => value.toLowerCase().includes(keyword));
  const servers = filter === "builtin" ? [] : installedServers.filter(server =>
    [server.displayName, server.description, server.id, server.transport.kind]
      .some(value => value?.toLowerCase().includes(keyword)));
  const categories = { all: t("app.connectors.all"), builtin, mine } as const;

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
              {(["all", "builtin", "mine"] as const).map(key => (
                <Button key={key} size="xs" variant={filter === key ? "secondary" : "ghost"}
                  aria-pressed={filter === key} onClick={() => setFilter(key)} className="shrink-0">
                  {categories[key]}
                </Button>
              ))}
            </div>
          </div>
          <Button size="xs" variant="secondary" onClick={addServer}>
            <Plus size={14} />{t("app.connectors.custom.title")}
          </Button>
          <IconButton size="sm" ariaLabel={t("app.connectors.refresh")} disabled={busy || isInstalledLoading}
            onClick={() => { void readAtlas(getAtlasAgent); void ws.refresh(getWenshuAgent); void loadInstalledServers(); }}>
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
          {filter !== "builtin" && installedError && <Alert variant="warning" title={installedError} />}
          {filter !== "builtin" && !hasInstalledSnapshot && isInstalledLoading && <p>{t("settings.mcp.config.loading")}</p>}
          <div className={EXTENSION_CATALOG_GRID_CLASS}>
            {showAtlas && (
              <ExtensionCard name={atlasName} source={builtin + " · " + t("app.connectors.local")}
                icon={BookOpen} className="bg-emerald-50 text-emerald-500"
                status={atlasStatus} statusClass={atlas?.state === "ready" && !busy ? "text-success-text" : "text-text-tertiary"}
                description={atlasSummary} onOpen={() => setAtlasOpen(true)} />
            )}
            {showWenshu && (
              <ExtensionCard name={t("app.connectors.wenshu")} source={builtin + " · " + t("app.connectors.local")}
                icon={FileText} className="bg-blue-50 text-blue-500"
                status={wsStatus} statusClass={wsState === "ready" ? "text-success-text" : "text-text-tertiary"}
                description={t("app.connectors.wenshuSummary")} onOpen={() => setWenshuOpen(true)} />
            )}
            {servers.map(server => {
              const local = server.transport.kind === "stdio";
              return (
                <ExtensionCard key={server.id} name={server.displayName}
                  source={mine + " · " + t(local ? "app.connectors.local" : "app.connectors.remote") + " · " + server.transport.kind}
                  icon={local ? Terminal : PlugZap} className={local ? "bg-violet-50 text-violet-500" : "bg-blue-50 text-blue-500"}
                  status={server.enabled ? t("settings.mcp.installed." + server.status) : t("app.connectors.disabled")}
                  statusClass={server.enabled && server.status === "failed" ? "text-danger-text" : "text-text-tertiary"}
                  description={server.description || t(server.agentEnabled ? "app.connectors.agentAllowed" : "app.connectors.agentNotAllowed")}
                  onOpen={() => setSelectedServerId(server.id)} />
              );
            })}
          </div>
          {!showAtlas && !showWenshu && !servers.length && (filter === "builtin" || (hasInstalledSnapshot && !installedError)) && (
            <p className="py-10 text-center text-sm text-text-secondary">
              {t(keyword ? "app.connectors.noMatches" : "app.connectors.custom.emptyTitle")}
            </p>
          )}
        </div>
      </div>

      <ModalShell open={wenshuOpen} onClose={() => setWenshuOpen(false)} width={580} footer={null} title={t("app.connectors.wenshu")}>
        <div className="space-y-4">
          <div className="space-y-2">
            <h3 className="text-sm font-medium">{t("app.connectors.wenshuSkills")}</h3>
            <ul className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm text-text-secondary">
              {(["Word", "Excel", "PowerPoint", "PDF"] as const).map(format => (
                <li key={format}>{t("app.connectors.wenshuSkill" + format)}</li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
            <span className="flex-1" role="status">{wsStatus}</span>
            <Button size="xs" variant="secondary" disabled={ws.busy || installing} onClick={() => void ws.refresh(checkWenshuAgent)}>
              {t("atlas.settings.agent.check")}
            </Button>
          </div>
          {["python","dependencies","installFailed"].includes(wsState) && (
            <Button size="xs" variant="secondary" onClick={async () => {
              setInstalling(true);
              try { await ws.refresh(installWenshu); } finally { setInstalling(false); }
            }}>{t("app.connectors.wenshuInstall")}</Button>
          )}
          {ws.error && <Alert variant="warning" title={ws.error} />}
          <label className="flex items-start gap-2 text-xs leading-5 text-text-secondary">
            <input type="checkbox" className="mt-1" checked={ws.access?.agentEnabled ?? false}
              disabled={ws.busy || !ws.access || installing} onChange={event => {
                const enabled = event.currentTarget.checked;
                void ws.refresh(() => setWenshuAgent(enabled));
              }} />
            {t("app.connectors.wenshuGrant")}
          </label>
        </div>
      </ModalShell>
      <ModalShell open={atlasOpen} onClose={() => setAtlasOpen(false)} width={680} footer={null}
        title={
          <div className="flex items-center justify-between gap-3">
            <span>{atlasName}</span>
            <Link to="/atlas" className="inline-flex items-center gap-1 rounded-ui-control bg-surface-secondary px-3 py-1.5 text-xs font-medium hover:bg-surface-soft">
              {t("app.connectors.openAtlas")}<ArrowUpRight size={14} />
            </Link>
          </div>
        }>
        <div className="space-y-4">
          <p className="text-sm leading-6 text-text-secondary">{atlasSummary}</p>
          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            <span role="status">{atlasStatus}</span>
            <Button size="xs" variant="secondary" disabled={busy} onClick={() => void readAtlas(checkAtlasAgent)}>
              {t("atlas.settings.agent.check")}
            </Button>
          </div>
          {atlasError && <Alert variant="warning" title={atlasError} />}
          <label className="flex items-start gap-2 text-xs leading-5 text-text-secondary">
            <input type="checkbox" className="mt-1" checked={atlas?.agentEnabled ?? false}
              disabled={busy || !atlas} onChange={event => {
                const enabled = event.currentTarget.checked;
                void readAtlas(() => setAtlasAgent(enabled));
              }} />
            {t("atlas.settings.agent.grant")}
          </label>
        </div>
      </ModalShell>
      <McpManagementModal
        pendingServerId={pendingServerId}
        server={selectedServer}
        onClose={() => setSelectedServerId(null)}
        error={installedError}
        onRetry={() => void loadInstalledServers()}
        onConfigure={openConfig}
        onConnect={(serverId) => void runServerAction(serverId, "connect")}
        onDiscover={(serverId) => void runServerAction(serverId, "discover")}
        onDelete={removeServer}
        onToggleAgentAccess={toggleAgentAccess}
        onToggleEnabled={async (server) => {
          setPendingServerId(server.id);
          try {
            await updateExternalMcpEnabled(server.id, !server.enabled);
            await loadInstalledServers();
          } catch (error) {
            message.error(error instanceof Error ? error.message : t("settings.mcp.messages.configSaveFailed"));
          } finally {
            setPendingServerId(null);
          }
        }}
      />

    </AppPageLayout>
  );
}
