import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cloud, ExternalLink, Monitor, Smartphone } from "lucide-react";
import { Link } from "react-router-dom";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import { useAuth } from "@/app/providers/AuthProvider";
import { Button } from "@/shared/ui/Button";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import type { MiraIdApi } from "@/shared/platform/miraId";
import { useMiraId } from "../shared/useMiraId";

function Devices({ api, token, english }: { api: MiraIdApi; token: string; english: boolean }) {
  const [devices, setDevices] = useState<Awaited<ReturnType<MiraIdApi["listDevices"]>>>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const load = async () => {
      const current = ++latest;
      try {
        const data = await api.listDevices(token);
        if (live && current === latest) { setDevices(data); setError(false); }
      } catch {
        if (live && current === latest) setError(true);
      }
    };
    void load();
    window.addEventListener("focus", load);
    return () => { live = false; window.removeEventListener("focus", load); };
  }, [api, token]);
  return (
    <SectionCard title={english ? "Signed-in devices" : "登录设备"} icon={<Monitor size={18} />}>
      {error || !devices?.length ? (
        <SectionCardRow>
          <p className="text-sm text-text-secondary">
            {error ? (english ? "Could not refresh devices." : "暂时无法刷新设备列表") :
              devices ? (english ? "No active devices" : "暂无活跃设备") : (english ? "Loading…" : "正在读取设备…")}
          </p>
        </SectionCardRow>
      ) : devices.map(device => (
        <SectionCardRow key={device.id}>
          <span className="text-sm text-text-primary">{device.name}</span>
          <span className="text-xs text-text-secondary">
            {device.current ? (english ? "This computer" : "本机") :
              device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : null}
          </span>
        </SectionCardRow>
      ))}
    </SectionCard>
  );
}

export default function CloudAccountPage() {
  const { api, token, run, view, error, busy } = useMiraId();
  const { session } = useAuth();
  const { i18n } = useTranslation();
  const english = i18n.resolvedLanguage?.startsWith("en") ?? false;
  const signedIn = view?.status === "signed_in";
  const canLogin = view?.status === "signed_out" || view?.status === "rejected";
  return (
    <AppPageLayout title="Mira ID" miniTitle={session?.user.username} contentWidth="full"
      contentClassName="space-y-4 pt-6" contentMode="flow">
      <SectionCard title={english ? "Cloud account" : "云端账号"} icon={<Cloud size={18} />}>
        <SectionCardRow>
          <div className="min-w-0 space-y-1">
            <p className="truncate text-sm font-medium text-text-primary">
              {view?.account?.username ?? (english ? "Sign in to Mira ID" : "登录 Mira ID")}
            </p>
            <p className="text-xs text-text-secondary">
              {!api ? (english ? "Requires the desktop app." : "请在桌面客户端中登录。") :
                !token ? (english ? "Sign in locally first." : "请先登录本地账号。") :
                signedIn ? (english ? "Manage your account in the browser." : "管理账号将在系统浏览器中登录此 Mira ID。") :
                canLogin ? (english ? "Signing in pauses Tailscale Direct and keeps existing pairings." :
                  "登录后将暂停 Tailscale 直连，保留配对记录。云中继默认关闭。") :
                (view?.message || (english ? "Checking account…" : "正在验证账号…"))}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {signedIn && <Button variant="outline" disabled={busy} onClick={() => void run((a,t) => a.openPortal(t))}>
              {english ? "Manage Mira ID" : "管理 Mira ID"} <ExternalLink size={14} />
            </Button>}
            {canLogin && <Button variant="primary" disabled={busy} onClick={() => void run((a,t) => a.signIn(t, view.canReenroll))}>
              {view.canReenroll ? (english ? "Re-enroll device" : "重新登记此设备") : (english ? "Sign in" : "使用系统浏览器登录")}
            </Button>}
            {view?.status === "authorizing" && <Button variant="outline" onClick={() => void run((a,t) => a.cancelSignIn(t))}>
              {english ? "Cancel" : "取消授权"}
            </Button>}
            {view?.status === "unavailable" && view.hasSession && <Button variant="outline" disabled={busy}
              onClick={() => void run((a,t) => a.refresh(t))}>{english ? "Retry" : "重新验证"}</Button>}
            {view?.canResetCredentials && <Button variant="outline" disabled={busy}
              onClick={() => void run((a,t) => a.resetLocalCredentials(t))}>{english ? "Reset credentials" : "重置本机云凭据"}</Button>}
            {(signedIn || (view?.status === "unavailable" && view.hasSession)) &&
              <Button variant="outline" disabled={busy} onClick={() => void run((a,t) => a.signOut(t))}>
                {english ? "Sign out of Mira ID" : "退出 Mira ID"}
              </Button>}
          </div>
        </SectionCardRow>
        {view?.message && (canLogin || signedIn) &&
          <p role="status" className="px-4 pb-3 text-sm text-text-secondary">{view.message}</p>}
        {error && <p role="alert" className="px-4 pb-3 text-sm text-danger-text">{error}</p>}
      </SectionCard>
      {signedIn && api && token && <Devices key={view.account?.id} api={api} token={token} english={english} />}
      <Link to="/mobile-access/remote-access" className="inline-flex items-center gap-2 text-sm text-text-secondary hover:text-primary">
        <Smartphone size={16} />{english ? "Remote access" : "管理远程访问"}
      </Link>
    </AppPageLayout>
  );
}
