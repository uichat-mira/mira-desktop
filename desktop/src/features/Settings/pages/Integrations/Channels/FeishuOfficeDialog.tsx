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

export function FeishuOfficeDialog({ robot, onClose, onChanged }: {
  robot: IntegrationCapabilityRecord; onClose: () => void; onChanged?: () => void;
}) {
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
  const epoch = useRef(0);
  const alive = (token: number) => active.current && epoch.current === token;

  function stopTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = undefined;
  }

  useEffect(() => {
    const token = ++epoch.current;
    active.current = true;
    setData(undefined);
    setError(false);
    setBusy(false);
    setFlow(undefined);
    setLoginState(undefined);
    setLoginError(undefined);
    const load = () => getFeishuOffice(robot.id).then(row => {
      if (!alive(token) || pendingFlow.current) return;
      setData(row);
      if (row.state === "checking") timer.current = setTimeout(load, 1500);
    }, () => { if (alive(token)) setError(true); });
    void load();
    return () => {
      active.current = false;
      epoch.current++;
      stopTimer();
      const id = pendingFlow.current;
      pendingFlow.current = undefined;
      if (id) void cancelFeishuOfficeLogin(robot.id, id).catch(() => undefined);
    };
  }, [robot.id]);

  async function refresh() {
    const token = epoch.current;
    try {
      const row = await getFeishuOffice(robot.id);
      if (alive(token)) { setData(row); setError(false); onChanged?.(); }
    } catch { if (alive(token)) setError(true); }
  }

  async function update(enabled: boolean, desktop?: boolean) {
    const token = epoch.current;
    stopTimer();
    setBusy(true);
    setError(false);
    try {
      const row = await updateFeishuOffice(robot.id, enabled, desktop);
      if (alive(token)) { setData(row); onChanged?.(); }
    } catch { if (alive(token)) setError(true); }
    finally { if (alive(token)) setBusy(false); }
  }

  async function revoke() {
    const token = epoch.current;
    stopTimer();
    setBusy(true);
    setError(false);
    try {
      const row = await revokeFeishuOffice(robot.id);
      if (alive(token)) { setData(row); setLoginState(undefined); onChanged?.(); }
    } catch { if (alive(token)) setError(true); }
    finally { if (alive(token)) setBusy(false); }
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

  function watch(id: string, expiresAt: number, token: number) {
    stopTimer();
    const tick = async () => {
      if (!alive(token) || pendingFlow.current !== id) return;
      try {
        const result = await pollFeishuOfficeLogin(robot.id, id);
        if (!alive(token) || pendingFlow.current !== id) return;
        if (result.status === "pending") {
          timer.current = setTimeout(() => void tick(), 1500);
          return;
        }
        pendingFlow.current = undefined;
        setFlow(undefined);
        if (result.status === "ready") {
          setLoginState(undefined);
          if (result.office) setData(result.office); else void refresh();
          onChanged?.();
        } else {
          setLoginState(result.status);
          setLoginError(result.error);
          void refresh();
          onChanged?.();
        }
      } catch {
        if (!alive(token) || pendingFlow.current !== id) return;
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
    const token = epoch.current;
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
      if (!alive(token)) {
        void cancelFeishuOfficeLogin(robot.id, started.flowId).catch(() => undefined);
        return;
      }
      pendingFlow.current = started.flowId;
      setFlow(started);
      setLoginState("pending");
      void openExternalUrl(started.verificationUrl).catch(() => undefined);
      watch(started.flowId, started.expiresAt, token);
    } catch (err) {
      if (!alive(token)) return;
      const code = err instanceof Error ? err.message : "";
      setLoginState("failed");
      setLoginError(loginErrors.has(code) ? code : "unavailable");
    } finally {
      if (alive(token)) setBusy(false);
    }
  }

  const ready = data?.state === "ready";
  const requestedScopes = data?.requestedScopes ?? scopes;
  const grantedKnown = Array.isArray(data?.grantedScopes);
  const actualScopes = ready ? data?.actualScopes : undefined;
  const extraScopes = actualScopes?.filter(scope => !requestedScopes.includes(scope));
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
        {requestedScopes.map(s => {
          const granted = grantedKnown && data.grantedScopes!.includes(s);
          const known = grantedKnown && (ready || data.missingScopes?.includes(s));
          return <div key={s} className="flex items-center justify-between gap-2 text-xs">
            <code className="select-text text-text-secondary">{s}</code>
            {known ? <span className={granted ? "text-text-secondary" : "text-danger-text"}>
              {label(granted ? "scopeGranted" : "scopeMissing")}
            </span> : <span className="text-text-tertiary">{label("scopeUnknown")}</span>}
          </div>;
        })}
        <details className="rounded border border-border-primary p-2 text-xs">
          <summary className="cursor-pointer text-text-secondary">
            {label("scopeActualTitle")} · {actualScopes
              ? t("channelsPage.feishuOffice.scopeActualSummary", {
                count: actualScopes.length, granted: data.grantedScopes?.length ?? 0,
                requested: requestedScopes.length, extra: extraScopes?.length ?? 0,
              })
              : label("scopeUnknown")}
          </summary>
          {ready && actualScopes ? <>
            {extraScopes && extraScopes.length > 0
              ? <ul className="mt-1 space-y-1">
                {extraScopes.map(scope => <li key={scope}><code className="select-text text-text-secondary">{scope}</code></li>)}
              </ul>
              : <p className="mt-1 text-text-secondary">{label("scopeActualNoneExtra")}</p>}
            <p className="mt-1 leading-5 text-text-tertiary">{label("scopeActualHint")}</p>
          </> : <p className="mt-1 leading-5 text-text-secondary">{label("scopeActualUnavailable")}</p>}
        </details>
        <p className="text-xs leading-5 text-text-tertiary">{label("scopeNotice")}</p>
      </div>}
      {data && <div className="space-y-2 border-t border-border-primary pt-3">
        <p className="text-xs font-medium text-text-primary">{label("operationsTitle")}</p>
        {methods.map(key => {
          let detail: string;
          if (!ready) {
            detail = label("scopeUnknown");
          } else {
            const operation = data.operations?.find(item => item.id === key);
            if (operation) {
              detail = operation.available
                ? label(writeTools.has(key) ? "approvalWrite" : "readOnly")
                : operation.missingScopes.length > 0
                  ? t("channelsPage.feishuOffice.scopeMissingScopes", { scopes: operation.missingScopes.join(", ") })
                  : label("notGranted");
            } else {
              detail = label(!data.tools.includes(key) ? "notGranted" : writeTools.has(key) ? "approvalWrite" : "readOnly");
            }
          }
          return <div key={key} className="flex items-center justify-between gap-2 text-sm">
            <span>{label(key)}</span>
            <span className="text-right text-xs text-text-secondary">{detail}</span>
          </div>;
        })}
      </div>}
      {ready && <div className="flex items-center justify-between">
        {label("desktop")}<Switch checked={!!data.desktop} ariaLabel={label("desktop")} disabled={locked}
          onChange={() => void update(true, !data.desktop)} />
      </div>}
      <p className="text-xs leading-5 text-text-secondary">{label("policy")}</p>
    </div>
  </Modal>;
}
