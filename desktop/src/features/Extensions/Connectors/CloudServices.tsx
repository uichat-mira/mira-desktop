import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Cloud, RefreshCw } from "lucide-react";
import { useAuth } from "@/app/providers/AuthProvider";
import { getCloudServices, type CloudApplication, type CloudCatalog,
  type CloudServiceAction, type CloudServicesBridge } from "@/shared/platform/cloudServices";
import { Button } from "@/shared/ui/Button";
import SectionCard from "@/shared/ui/SectionCard";
import Switch from "@/shared/ui/Switch";

type Props = { accountPage?: boolean; keyword?: string; empty?: ReactNode };

export default function CloudServices(props: Props) {
  const api = getCloudServices();
  return api ? <SignedInCatalog {...props} api={api} /> : props.empty;
}

function SignedInCatalog(props: Props & { api: CloudServicesBridge }) {
  const { session, isCheckingSession } = useAuth();
  if (!session || isCheckingSession) return props.empty;
  return <Catalog key={session.user.id} {...props} token={session.token} />;
}

function Brand({ api, token, app }: { api: CloudServicesBridge; token: string; app: CloudApplication }) {
  const [icon, setIcon] = useState<string | null>(null);
  useEffect(() => {
    if (!app.iconKey) return;
    let active = true;
    void api.brand(token, app.appId).then(value => {
      if (active) setIcon(value);
    }).catch(() => { if (active) setIcon(null); });
    return () => { active = false; };
  }, [api, token, app.appId, app.iconKey]);
  return app.iconKey && icon ? (
    <img className="size-8 rounded-lg object-contain" src={icon} alt="" onError={() => setIcon(null)} />
  ) :
    <Cloud className="size-8 rounded-lg bg-surface-secondary p-1.5 text-text-secondary" />;
}

function Catalog({ api, token, accountPage, keyword = "", empty }: Props & { api: CloudServicesBridge; token: string }) {
  const { i18n } = useTranslation();
  const english = i18n?.resolvedLanguage?.startsWith("en");
  const [catalog, setCatalog] = useState<CloudCatalog>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    let revision = 0;
    const update = async () => {
      const current = ++revision;
      try {
        const next = await api.status(token);
        if (current === revision) setCatalog(next);
      } catch {
        if (current === revision) setCatalog(undefined);
      }
    };
    const unsubscribe = api.subscribe(update);
    void update();
    return () => { ++revision; unsubscribe(); };
  }, [api, token]);

  async function run(key: string, action?: CloudServiceAction) {
    setBusy(key);
    setFailed(false);
    try {
      if (action) await api.change(token, key, action);
      else await api.refresh(token);
    } catch {
      setFailed(true);
    } finally {
      setBusy("");
    }
  }

  if (!catalog || catalog.phase === "hidden") return empty;
  const apps = catalog.apps.map(app => ({
    ...app,
    services: app.services.filter(service => [app.name, app.origin, service.name, service.serviceId, "Mira ID"]
      .some(text => text.toLowerCase().includes(keyword))),
  })).filter(app => app.services.length);
  const stale = catalog.phase === "unavailable";
  const loading = catalog.phase === "loading";
  if (!apps.length && !accountPage && !stale && !catalog.conflicts) return empty;

  return (
    <SectionCard title={accountPage ? (english ? "Authorized apps" : "已授权应用") :
      (english ? "Mira ID connectors" : "Mira ID 云连接器")}
      action={<Button variant="ghost" size="xs" disabled={loading || !!busy} onClick={() => void run("refresh")}>
        <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
        {english ? "Refresh" : "刷新"}
      </Button>} contentClassName="space-y-0">
      {stale && <p role="status" className="px-4 py-2 text-sm text-text-secondary">
        {english ? "Authorization could not be refreshed. Connections paused." : "暂时无法刷新授权，云连接器已暂停。"}
      </p>}
      {!!catalog.conflicts && <p role="status" className="px-4 py-2 text-sm text-text-secondary">
        {english ? "Conflicting service declarations were excluded." : "部分服务声明冲突，已暂停显示。"}
      </p>}
      {!apps.length && !stale && <p className="px-4 py-3 text-sm text-text-secondary">
        {loading ? (english ? "Checking…" : "正在检查授权…") :
          (english ? "No authorized services available on this computer." : "暂无可在本机使用的已授权服务。")}
      </p>}
      {apps.map(app => (
        <details key={app.appId} className="group px-4">
          <summary className="flex cursor-pointer list-none items-center gap-3 py-3">
            <Brand key={app.iconKey} api={api} app={app} token={token} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-text-primary">{app.name}</span>
              <span className="block truncate text-xs text-text-secondary">{app.origin}</span>
            </span>
            <span className="text-xs text-text-secondary">
              {app.services.filter(s => s.enabled).length} / {app.services.length} {english ? "enabled" : "已启用"}
            </span>
            <ChevronDown size={16} className="transition-transform group-open:rotate-180" />
          </summary>
          {app.services.map(service => (
            <div key={service.key} className="space-y-2 border-t border-border py-3 pl-11 text-sm">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 break-words">
                  <p className="text-text-primary">{service.name}</p>
                  <p className="text-xs text-text-secondary">{service.scopes.join(" · ")}</p>
                </div>
                <Button size="xs" variant="outline" disabled={!!busy || (!service.enabled && (stale || loading))}
                  onClick={() => void run(service.key, service.enabled ? "disable" : "enable")}>
                  {service.enabled ? (english ? "Disable" : "停用") : (english ? "Enable locally" : "在本机启用")}
                </Button>
              </div>
              {service.enabled && !stale && <>
                <div className="flex items-center justify-between gap-3">
                  <span>{english ? "Allow Mira to use" : "允许 Mira 使用"}</span>
                  <Switch size="sm" checked={service.allowAgent} disabled={!!busy || loading}
                    ariaLabel={(english ? "Allow Mira to use " : "允许 Mira 使用") + service.name}
                    onChange={() => void run(service.key, service.allowAgent ? "deny" : "allow")} />
                </div>
                <div className="break-words text-xs text-text-secondary">
                  {service.state === "ready" ? service.tools.join(" · ") || (english ? "No tools" : "暂无工具") :
                    service.state === "failed" ?
                      <Button variant="ghost" size="xs" disabled={!!busy || loading} onClick={() => void run(service.key, "retry")}>
                        {english ? "Retry discovery" : "重新发现工具"}
                      </Button> : (english ? "Discovering tools…" : "正在发现工具…")}
                </div>
              </>}
            </div>
          ))}
        </details>
      ))}
      {failed && <p role="alert" className="px-4 py-2 text-sm text-danger-text">
        {english ? "Unable to update. Refresh and try again." : "未能更新，请刷新授权后重试。"}
      </p>}
    </SectionCard>
  );
}
