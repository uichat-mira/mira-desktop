import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cloud } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import SectionCard from "@/shared/ui/SectionCard";
import { useAuth } from "@/app/providers/AuthProvider";

import MobileAccessPermissions from "../shared/MobileAccessPermissions";
import { MOBILE_ACCESS_SCOPES } from "../shared/mobileAccessModes";
import { useCloudAccount } from "../shared/useCloudAccount";

export function RelaySettings() {
  const { session, isCheckingSession } = useAuth();
  const { i18n } = useTranslation();
  const english = i18n.resolvedLanguage?.toLowerCase().startsWith("en") ?? false;
  const { api, view, setView, error, setError } = useCloudAccount(isCheckingSession ? undefined : session?.user.id);
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [policyScopes, setPolicyScopes] = useState<string[]>([]);
  const [policyRevision, setPolicyRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setEditingPolicy(false);
    setPolicyScopes([]);
    setPolicyRevision(null);
  }, [view.account?.id, view.permissionsConfigured, session?.token]);

  const beginPolicyEdit = async () => {
    if (!api || !session?.token || isCheckingSession ||
        view.status !== "signed_in" || view.localOwnerBound !== true) {
      setError("请先登录当前 Mira 本地账户并确认云端 Host 身份");
      return;
    }
    setBusy(true);
    setError("");
    try {
      // The server's CURRENT policy is the edit baseline, never the restored
      // encrypted local snapshot or a renderer-owned default.
      const fresh = await api.readHostPolicy(session.token);
      setPolicyScopes(fresh.scopes);
      setPolicyRevision(fresh.revision);
      setEditingPolicy(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取云端 Host 权限失败");
    } finally {
      setBusy(false);
    }
  };
  const updateHostPolicy = async () => {
    if (!api || !session?.token || isCheckingSession ||
        view.status !== "signed_in" || view.localOwnerBound !== true ||
        policyRevision === null) {
      setError("请先从 Mira ID 读取最新 Host 授权，再保存");
      return;
    }
    setBusy(true);
    setError("");
    try {
      // Native compares against the latest server snapshot and obtains a
      // trusted Electron-owned confirmation before ANY scope widening.
      setView(await api.updateHostPolicy(policyScopes, policyRevision, session.token));
      setEditingPolicy(false);
      setPolicyRevision(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "云端 Host 授权保存失败");
    } finally {
      setBusy(false);
    }
  };
  if (!api || (view.status !== "signed_in" && !(view.status === "unavailable" && view.permissionsConfigured))) {
    return null;
  }
  if (!view.localOwnerBound || !view.permissionsConfigured || view.status !== "signed_in") {
    return (
      <SectionCard title={english ? "Cloud relay" : "云中继"} icon={<Cloud size={18} />}>
        {!view.localOwnerBound ? (
          <p role="alert" className="px-4 pb-3 text-xs text-danger-text">
            {english ? "Mobile access is paused. Sign out of Mira ID and sign back in with the current local account."
              : "Mira ID 尚未关联本地账号，手机暂时无法访问。请退出 Mira ID，再用当前本地账号重新登录。"}
          </p>
        ) : (
          <p role="status" className="px-4 pb-3 text-sm text-text-secondary">
            {view.status === "unavailable" ? (english ? "Cloud relay is paused." : "云中继已暂停。")
              : view.relayBusy ? (english ? "Setting up cloud relay…" : "正在配置云中继…")
              : (english ? "Retry cloud relay in Mira ID." : "请在「Mira ID」重试云中继。")}
          </p>
        )}
      </SectionCard>
    );
  }
  const disabled = busy || isCheckingSession || !session?.token;
  return (
    <SectionCard title={english ? "Authorized Mobile scopes" : "已保存的手机访问权限"}>
      <div className="space-y-2 px-4 py-4 text-sm">
        <p className="text-text-secondary">授权仅代表云端允许范围。具体执行还必须通过 Desktop Gateway 和 Harness 检查。</p>
        {!editingPolicy ? (
          <MobileAccessPermissions scopes={view.scopes} available={MOBILE_ACCESS_SCOPES} english={english} />
        ) : null}
        <p className="text-xs text-text-secondary">{english ? "Manage permissions for individual phones in the Mira ID portal."
          : "这里设置本机的权限上限。如需收紧或撤销单台手机的权限，请前往 Mira ID 管理页。"}</p>
        <div className="space-y-3 pt-2">
          {!editingPolicy ? (
            <Button variant="outline" disabled={disabled}
              onClick={() => void beginPolicyEdit()}>
              {english ? "Edit Host permission ceiling" : "调整 Host 权限上限"}
            </Button>
          ) : (
            <>
              <p className="text-xs text-text-secondary">
                {english
                  ? "The editor loads the latest Mira ID policy. Widening requires a separate native confirmation, and current or future eligible devices may inherit the new ceiling."
                  : "正在编辑 Mira ID 最新权限策略。扩大权限需要再次在系统确认框中授权，现有或未来符合条件的手机可能继承新的上限。"}
              </p>
              <MobileAccessPermissions scopes={policyScopes} available={MOBILE_ACCESS_SCOPES}
                english={english} disabled={busy} onChange={setPolicyScopes} />
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" disabled={disabled}
                  onClick={() => void updateHostPolicy()}>
                  {english ? "Save Host policy to Mira ID" : "保存 Host 授权"}
                </Button>
                <Button variant="outline" disabled={busy}
                  onClick={() => { setEditingPolicy(false); setPolicyRevision(null); }}>
                  {english ? "Cancel" : "取消"}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-danger-text">{error}</p>}
    </SectionCard>
  );
}
