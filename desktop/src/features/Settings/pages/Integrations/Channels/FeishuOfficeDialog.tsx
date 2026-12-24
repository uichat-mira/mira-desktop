import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/shared/ui/Modal";
import { Button } from "@/shared/ui/Button";
import Switch from "@/shared/ui/Switch";
import {
  cancelFeishuOfficeLogin, getFeishuOffice, pollFeishuOfficeLogin, revokeFeishuOffice,
  startFeishuOfficeLogin, updateFeishuOffice, type FeishuOffice, type FeishuOfficeLoginStart,
} from "@/shared/api/pi-channel";
import type { IntegrationCapabilityRecord } from "@/shared/api/integrations";
import { openExternalUrl } from "@/shared/platform/desktopRuntime";

const methods = [
  "feishu_base_tables", "feishu_base_fields", "feishu_base_records_query", "feishu_base_record_get",
  "feishu_base_record_update", "feishu_doc_get", "feishu_doc_update",
];
const writeTools = new Set(["feishu_base_record_update", "feishu_doc_update"]);
const scopes = [
  "base:table:read", "base:field:read", "base:record:read",
  "base:record:update", "docx:document:readonly", "docx:document:write_only",
];
const loginErrors = new Set(["missing", "version", "unauthorized", "unconfigured", "denied", "unavailable"]);

