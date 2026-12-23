import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { WecomWebhook, type WebhookTarget } from "./WecomWebhook";
import { MessagesSquare, Bot, Plus, QrCode, RefreshCw, Unlink2 } from "lucide-react";
import { Button, IconButton } from "@/shared/ui/Button";
import Badge from "@/shared/ui/Badge";
import { Modal } from "@/shared/ui/Modal";
import { message } from "@/shared/ui/Message";
import {
  updateIntegrationInstance, startIntegrationCapability, stopIntegrationCapability, type IntegrationCapabilityRecord,
} from "@/shared/api/integrations";
import { startWeixin, stopWeixin, unlinkWeixin, type WeixinPeer } from "@/shared/api/weixin";
import Switch from "@/shared/ui/Switch";
import { setChannelRemoteApproval, unbindChannel, type ChannelBinding } from "@/shared/api/pi-channel";
import SettingsPageLayout from "../../../components/SettingsPageLayout";
import { ChatBinding, type BindingTarget } from "./ChatBinding";
import { WecomRobot } from "./WecomRobot";
import { WeixinScan } from "./WeixinScan";
import { useChannels, running } from "./useChannels";

import { OfficeDialog } from "./OfficeDialog";
import { PresetDialog } from "./PresetDialog";
import type { PresetScope } from "@/shared/api/pi-channel";

type Dialog =
  | { type: "office"; robot: IntegrationCapabilityRecord }
  | { type: "webhook"; target: WebhookTarget }
  | { type: "preset"; scope: PresetScope }
  | { type: "scan"; replace?: string }
  | { type: "robot"; robot?: IntegrationCapabilityRecord; hasSecret?: boolean }
  | { type: "binding"; target: BindingTarget };

function Section({ title, hint, icon, action, children }: {
  title: string; hint: string; icon: ReactNode; action: ReactNode; children: ReactNode;
}) {
  return <section className="py-6">
    <div className="flex flex-wrap items-center gap-3">
      {icon}
      <div className="min-w-40 flex-1">
        <h2 className="text-base font-semibold text-text-primary">{title}</h2>
        <p className="mt-1 text-sm text-text-secondary">{hint}</p>
      </div>
      {action}
    </div>
    <div className="divide-y divide-border sm:ml-14">{children}</div>
  </section>;
}

function Status({ state, error }: { state: string; error?: string | null }) {
  const { t } = useTranslation();
  return <>
    <Badge size="sm" variant={state === "connected" ? "success" : error || state === "error" || state === "expired" ? "danger" : "muted"}>
      {t("channelsPage.status." + state)}
    </Badge>
    {error && <span className="break-all text-xs text-danger-text">{t("channelsPage.errors." + error, { defaultValue: error })}</span>}
  </>;
}

