import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/shared/ui/Modal";
import { Button } from "@/shared/ui/Button";
import Switch from "@/shared/ui/Switch";
import { getWecomOffice, updateWecomOffice, type WecomOffice } from "@/shared/api/pi-channel";
import type { IntegrationCapabilityRecord } from "@/shared/api/integrations";

const methods = ["wecom_contact_search","wecom_schedule_free","wecom_schedule_list","wecom_schedule_get","wecom_schedule_create"];

export function OfficeDialog({ robot, onClose }:{robot:IntegrationCapabilityRecord; onClose:()=>void}) {
  const { t } = useTranslation();
  const label = (key:string) => t("channelsPage.office."+key);
  const [data,setData] = useState<WecomOffice>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);
  useEffect(()=>{
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    setData(undefined);
    setError(false);
    setBusy(false);
    const load = () => getWecomOffice(robot.id).then(row=>{
      if (!active) return;
      setData(row);
      if (row.state==="checking") timer=setTimeout(load,1200);
    },()=>{if (active) setError(true);});
    void load();
    return ()=>{active=false;clearTimeout(timer);};
  },[robot.id]);

  async function update(enabled:boolean,desktop?:boolean) {
    setBusy(true);
    setError(false);
    try { setData(await updateWecomOffice(robot.id,enabled,desktop)); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  const ready = data?.state==="ready";
  return <Modal open width={460} title={label("title")} onClose={onClose} closable={!busy}
    footer={<Button disabled={busy || !data || data.state==="checking"} onClick={()=>void update(true)}>
      {label(busy ? "checking" : data?.enabled ? "check" : "enable")}
    </Button>}>
    <div className="space-y-4">
      <p className="break-all text-sm text-text-secondary">{robot.name || String(robot.config.botId ?? "")}</p>
      <p className="text-xs leading-5 text-text-secondary">{label("hint")}</p>
      {data?.enabled && data.state!=="checking" && <div className="flex items-center justify-between">
        {label("access")}<Switch checked ariaLabel={label("access")} disabled={busy} onChange={()=>void update(false)} />
      </div>}
      <div role="status" className="text-sm">
        {label(busy || (!data && !error) ? "checking" : error ? "unavailable" : data!.state)}
        {ready && data.version && <span className="ml-2 text-xs text-text-tertiary">CLI {data.version}</span>}
      </div>
      {data && ["missing","version"].includes(data.state) &&
        <div className="space-y-2 text-xs text-text-secondary">
          <p>{label("setup")}</p>
          <code className="block select-text">npm install -g @wecom/cli</code>
        </div>}
      {ready && <>
        <div className="space-y-2 border-t border-border-primary pt-3">
          {methods.map(key=><div key={key} className="flex items-center justify-between text-sm">
            <span>{label(key)}</span>
            <span className="text-xs text-text-secondary">{label(!data.tools.includes(key)
              ? "notGranted"
              : key==="wecom_schedule_create" ? "pending" : key==="wecom_schedule_get" ? "byId" : "verified")}</span>
          </div>)}
        </div>
        <div className="flex items-center justify-between">
          {label("desktop")}<Switch checked={!!data.desktop} ariaLabel={label("desktop")} disabled={busy}
            onChange={()=>void update(true,!data.desktop)} />
        </div>
        <p className="text-xs leading-5 text-text-secondary">{label("policy")}</p>
      </>}
    </div>
  </Modal>;
}