export function FeishuOfficeDialog({ robot, onClose }: { robot: IntegrationCapabilityRecord; onClose: () => void }) {
  const { t } = useTranslation();
  const label = (key: string) => t("channelsPage.feishuOffice." + key);
  const [data, setData] = useState<FeishuOffice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [flow, setFlow] = useState<FeishuOfficeLoginStart>();
  const [loginState, setLoginState] = useState<"pending" | "denied" | "expired" | "failed">();
  const [loginError, setLoginError] = useState<string>();
  const pendingFlow = useRef<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const active = useRef(true);

  function stopTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
  }

  useEffect(() => {
    active.current = true;
    const load = () => getFeishuOffice(robot.id).then(row => {
      if (!active.current || pendingFlow.current) return;
      setData(row);
      if (row.state === "checking") timer.current = setTimeout(load, 1500);
    }, () => { if (active.current) setError(true); });
    void load();
    return () => {
      active.current = false;
      stopTimer();
      const id = pendingFlow.current;
      pendingFlow.current = undefined;
      if (id) void cancelFeishuOfficeLogin(robot.id, id).catch(() => undefined);
    };
  }, [robot.id]);

  async function refresh() {
    try {
      const row = await getFeishuOffice(robot.id);
      if (active.current) { setData(row); setError(false); }
    } catch { if (active.current) setError(true); }
  }

  async function update(enabled: boolean, desktop?: boolean) {
    stopTimer();
    setBusy(true);
    setError(false);
    try { setData(await updateFeishuOffice(robot.id, enabled, desktop)); }
    catch { setError(true); }
    finally { if (active.current) setBusy(false); }
  }

  async function revoke() {
    stopTimer();
    setBusy(true);
    setError(false);
    try { setData(await revokeFeishuOffice(robot.id)); setLoginState(undefined); }
    catch { setError(true); }
    finally { if (active.current) setBusy(false); }
  }

  async function cancelLogin() {
    stopTimer();
    const id = pendingFlow.current;
    pendingFlow.current = undefined;
    setFlow(undefined);
    setLoginState(undefined);
    if (id) {
      try { await cancelFeishuOfficeLogin(robot.id, id); } catch { /* already finished */ }
    }
    await refresh();
  }

  function watch(id: string, expiresAt: number) {
    stopTimer();
    const tick = async () => {
      if (!active.current || pendingFlow.current !== id) return;
      try {
        const result = await pollFeishuOfficeLogin(robot.id, id);
        if (!active.current || pendingFlow.current !== id) return;
        if (result.status === "pending") {
          timer.current = setTimeout(() => void tick(), 1500);
          return;
        }
        pendingFlow.current = undefined;
        setFlow(undefined);
        if (result.status === "ready") {
          setLoginState(undefined);
          if (result.office) setData(result.office); else void refresh();
        } else {
          setLoginState(result.status);
          setLoginError(result.error);
          void refresh();
        }
      } catch {
        if (!active.current || pendingFlow.current !== id) return;
        if (Date.now() < expiresAt) {
          timer.current = setTimeout(() => void tick(), 2000);
          return;
        }
        pendingFlow.current = undefined;
        setFlow(undefined);
        setLoginState("expired");
        void cancelFeishuOfficeLogin(robot.id, id).catch(() => undefined);
      }
    };
    timer.current = setTimeout(() => void tick(), 1000);
  }

  async function beginLogin() {
    stopTimer();
    setBusy(true);
    setLoginState(undefined);
    setLoginError(undefined);
    setFlow(undefined);
    try {
      if (pendingFlow.current) {
        const old = pendingFlow.current;
        pendingFlow.current = undefined;
        await cancelFeishuOfficeLogin(robot.id, old).catch(() => undefined);
      }
      const started = await startFeishuOfficeLogin(robot.id);
      if (!active.current) {
        void cancelFeishuOfficeLogin(robot.id, started.flowId).catch(() => undefined);
        return;
      }
      pendingFlow.current = started.flowId;
      setFlow(started);
      setLoginState("pending");
      void openExternalUrl(started.verificationUrl).catch(() => undefined);
      watch(started.flowId, started.expiresAt);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      setLoginState("failed");
      setLoginError(loginErrors.has(code) ? code : "unavailable");
    } finally {
      if (active.current) setBusy(false);
    }
  }

  const ready = data?.state === "ready";
  const locked = busy || loginState === "pending";
  const statusKey = busy ? "checking" : error && !data ? "unavailable" : data?.state ?? "checking";
  return <Modal open width={540} title={label("title")} onClose={onClose} closable={!busy}
    footer={<div className="flex flex-wrap items-center gap-2">
      <Button disabled={locked || !data || data.state === "checking"} onClick={() => void update(true)}>
        {label(busy ? "checking" : data?.enabled ? "check" : "enable")}
      </Button>
      <Button variant="outline" disabled={locked || !robot.config.appId} onClick={() => void beginLogin()}>
        {label(ready ? "relogin" : "login")}
      </Button>
      {data?.enabled && <Button variant="ghost" disabled={locked} onClick={() => void revoke()}>{label("revoke")}</Button>}
    </div>}>
    <div className="space-y-4">
      <p className="break-all text-sm text-text-secondary">{robot.name || String(robot.config.appId ?? "")}</p>
      <p className="text-xs leading-5 text-text-secondary">{label("hint")}</p>
      {data?.enabled && data.state !== "checking" && <div className="flex items-center justify-between">
        {label("access")}<Switch checked={data.enabled} ariaLabel={label("access")} disabled={locked} onChange={() => void update(false)} />
      </div>}
      <div role="status" className="text-sm">
        {loginState === "pending" ? label("waitingAuth") : t("channelsPage.feishuOfficeState." + statusKey, {
          defaultValue: t("channelsPage.feishuOfficeState.unavailable"),
        })}
        {loginState !== "pending" && ready && data.version ? <span className="ml-2 text-xs text-text-tertiary">CLI {data.version}</span> : null}
      </div>
      {data && ["missing", "version"].includes(data.state) &&
        <div className="space-y-2 text-xs text-text-secondary">
          <p>{label("setup")}</p>
          <code className="block select-text">npm install -g @larksuite/cli</code>
        </div>}
      {(loginState === "denied" || loginState === "expired" || loginState === "failed") &&
        <div role="alert" className="space-y-1 text-xs text-danger-text">
          <p>{label("login" + loginState.slice(0, 1).toUpperCase() + loginState.slice(1))}</p>
          {loginError && <p className="text-text-secondary">{t("channelsPage.feishuOfficeState." + (loginErrors.has(loginError) ? loginError : "unavailable"))}</p>}
        </div>}
      {flow && loginState === "pending" &&
        <div className="space-y-2 rounded border border-border-primary p-3 text-xs">
          <p className="text-text-secondary">{label("authHint")}</p>
          <code className="block select-text break-all">{flow.verificationUrl}</code>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void openExternalUrl(flow.verificationUrl).catch(() => undefined)}>
              {label("openLink")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void cancelLogin()}>{label("cancelLogin")}</Button>
          </div>
        </div>}
      {data && <div className="space-y-2 border-t border-border-primary pt-3">
        <p className="text-xs font-medium text-text-primary">{label("scopesTitle")}</p>
        {scopes.map(s => {
          const granted = (data.grantedScopes ?? []).includes(s);
          return <div key={s} className="flex items-center justify-between gap-2 text-xs">
            <code className="select-text text-text-secondary">{s}</code>
            {(ready || data.missingScopes?.includes(s)) && <span className={granted ? "text-text-secondary" : "text-danger-text"}>
              {label(granted ? "scopeGranted" : "scopeMissing")}
            </span>}
          </div>;
        })}
      </div>}
      {ready && <div className="space-y-2 border-t border-border-primary pt-3">
        {methods.map(key => <div key={key} className="flex items-center justify-between text-sm">
          <span>{label(key)}</span>
          <span className="text-xs text-text-secondary">{label(!data.tools.includes(key)
            ? "notGranted" : writeTools.has(key) ? "approvalWrite" : "readOnly")}</span>
        </div>)}
      </div>}
      {ready && <div className="flex items-center justify-between">
        {label("desktop")}<Switch checked={!!data.desktop} ariaLabel={label("desktop")} disabled={locked}
          onChange={() => void update(true, !data.desktop)} />
      </div>}
      <p className="text-xs leading-5 text-text-secondary">{label("policy")}</p>
    </div>
  </Modal>;
}
