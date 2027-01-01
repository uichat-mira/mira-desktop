import { useEffect, useState } from "react";
import { get, put } from "@/shared/lib/request";
type ApprovalMode = "auto" | "confirm" | "observe";
import { useTranslation } from "react-i18next";
import { Bot, Globe, Database } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { Select } from "@/shared/ui/Select";
import { TextInput } from "@/shared/ui/Input";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import SettingsPageLayout from "../../components/SettingsPageLayout";
import SettingsNotice from "../../components/SettingsNotice";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import { BROWSER_WORKBENCH_DEFINITION_ID } from "@/features/browser/workbench/BrowserWorkbenchNativeCoordinator";
import {
  type BrowserProxy, isDesktopBrowserAvailable, readDesktopBrowserSettings,
  updateDesktopBrowserProxy, clearDesktopBrowserAccountProfile, clearDesktopBrowserAccountCache,
} from "@/shared/platform/desktopBrowser";

const key = "settings.browser.";
export default function BrowserSettings() {
  const { t } = useTranslation();
  const runtime = useWorkbenchRuntime();
  const available = isDesktopBrowserAvailable();
  const [busy, setBusy] = useState(false);
  const [approval,setApproval]=useState<ApprovalMode|null>(null);
  const [mode, setMode] = useState<BrowserProxy["mode"]>("system");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [saved, setSaved] = useState<BrowserProxy | null>(null);
  const [hasTabs, setHasTabs] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const adopt = (proxy: BrowserProxy, live: boolean) => {
    setSaved(proxy); setMode(proxy.mode); setHost("host" in proxy ? proxy.host : "");
    setPort("port" in proxy ? String(proxy.port) : ""); setHasTabs(live);
  };
  useEffect(() => {
    if (!available) return;
    let current = true;
    void Promise.all([readDesktopBrowserSettings(),get<{mode:ApprovalMode}>("/account/browser-policy")]).then(([result,policy]) => {
      if (current) {adopt(result.proxy, result.hasLiveTabs);setApproval(policy.mode);}
    }).catch(() => { if (current) setNotice({ error: true, text: t(key + "loadFailed") }); });
    return () => { current = false; };
  }, [available, t]);
  const custom = mode === "http" || mode === "socks5";
  const valid = !custom || (/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host.trim()) && host.trim().length <= 253 && /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535);
  const desired: BrowserProxy = custom ? { mode, host: host.trim(), port: Number(port) } : { mode };
  const changed = JSON.stringify(saved) !== JSON.stringify(desired);
  const run = async (operation: () => Promise<void>) => {
    setBusy(true); setNotice(null);
    try { await operation(); }
    catch (error) { setNotice({ error: true, text: error instanceof Error ? error.message : t(key + "operationFailed") }); }
    finally { setBusy(false); }
  };
  const refresh = async () => {
    const [result,policy] = await Promise.all([readDesktopBrowserSettings(),get<{mode:ApprovalMode}>("/account/browser-policy")]);
    adopt(result.proxy, result.hasLiveTabs);setApproval(policy.mode);
  };
  return <SettingsPageLayout miniTitle="Reach" title={t(key + "title")} description={t(key + "description")} contentMode="flow" contentClassName="space-y-4 pt-6">
      {!available && <SettingsNotice tone="danger">{t(key + "unavailable")}</SettingsNotice>}
      {notice && <SettingsNotice tone={notice.error ? "danger" : "success"}>{notice.text}</SettingsNotice>}
      <SectionCard title={t(key + "behavior")} icon={<Bot className="h-4 w-4" />} divided>
        <SectionCardRow>
          <div className="min-w-0">
            <div className="text-sm font-medium text-text-primary">{t(key + "approvalLabel")}</div>
            {approval && <p className="mt-0.5 text-xs leading-5 text-text-secondary">{t(key + "approvalHint." + approval)}</p>}
            <p className="mt-0.5 text-xs leading-5 text-text-secondary">{t(key + "approvalScope")}</p>
          </div>
          <div className="w-full max-w-[190px] shrink-0" role="group" aria-label={t(key + "approvalLabel")}>
            <Select compact value={approval ?? ""} disabled={!approval || busy || !available}
              options={["auto", "confirm", "observe"].map(value => ({ value, label: t(key + "approvalMode." + value) }))}
              onChange={value => void run(async () => {
                const result = await put<{mode: ApprovalMode}>("/account/browser-policy", { mode: value });
                setApproval(result.mode); setNotice({ error: false, text: t(key + "approvalSaved") });
              })} />
          </div>
        </SectionCardRow>
      </SectionCard>
      <SectionCard title={t(key + "network")} icon={<Globe className="h-4 w-4" />} divided>
        <SectionCardRow>
          <div className="min-w-0">
            <div className="text-sm font-medium text-text-primary">{t(key + "proxy")}</div>
            <p className="mt-0.5 text-xs leading-5 text-text-secondary">{t(key + "proxyHint")}</p>
            {hasTabs && <p className="mt-0.5 text-xs leading-5 text-text-secondary">{t(key + "tabsHint")}</p>}
          </div>
          <div className="w-full max-w-[190px] shrink-0" role="group" aria-label={t(key + "proxy")}>
            <Select compact value={mode} disabled={!saved || busy || !available}
              onChange={value => setMode(value as BrowserProxy["mode"])}
              options={["system", "direct", "http", "socks5"].map(value => ({ value, label: t(key + "proxyMode." + value) }))} />
          </div>
        </SectionCardRow>
        {custom && <div className="grid grid-cols-[minmax(0,1fr)_110px] gap-3 px-4 py-3">
          <TextInput label={t(key + "host")} value={host} onChange={setHost} disabled={busy || !saved} />
          <TextInput label={t(key + "port")} value={port} onChange={setPort} disabled={busy || !saved} />
        </div>}
        <div className="flex justify-end gap-2 px-4 py-3">
          <Button variant="outline" size="sm" disabled={busy || !available} onClick={() => void run(refresh)}>{t(key + "refresh")}</Button>
          <Button variant="primary" size="sm" disabled={!saved || busy || !valid || !changed} onClick={() => void run(async () => {
            let result;
            try { result = await updateDesktopBrowserProxy(desired); }
            catch (error) {
              // The desired policy may already be saved even if native apply failed.
              // Reload the canonical persisted value so the user can correct it.
              await refresh().catch(() => {});
              throw error;
            }
            adopt(result.proxy, result.hasLiveTabs);
            setNotice({ error: false, text: t(key + "saved") });
          })}>{t(key + "save")}</Button>
        </div>
      </SectionCard>
      <SectionCard title={t(key + "data")} icon={<Database className="h-4 w-4" />} divided>
        <SectionCardRow>
          <div><div className="text-sm font-medium">{t(key + "cache")}</div><p className="mt-1 text-xs text-text-secondary">{t(key + "cacheHint")}</p></div>
          <Button size="sm" variant="outline" disabled={!available || busy || !saved} onClick={() => void run(async () => {
            await clearDesktopBrowserAccountCache(); setNotice({ error: false, text: t(key + "cacheCleared") });
          })}>{t(key + "clear")}</Button>
        </SectionCardRow>
        <SectionCardRow>
          <div><div className="text-sm font-medium">{t(key + "siteData")}</div><p className="mt-1 text-xs leading-relaxed text-text-secondary">{t(key + "siteDataHint")}</p></div>
          <Button size="sm" variant="danger-ghost" disabled={!available || busy || !saved} onClick={() => void run(async () => {
            const outcome = await clearDesktopBrowserAccountProfile();
            if (outcome === "cancelled") return;
            runtime.closeDefinitionInstances(BROWSER_WORKBENCH_DEFINITION_ID);
            await refresh();
            setNotice({ error: outcome === "failed", text: t(key + (outcome === "failed" ? "clearFailed" : "dataCleared")) });
          })}>{t(key + "clearAll")}</Button>
        </SectionCardRow>
      </SectionCard>
      <p className="text-xs text-text-tertiary">{t(key + "profileHint")}</p>
  </SettingsPageLayout>;
}