export default function ChannelSettings() {
  const { t } = useTranslation();
  const { data, loading, refresh } = useChannels();
  const [dialog, open] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => {
    open(undefined);
    void refresh();
  }, [refresh]);
  const confirmed = useCallback((peer: WeixinPeer) => {
    open({ type: "binding", target: { channel: "weixin", peer } });
    void refresh();
  }, [refresh]);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
    } catch {
      message.error(t("channelsPage.actionFailed"));
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  function remove(label: string, kind: "unlinkHint" | "unbindHint" | "groupHint", action: () => Promise<unknown>) {
    Modal.confirm({
      title: t("channelsPage.unlink"), tone: "danger", description: t("channelsPage." + kind, { name: label }),
      confirmText: t("channelsPage.unlink"), onConfirm: () => run(action),
    });
  }
  function control(state: string, enabled: boolean, start: () => Promise<unknown>, stop: () => Promise<unknown>) {
    const live = running(state);
    return <Button variant="outline" size="sm" disabled={busy || state === "stopping" || (!live && !enabled)}
      onClick={() => void run(live ? stop : start)}>
      {t(live ? "channelsPage.stop" : state === "error" ? "channelsPage.retry" : "channelsPage.start")}
    </Button>;
  }
  function title(id: string) {
    return data?.titles.get(id) || t("channelsPage.threadRef", { id: id.slice(0, 8) });
  }
  function remoteApproval(binding: ChannelBinding) {
    if (binding.kind !== "direct" || binding.audience !== "owner") return null;
    const label = t("channelsPage.remoteApproval");
    return <span className="inline-flex items-center gap-2 text-xs text-text-secondary"
      title={t("channelsPage.remoteApprovalHint")}>
      {label}
      <Switch size="sm" checked={binding.remoteApproval} disabled={busy}
        ariaLabel={label + " · " + binding.instanceId + " · " + binding.chatId}
        onChange={() => void run(() => setChannelRemoteApproval(binding.id, !binding.remoteApproval))} />
    </span>;
  }
  function preset(channel: PresetScope["channel"], instanceId: string, bindingId?: string) {
    return <Button size="xs" variant="ghost" disabled={busy || !instanceId}
      onClick={() => open({type: "preset", scope: {channel, instanceId, ...(bindingId && {bindingId})}})}>
      {t(bindingId ? "channelsPage.current" : "channelsPage.defaults")}
    </Button>;
  }
  const blank = data?.wecom.find(({ robot, status }) => robot.isDefault && !robot.config.botId && status && !status.hasSecret);
  return <SettingsPageLayout miniTitle="Mira Pi Channel" title={t("channelsPage.title")}
    slot={<Button size="sm" variant="ghost" disabled={loading} onClick={() => void refresh()}>
      <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />{t("channelsPage.refresh")}
    </Button>}>
    <div className="w-full max-w-4xl divide-y divide-border">
      {data?.failed && <p role="alert" className="py-3 text-sm text-danger-text">{t("channelsPage.loadFailed")}</p>}
      <Section title={t("channelsPage.weixin")} hint={t("channelsPage.wxHint")}
        icon={<div className="rounded-ui-panel bg-success/10 p-2.5 text-success"><MessagesSquare className="size-6" /></div>}
        action={<Button size="sm" variant="outline" onClick={() => open({ type: "scan" })} disabled={!data?.canBind || busy}>
          <QrCode className="size-4" />{t("channelsPage.scan")}
        </Button>}>
        {data?.weixin.map(item => {
          const bot = item.botId;
          const link = data.bindings.find(b => b.channel === "weixin" && b.instanceId === bot && b.audience === "owner");
          return <div key={bot} className="flex flex-wrap items-center gap-2 pt-5 pb-2">
            <div className="min-w-44 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="max-w-56 truncate text-sm font-medium" title={bot}>{bot}</span>
                <Status state={item.status} error={item.lastError} />
              </div>
              <p className="mt-1 truncate text-xs text-text-secondary">{item.threadId ? title(item.threadId) : t("channelsPage.unbound")}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {item.status !== "expired" && <>
                {link && remoteApproval(link)}
                {preset("weixin", bot)}
                {link && preset("weixin", bot, link.id)}
                <Button variant="ghost" size="sm" disabled={busy || !data.canBind}
                  onClick={() => open({ type: "binding", target: { channel: "weixin", peer: item, threadId: item.threadId } })}>
                  {t(item.threadId ? "channelsPage.change" : "channelsPage.bind")}
                </Button>
                {control(item.status, !!item.threadId, () => startWeixin(bot), () => stopWeixin(bot))}
              </>}
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => open({ type: "scan", replace: bot })}>
                {t("channelsPage.rescan")}
              </Button>
              <IconButton ariaLabel={t("channelsPage.unlink")} disabled={busy}
                onClick={() => remove(bot, "unlinkHint", () => unlinkWeixin(bot))}><Unlink2 className="size-4" /></IconButton>
            </div>
          </div>;
        })}
      </Section>

      <Section title={t("channelsPage.wecom")} hint={t("channelsPage.wcHint")}
        icon={<div className="rounded-ui-panel bg-primary/10 p-2.5 text-primary"><Bot className="size-6" /></div>}
        action={<Button size="sm" variant="outline" disabled={!data?.canConfigure || busy}
          onClick={() => open({ type: "robot", robot: blank?.robot })}>
          <Plus className="size-4" />{t("channelsPage.add")}
        </Button>}>
        {data?.canConfigure && !data.instances.length &&
          <Button variant="ghost" size="sm" onClick={() => open({ type: "webhook", target: {} })}>{t("channelsPage.webhook")}</Button>}
        {data?.instances.map(instance => {
          const hooks = instance.capabilities?.filter(c => c.type === "wecom.webhook_robot") ?? [];
          return <div key={instance.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            {(data.instances.length > 1 || !instance.enabled) && <span>{instance.name}</span>}
            {!instance.enabled && <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void run(() => updateIntegrationInstance(instance.id, { enabled: true }))}>
              {t("channelsPage.enableInstance")}
            </Button>}
            {(hooks.length ? hooks : [undefined]).map(hook =>
              <Button key={hook?.id ?? "new"} variant="ghost" size="sm" disabled={busy || !instance.enabled}
                onClick={() => open({ type: "webhook", target: { instanceId: instance.id, hook } })}>
                {t("channelsPage.webhook")}{hooks.length > 1 && " · " + hook?.name}
              </Button>)}
          </div>;
        })}
        {data?.wecom.map(row => {
          if (row === blank) return null;
          const { instance, robot, status } = row;
          const bot = String(robot.config.botId ?? "");
          const attached = data.bindings.filter(b => b.channel === "wecom" && b.instanceId === bot);
          const state = !instance.enabled || !robot.enabled ? "disabled" :
            !status ? "unknown" : !bot || !status.hasSecret ? "incomplete" : status.status;
          return <div key={robot.id} className="space-y-2 pt-5 pb-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-44 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="max-w-56 truncate text-sm font-medium">{robot.name || bot || t("channelsPage.wecom")}</span>
                  <Status state={state} error={status?.lastError} />
                </div>
                <p className="mt-1 truncate text-xs text-text-secondary">
                  {!instance.enabled ? t("channelsPage.instanceOff") : [data.instances.length > 1 && instance.name, bot].filter(Boolean).join(" · ")}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {preset("wecom", bot)}
                <Button variant="ghost" size="sm" disabled={busy}
                  onClick={() => open({type:"office",robot})}>{t("channelsPage.office.title")}</Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => open({ type: "robot", robot, hasSecret: status?.hasSecret })}>
                  {t("channelsPage.configureShort")}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy || !bot || !data.canBind}
                  onClick={() => open({ type: "binding", target: { channel: "wecom", botId: bot } })}>
                  {t("channelsPage.addPeer")}
                </Button>
                {control(state, !!status?.enabled, () => startIntegrationCapability(robot.id), () => stopIntegrationCapability(robot.id))}
              </div>
            </div>
            {attached.map(b => <div key={b.id} className="flex items-center gap-2 text-xs">
              <Badge size="sm">{t("channelsPage." + b.audience)}</Badge>
              <span className="min-w-0 flex-1 truncate">{b.chatId} · {title(b.threadId)}</span>
              {remoteApproval(b)}
              {b.audience === "owner" && preset("wecom", bot, b.id)}
              {b.kind === "direct" && <Button variant="ghost" size="xs" disabled={busy}
                onClick={() => open({ type: "binding", target: { channel: "wecom", botId: bot, binding: b } })}>
                {t("channelsPage.change")}
              </Button>}
              <IconButton ariaLabel={t("channelsPage.unlink")} disabled={busy}
                onClick={() => remove(b.chatId, b.kind === "group" ? "groupHint" : "unbindHint", () => unbindChannel(b.id))}>
                <Unlink2 className="size-3.5" />
              </IconButton>
            </div>)}
          </div>;
        })}
      </Section>
      <div className="flex flex-wrap items-center justify-between gap-4 py-4 text-xs text-text-secondary">
        <span>{t("channelsPage.commands")}</span>
      </div>
    </div>
    {dialog?.type === "webhook" && <WecomWebhook target={dialog.target} onClose={close} />}
    {dialog?.type === "office" && <OfficeDialog robot={dialog.robot} onClose={close} />}
    {dialog?.type === "preset" && <PresetDialog scope={dialog.scope} onClose={close} />}
    {dialog?.type === "scan" && <WeixinScan replace={dialog.replace} onClose={close} onConfirmed={confirmed} />}
    {dialog?.type === "binding" && <ChatBinding target={dialog.target} bindings={data?.bindings ?? []} onClose={close} onSaved={close} />}
    {dialog?.type === "robot" && <WecomRobot robot={dialog.robot} hasSecret={dialog.hasSecret}
      instances={data?.instances ?? []} onClose={close} onSaved={close} />}
  </SettingsPageLayout>;
}
