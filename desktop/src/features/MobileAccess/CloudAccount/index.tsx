import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { LockKeyhole, RefreshCw } from "lucide-react";
import miraIdIcon from "@/assets/brands/mira-id-app.svg";
import { Button } from "@/shared/ui/Button";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import CloudServices from "@/features/Extensions/Connectors/CloudServices";
import { useAuth } from "@/app/providers/AuthProvider";

import MobileAccessPermissions from "../shared/MobileAccessPermissions";
import { MOBILE_ACCESS_SCOPES } from "../shared/mobileAccessModes";
import { useCloudAccount } from "../shared/useCloudAccount";

export default function CloudAccountPage() {
  const { session, isCheckingSession } = useAuth();
  const { t, i18n } = useTranslation();
  const english = i18n.resolvedLanguage?.toLowerCase().startsWith("en") ?? false;
  const { api, view, setView, error, setError } = useCloudAccount(isCheckingSession ? undefined : session?.user.id);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    if (view.status === "signed_out" || view.status === "rejected" || view.permissionsConfigured || !session?.user.id) {
      setSelected([]);
    }
  }, [session?.user.id, view.status, view.permissionsConfigured]);

  const run = async (action: "signIn" | "retryRelay" | "signOut" | "cancelSignIn" | "retrySession" | "resetLocalCredentials") => {
    if (!api || !session?.token || isCheckingSession) return;
    setBusy(true);
    setError("");
    try {
      if (action === "signIn") {
        setView(await api.signIn(selected, session.token, view.canReenroll === true));
      } else if (action === "retryRelay") {
        setView(await api.retryRelay(selected, session.token));
      } else {
        setView(await api[action](session.token));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : (english ? "Mira ID request failed" : "Mira ID 操作失败"));
    } finally {
      setBusy(false);
    }
  };
  const hasNative = Boolean(api);
  const canSignIn = hasNative && !busy && !isCheckingSession &&
    Boolean(session?.token) &&
    (view.status === "signed_out" || view.status === "rejected");
  const needsRelay = view.status === "signed_in" && view.localOwnerBound &&
    !view.permissionsConfigured && !view.relayBusy;
  const signedIn = Boolean(view.account) &&
    (view.status === "signed_in" || view.status === "unavailable" ||
     view.status === "checking");

  const statusLabel = !hasNative
    ? (english ? "This version does not support Mira ID sign-in." : "当前版本不支持登录 Mira ID。")
    : {
      checking: english ? "Checking session…" : "正在检查登录状态…",
      signed_in: english ? "Signed in" : "已登录",
      authorizing: english ? "Waiting for browser authorization" : "等待浏览器授权",
      unavailable: english ? "Mira ID is unavailable. Local access is unaffected." : "Mira ID 暂不可用，本地 Mira 不受影响",
      rejected: english ? "Session expired. Local access is unaffected." : "登录已失效，本地 Mira 不受影响",
      signed_out: english ? "Signed out" : "尚未登录",
    }[view.status];

  return (
    <AppPageLayout
      miniTitle={t("app.navigation.mobileAccess")}
      title={t("app.navigation.cloudAccount")}
      contentWidth="full"
      contentClassName="pt-6"
      contentMode="flow"
    >
      <div className="space-y-4">
        <SectionCard title={english ? "Account" : "账号"} contentClassName="space-y-0">
          <SectionCardRow>
            <div className="flex min-w-0 items-center gap-3">
              <img src={miraIdIcon} alt="" className="size-11 shrink-0" />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-text-primary">
                  {signedIn ? view.account?.username : statusLabel}
                </p>
                {signedIn && <p className="text-xs text-text-secondary">{statusLabel}</p>}
                {hasNative && view.status === "signed_out" && (
                  <p className="text-xs text-text-secondary">
                    {english ? "Continue in your system browser." : "在系统浏览器中完成授权"}
                  </p>
                )}
              </div>
            </div>
            {signedIn ?
              <div className="flex flex-wrap gap-2">
                {needsRelay && (
                  <Button variant="outline" disabled={busy || isCheckingSession || !session?.token}
                    onClick={() => void run("retryRelay")}>
                    {english ? "Retry Cloud Relay" : "重试云中继"}
                  </Button>
                )}
                {view.status === "unavailable" && (
                  <Button variant="outline" disabled={busy} onClick={() => void run("retrySession")}>
                    {english ? "Verify again" : "重新验证"}
                  </Button>
                )}
                <Button variant="outline" disabled={busy} onClick={() => void run("signOut")}>
                  {english ? "Sign out" : "退出登录"}
                </Button>
              </div> :
              view.status === "authorizing" && hasNative ?
              <Button variant="outline" onClick={() => void run("cancelSignIn")}>
                {english ? "Cancel sign-in" : "取消本次授权"}
              </Button> :
              hasNative ? (
                <Button variant="primary" disabled={!canSignIn} onClick={() => void run("signIn")}>
                  {busy && <RefreshCw size={16} className="animate-spin" />}
                  {view.canReenroll
                    ? (english ? "Re-enroll this device" : "重新登记此设备")
                    : (english ? "Sign in to Mira ID" : "登录 Mira ID")}
                </Button>
              ) : <LockKeyhole size={16} aria-hidden="true" />}
          </SectionCardRow>
          {hasNative && (needsRelay || view.status === "signed_out" || view.status === "rejected") && (
            <div className="space-y-3 border-t border-border px-4 py-3">
              <p className="text-sm font-medium text-text-primary">
                {english ? "Mobile permissions" : "手机访问权限"}
              </p>
              <p className="text-xs text-text-secondary">
                {needsRelay
                  ? (view.message || (english ? "Cloud Relay setup is incomplete." : "云中继尚未配置。"))
                  : (english ? "Signing in starts Cloud Relay and pauses Tailscale Direct."
                    : "登录后自动开启云中继，暂停 Tailscale 直连。")}
                {english ? " Existing cloud permissions take precedence." : "已有手机权限以云端设置为准。"}
              </p>
              <MobileAccessPermissions scopes={selected} available={MOBILE_ACCESS_SCOPES}
                english={english} disabled={busy || isCheckingSession || !session?.token} onChange={setSelected} />
            </div>
          )}
          {view.status === "signed_in" && (view.relayBusy || view.permissionsConfigured) && (
            <p role="status" className="px-4 pb-3 text-xs text-text-secondary">
              {view.relayBusy ? (english ? "Setting up Cloud Relay…" : "正在配置云中继…")
                : (english ? "Cloud Relay is configured. Manage mobile permissions in " + t("app.navigation.remoteAccess") + "."
                  : "云中继已配置，可在「" + t("app.navigation.remoteAccess") + "」调整手机权限。")}
            </p>
          )}
          {view.status !== "signed_in" && view.message ? <p role="status" className="px-4 pb-3 text-sm text-text-secondary">{view.message}</p> : null}
          {view.canResetCredentials && !view.account && hasNative ? (
            <div className="px-4 pb-3">
              <Button variant="outline" disabled={busy} onClick={() => void run("resetLocalCredentials")}>
                {english ? "Reset local Mira ID credentials" : "重置本机 Mira ID 凭据"}
              </Button>
            </div>
          ) : null}
          {error ? <p role="alert" className="px-4 pb-3 text-sm text-danger-text">{error}</p> : null}
        </SectionCard>
        {view.status === "signed_in" && <CloudServices accountPage />}
      </div>
    </AppPageLayout>
  );
}
