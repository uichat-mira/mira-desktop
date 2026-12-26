import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Cloud } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import { useAuth } from "@/app/providers/AuthProvider";
import { useMiraId } from "../shared/useMiraId";
import MobileAccessPermissions from "../shared/MobileAccessPermissions";
import { MOBILE_ACCESS_SCOPES } from "../shared/mobileAccessModes";

export function RelaySettings() {
  const { session } = useAuth();
  return <RelayPanel key={session?.user.id} />;
}

function RelayPanel() {
  const { i18n } = useTranslation();
  const english = i18n.resolvedLanguage?.startsWith("en") ?? false;
  const { api, token, view, error, busy, run } = useMiraId();
  const [showSetup, setShowSetup] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [policyScopes, setPolicyScopes] = useState<string[]>([]);
  const [policyRevision, setPolicyRevision] = useState<number | null>(null);
  useEffect(() => {
    setShowSetup(false);
    setSelected([]);
    setEditingPolicy(false);
    setPolicyRevision(null);
  }, [view?.account?.id, view?.permissionsConfigured, token]);

  const beginPolicyEdit = () => run(async (a, t) => {
    const fresh = await a.readHostPolicy(t);
    setPolicyScopes(fresh.scopes);
    setPolicyRevision(fresh.revision);
    setEditingPolicy(true);
  });
  const updateHostPolicy = () => run(async (a, t) => {
    if (policyRevision === null) return;
    const updated = await a.updateHostPolicy(policyScopes, policyRevision, t);
    setEditingPolicy(false);
    setPolicyRevision(null);
    return updated;
  });
  const active = view?.status === "signed_in" && view.permissionsConfigured;
  const paused = view?.status === "unavailable" && view.relayEnabled;
  const checking = !view || view.status === "checking";
  return (
    <>
      <SectionCard title={english ? "Cloud relay" : "云中继"} icon={<Cloud size={18} />}>
        <SectionCardRow>
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium text-text-primary">
              {checking ? (english ? "Checking…" : "正在验证…") :
                paused ? (english ? "Paused" : "已暂停") :
                active ? (english ? "Enabled" : "已开启") : view?.relayBusy ? (english ? "Connecting…" : "正在连接…") :
                (english ? "Off" : "已关闭")}
            </p>
            <p className="text-xs text-text-secondary">
              {paused ? (english ? "Relay is paused. Turn it off to prevent automatic recovery." : "中继已暂停。关闭后，重新验证账号也不会自动开启。") :
                active ? (english ? "Turning this off keeps Mira ID signed in." : "关闭后停止接收远程请求，保留 Mira ID 登录和原有授权。") :
                (english ? "Allow your phone to access this computer using Mira ID." : "允许同一 Mira ID 下的手机远程访问这台电脑。")}
            </p>
          </div>
          {view?.status !== "signed_in" && !paused ? (
            <Link to="/mira-id" className="text-sm text-primary">{english ? "Manage Mira ID" : "前往 Mira ID"}</Link>
          ) : active || paused || view?.relayBusy ? (
            <Button variant="outline" disabled={busy} onClick={() => void run((a,t) => a.disableRelay(t))}>
              {english ? "Turn off relay" : "关闭云中继"}
            </Button>
          ) : (
            <Button variant="outline" disabled={busy} onClick={() => setShowSetup(!showSetup)}>
              {showSetup ? (english ? "Cancel" : "取消") : (english ? "Set up relay" : "设置云中继")}
            </Button>
          )}
        </SectionCardRow>
        {paused && view?.message && <p className="px-4 pb-3 text-sm text-text-secondary">{view.message}</p>}
        {showSetup && view?.status === "signed_in" && !active && (
          <div className="space-y-3 px-4 pb-4">
            <p className="text-sm text-text-secondary">{english ? "Choose initial permissions. An existing cloud policy takes precedence." :
              "选择首次开启时授予手机的权限。已有云端策略时将保留原有范围。"}</p>
            <MobileAccessPermissions scopes={selected} available={MOBILE_ACCESS_SCOPES}
              english={english} disabled={busy} onChange={setSelected} />
            <Button variant="primary" disabled={busy || view.relayBusy}
              onClick={() => void run((a,t) => a.enableRelay(t, selected))}>
              {english ? "Enable cloud relay" : "开启云中继"}
            </Button>
          </div>
        )}
        {error && <p role="alert" className="px-4 pb-3 text-sm text-danger-text">{error}</p>}
      </SectionCard>
      {active && (
          <SectionCard title={english ? "Authorized Mobile scopes" : "已保存的手机访问权限"}>
            <div className="space-y-2 px-4 py-4 text-sm">
              <p className="text-text-secondary">授权仅代表云端允许范围。具体执行还必须通过 Desktop Gateway 和 Harness 检查。</p>
              {!editingPolicy ? (
                <MobileAccessPermissions scopes={view.scopes} available={MOBILE_ACCESS_SCOPES} english={english} />
              ) : null}
              {view.localOwnerBound !== true ? (
                <p role="alert" className="text-xs text-danger-text">
                  此云登录早于本地用户绑定，手机访问仍被拒绝。请退出云账号，再以当前 Mira 本地账户重新登录云账号。
                </p>
              ) : null}
              <p className="text-xs text-text-secondary">本页修改 Host 的权限上限；单台手机的缩小或撤销仍在 Mira Cloud Account Portal 管理。</p>
              {view.status === "signed_in" && view.localOwnerBound === true && api ? (
                <div className="space-y-3 pt-2">
                  {!editingPolicy ? (
                    <Button variant="outline" disabled={busy || !token}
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
                        <Button variant="primary" disabled={busy || !token}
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
              ) : null}
            </div>
          </SectionCard>

      )}
    </>
  );
}
