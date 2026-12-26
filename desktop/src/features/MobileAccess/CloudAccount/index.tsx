import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cloud, LockKeyhole, RefreshCw } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import { useAuth } from "@/app/providers/AuthProvider";

type CloudView = Awaited<ReturnType<NonNullable<Window["cloudAccount"]>["status"]>>;
const emptyView: CloudView = {
  status: "checking", account: null, hostId: null, scopes: [],
  message: "", expiresAt: null, permissionsConfigured: false,
};

export default function CloudAccountPage() {
  const api = window.cloudAccount;
  const { session, isCheckingSession } = useAuth();
  const { t, i18n } = useTranslation();
  const english = i18n.resolvedLanguage?.toLowerCase().startsWith("en") ?? false;
  const [view, setView] = useState<CloudView>(emptyView);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!api) return;
    let active = true;
    const dispose = api.subscribe((next) => { if (active) setView(next); });
    void api.status().then((next) => { if (active) setView(next); })
      .catch(() => { if (active) setError("无法读取 Cloud Account 状态"); });
    return () => { active = false; dispose(); };
  }, [api]);

  const signIn = async () => {
    if (!api) return;
    setBusy(true); setError("");
    try {
      if (isCheckingSession || !session?.token) {
        throw new Error("请先登录 Mira 本地账户，再关联云账号");
      }
      const result = view.canReenroll
        ? await api.signIn(session.token, true)
        : await api.signIn(session.token);
      if (result && typeof result === "object" && "status" in result) {
        setView(result as CloudView);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法发起云登录");
    } finally {
      setBusy(false);
    }
  };
  const cancelSignIn = async () => {
    if (!api) return;
    setError("");
    try { setView(await api.cancelSignIn() as CloudView); }
    catch (err) { setError(err instanceof Error ? err.message : "无法取消云账号授权"); }
  };
  const resetLocalCredentials = async () => {
    if (!api) return;
    setBusy(true); setError("");
    try { setView(await api.resetLocalCredentials() as CloudView); }
    catch (err) { setError(err instanceof Error ? err.message : "无法重置本机 Cloud 凭据"); }
    finally { setBusy(false); }
  };
  const signOut = async () => {
    if (!api) return;
    setBusy(true); setError("");
    try { setView(await api.signOut() as CloudView); }
    catch (err) { setError(err instanceof Error ? err.message : "云账号退出失败"); }
    finally { setBusy(false); }
  };
  const hasNative = Boolean(api);
  const canSignIn = hasNative && !busy && !isCheckingSession &&
    Boolean(session?.token) &&
    (view.status === "signed_out" || view.status === "rejected");
  const signedIn = Boolean(view.account) &&
    (view.status === "signed_in" || view.status === "unavailable" ||
     view.status === "checking");

  return (
    <AppPageLayout
      miniTitle={t("app.navigation.mobileAccess")}
      title={t("app.navigation.cloudAccount")}
      contentWidth="full"
      contentClassName="pt-6"
      contentMode="flow"
    >
      <div className="space-y-4">
        <SectionCard title={english ? "Mira Cloud Account" : "Mira 云账号"}
          icon={<Cloud size={18} />} contentClassName="space-y-0">
          <SectionCardRow>
            <div className="min-w-0">
              <p className="font-medium text-sm text-text-primary">
                {signedIn ? view.account?.username : "Mira Cloud"}
              </p>
              <p className="text-xs text-text-secondary">
                {!hasNative ? "此构建尚不支持原生 Cloud OAuth，请使用支持的 Desktop 客户端。" :
                 view.status === "checking" ? "正在检查云端会话…" :
                 view.status === "signed_in" ? "云账号已登录" :
                 view.status === "authorizing" ? "等待系统浏览器授权" :
                 view.status === "unavailable" ? "云服务暂不可用，本地 Mira 不受影响" :
                 view.status === "rejected" ? "云凭据已失效，本地 Mira 不受影响" :
                 "当前未登录云账号"}
              </p>
            </div>
            {signedIn ?
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={busy} onClick={() => void signOut()}>
                  {english ? "Sign out" : "退出云账号"}
                </Button>
              </div> :
              view.status === "authorizing" && hasNative ?
              <Button variant="outline" onClick={() => void cancelSignIn()}>
                {english ? "Cancel sign-in" : "取消本次授权"}
              </Button> :
              hasNative ? (
                <Button variant="primary" disabled={!canSignIn} onClick={() => void signIn()}>
                  {busy ? <RefreshCw size={16} /> : <Cloud size={16} />}
                  {view.canReenroll
                    ? (english ? "Re-enroll this device" : "重新登记此设备")
                    : (english ? "Sign in via system browser" : "使用系统浏览器登录云账号")}
                </Button>
              ) : <LockKeyhole size={16} aria-hidden="true" />}
          </SectionCardRow>
          <p className="px-4 pb-3 text-xs text-text-secondary">
            {english ? "Signing in pauses Tailscale Direct. Enable cloud relay separately in Remote Access."
              : "登录不影响本地账号，会暂停 Tailscale 直连。需要手机访问时，请在「远程访问」单独开启云中继。"}
          </p>
          {view.status !== "signed_in" && view.message ? <p role="status" className="px-4 pb-3 text-sm text-text-secondary">{view.message}</p> : null}
          {view.canResetCredentials && !view.account && hasNative ? (
            <div className="px-4 pb-3">
              <Button variant="outline" disabled={busy} onClick={() => void resetLocalCredentials()}>
                {english ? "Reset local Cloud credentials" : "重置本机 Cloud 凭据"}
              </Button>
            </div>
          ) : null}
          {error ? <p role="alert" className="px-4 pb-3 text-sm text-danger-text">{error}</p> : null}
        </SectionCard>
      </div>
    </AppPageLayout>
  );
}
