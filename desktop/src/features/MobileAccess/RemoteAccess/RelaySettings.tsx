import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cloud } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import { useAuth } from "@/app/providers/AuthProvider";

import MobileAccessPermissions from "../shared/MobileAccessPermissions";
import { MOBILE_ACCESS_SCOPES } from "../shared/mobileAccessModes";

type CloudView = Awaited<ReturnType<NonNullable<Window["cloudAccount"]>["status"]>>;
const emptyView: CloudView = {
  status: "checking", account: null, hostId: null, scopes: [],
  message: "", expiresAt: null, permissionsConfigured: false,
};

export function RelaySettings() {
  const api = window.cloudAccount;
  const { session, isCheckingSession } = useAuth();
  const { i18n } = useTranslation();
  const english = i18n.resolvedLanguage?.toLowerCase().startsWith("en") ?? false;
  const [view, setView] = useState<CloudView>(emptyView);
  const [setup, setSetup] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [policyScopes, setPolicyScopes] = useState<string[]>([]);
  const [policyRevision, setPolicyRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Different Cloud accounts never inherit a previous user's initial Host scope choices.
  useEffect(() => {
    setSetup(false);
    setSelected([]);
    setEditingPolicy(false);
    setPolicyScopes([]);
    setPolicyRevision(null);
  }, [view.account?.id, view.permissionsConfigured, session?.token]);

  useEffect(() => {
    if (!api) return;
    let active = true;
    let updated = false;
    const dispose = api.subscribe((next) => {
      updated = true;
      if (active) setView(next);
    });
    void api.status().then((next) => { if (active && !updated) setView(next); })
      .catch(() => { if (active) setError("无法读取 Cloud Account 状态"); });
    return () => { active = false; dispose(); };
  }, [api]);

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
      setError("请先从 Cloud Auth 读取最新 Host 授权，再保存");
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
  const setRelay = async (enabled: boolean) => {
    if (!api || !session?.token || isCheckingSession) return;
    setBusy(true);
    setError("");
    try {
      setView(enabled
        ? await api.enableRelay(selected, session.token)
        : await api.disableRelay(session.token));
    } catch (err) {
      setError(err instanceof Error ? err.message : "云中继设置失败");
    } finally {
      setBusy(false);
    }
  };

  if (!api || (view.status !== "signed_in" && !(view.status === "unavailable" && view.permissionsConfigured))) {
    return null;
  }
  const disabled = busy || isCheckingSession || !session?.token || view.relayBusy;
  return (
    <>
      <SectionCard title={english ? "Cloud relay" : "云中继"} icon={<Cloud size={18} />}>
        <SectionCardRow>
          <p className="text-sm text-text-secondary">
            {view.status === "unavailable" ? (english ? "Paused. Turn off to prevent reconnection." : "已暂停。关闭后，联网时也不会自动恢复。") :
              view.permissionsConfigured ? (english ? "Turning off keeps your cloud account signed in." : "已开启。关闭中继会保留云账号登录和原有授权。") :
              (english ? "Off. Allow your phone to access this computer." : "已关闭。开启后，手机可按授权访问这台电脑。")}
          </p>
          {view.localOwnerBound && (view.permissionsConfigured ? (
            <Button variant="outline" disabled={disabled} onClick={() => void setRelay(false)}>
              {english ? "Turn off relay" : "关闭云中继"}
            </Button>
          ) : (
            <Button variant="outline" disabled={disabled} onClick={() => setSetup(!setup)}>
              {setup ? (english ? "Cancel" : "取消") : (english ? "Set up relay" : "设置云中继")}
            </Button>
          ))}
        </SectionCardRow>
        {!view.localOwnerBound && (
          <p role="alert" className="px-4 pb-3 text-xs text-danger-text">
            此云登录早于本地用户绑定，手机访问仍被拒绝。请退出云账号，再以当前 Mira 本地账户重新登录云账号。
          </p>
        )}
        {setup && view.localOwnerBound && !view.permissionsConfigured && (
          <div className="space-y-3 px-4 pb-4">
            <p className="text-sm text-text-secondary">
              {english ? "Choose initial permissions. Existing cloud permissions take precedence." :
                "选择首次开启时授予手机的权限。已有云端策略时会保留原有范围。"}
            </p>
            <MobileAccessPermissions scopes={selected} available={MOBILE_ACCESS_SCOPES}
              english={english} disabled={disabled} onChange={setSelected} />
            <Button variant="primary" disabled={disabled} onClick={() => void setRelay(true)}>
              {english ? "Enable cloud relay" : "开启云中继"}
            </Button>
          </div>
        )}
        {view.message && <p role="status" className="px-4 pb-3 text-sm text-text-secondary">{view.message}</p>}
        {error && <p role="alert" className="px-4 pb-3 text-sm text-danger-text">{error}</p>}
      </SectionCard>
      {view.status === "signed_in" && view.permissionsConfigured && view.localOwnerBound && (
        <SectionCard title={english ? "Authorized Mobile scopes" : "已保存的手机访问权限"}>
          <div className="space-y-2 px-4 py-4 text-sm">
            <p className="text-text-secondary">授权仅代表云端允许范围。具体执行还必须通过 Desktop Gateway 和 Harness 检查。</p>
            {!editingPolicy ? (
              <MobileAccessPermissions scopes={view.scopes} available={MOBILE_ACCESS_SCOPES} english={english} />
            ) : null}
            <p className="text-xs text-text-secondary">本页修改 Host 的权限上限；单台手机的缩小或撤销仍在 Mira Cloud Account Portal 管理。</p>
            <div className="space-y-3 pt-2">
              {!editingPolicy ? (
                <Button variant="outline" disabled={busy || isCheckingSession || !session?.token}
                  onClick={() => void beginPolicyEdit()}>
                  {english ? "Edit Host permission ceiling" : "调整 Host 权限上限"}
                </Button>
              ) : (
                <>
                  <p className="text-xs text-text-secondary">
                    {english
                      ? "The editor loads the latest Cloud Auth policy. Widening requires a separate native confirmation, and current or future eligible devices may inherit the new ceiling."
                      : "正在编辑 Cloud Auth 最新权限策略。扩大权限需要再次在系统确认框中授权，现有或未来符合条件的手机可能继承新的上限。"}
                  </p>
                  <MobileAccessPermissions scopes={policyScopes} available={MOBILE_ACCESS_SCOPES}
                    english={english} disabled={busy} onChange={setPolicyScopes} />
                  <div className="flex flex-wrap gap-2">
                    <Button variant="primary" disabled={busy || isCheckingSession || !session?.token}
                      onClick={() => void updateHostPolicy()}>
                      {english ? "Save Host policy to Cloud Auth" : "保存 Host 授权"}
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
        </SectionCard>
      )}
    </>
  );
}
