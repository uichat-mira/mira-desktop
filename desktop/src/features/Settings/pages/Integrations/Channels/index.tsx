import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { WecomWebhook, type WebhookTarget } from "./WecomWebhook";
import { Plus, QrCode, RefreshCw, Unlink2 } from "lucide-react";
import { Button, IconButton } from "@/shared/ui/Button";
import Badge from "@/shared/ui/Badge";
import { Modal } from "@/shared/ui/Modal";
import { message } from "@/shared/ui/Message";
import {
  updateIntegrationInstance, startIntegrationCapability, stopIntegrationCapability, type IntegrationCapabilityRecord,
} from "@/shared/api/integrations";
import { startWeixin, stopWeixin, unlinkWeixin, type WeixinPeer } from "@/shared/api/weixin";
import { ChannelSidebar } from "./ChannelSidebar";
import { FeishuRobot } from "./FeishuRobot";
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
  | { type: "robot" | "feishu"; robot?: IntegrationCapabilityRecord; hasSecret?: boolean }
  | { type: "binding"; target: BindingTarget };

function Status({ state, error }: { state: string; error?: string | null }) {
  const { t } = useTranslation();
  return <>
    <Badge size="sm" variant={state === "connected" ? "success" : error || state === "error" || state === "expired" ? "danger" : "muted"}>
      {t("channelsPage.status." + state)}
    </Badge>
    {error && <span className="break-all text-xs text-danger-text">{t("channelsPage.errors." + error, { defaultValue: t("channelsPage.actionFailed") })}</span>}
  </>;
}

export default function ChannelSettings() {
  const { t } = useTranslation();
  const { data, loading, refresh } = useChannels();
  const [channel, select] = useState<ChannelBinding["channel"]>("weixin");
  const [dialog, open] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState<string>();
  async function connect(id: string) {
    setConnecting(id);
    try {
      await startIntegrationCapability(id);
    } finally {
      setConnecting(undefined);
    }
  }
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
  const feishu = channel === "feishu";
  const bots = feishu ? data?.feishu : data?.wecom;
  const instances = bots?.instances ?? [];
  const blank = !feishu && bots?.rows.find(({ robot, status }) =>
    robot.isDefault && !robot.config.botId && status && !status.hasSecret);
  const failed = data?.failed || (channel === "weixin" ? data?.weixinFailed : bots?.failed || data?.discoveryFailed);
  const ready = data && !loading && !failed;
  const count = (key: "wecom" | "feishu") => data?.pending.filter(p => p.channel === key).length ?? 0;
  const rows = bots?.rows.filter(row => row !== blank) ?? [];

  return <SettingsPageLayout miniTitle="Mira Pi Channel" title={t("channelsPage.title")}
    scrollBody={false} contentClassName="pt-6 !pb-0 !pr-0"
    slot={<Button size="sm" variant="ghost" disabled={loading || busy} onClick={() => void refresh()}>
      <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />{t("channelsPage.refresh")}
    </Button>}>
    <div className="grid h-full min-h-0 grid-cols-[clamp(176px,22%,260px)_minmax(0,1fr)] overflow-hidden">
      <ChannelSidebar selected={channel} onSelect={select}
        counts={{ weixin: data?.weixin.length ?? 0, wecom: data?.wecom.rows.filter(r => !r.robot.isDefault || !!r.robot.config.botId || r.status?.hasSecret).length ?? 0, feishu: data?.feishu.rows.length ?? 0 }}
        pending={{ weixin: 0, wecom: count("wecom"), feishu: count("feishu") }} />
      <main key={channel} className="stable-scrollbar min-h-0 min-w-0 overflow-y-auto px-5 pb-6 xl:px-7">
        <header className="flex flex-wrap items-center gap-3 border-b border-border pb-4 pt-1">
          <div className="min-w-40 flex-1">
            <h2 className="text-base font-semibold text-text-primary">{t("channelsPage." + channel)}</h2>
            <p className="mt-1 text-sm text-text-secondary">
              {t(channel === "weixin" ? "channelsPage.wxHint" : feishu ? "channelsPage.fsHint" : "channelsPage.wcHint")}
            </p>
          </div>
          {channel === "weixin" ?
            <Button size="sm" onClick={() => open({ type: "scan" })} disabled={!data?.canBind || busy}>
              <QrCode className="size-4" />{t("channelsPage.scan")}
            </Button> :
            <Button size="sm" disabled={!bots?.canConfigure || busy}
              onClick={() => open(feishu ? { type: "feishu" } : { type: "robot", robot: blank ? blank.robot : undefined })}>
              <Plus className="size-4" />{t(feishu ? "channelsPage.addFeishu" : "channelsPage.add")}
            </Button>}
        </header>
        {failed && <p role="alert" className="py-3 text-sm text-danger-text">{t("channelsPage.loadFailed")}</p>}
        {channel === "weixin" ? <div className="divide-y divide-border">
          {ready && !data.weixin.length && <p className="py-6 text-sm text-text-secondary">{t("channelsPage.scanEmpty")}</p>}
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
        </div> : <>
          {ready && !rows.length && (feishu ?
            <ol className="space-y-4 py-5">
              {["appCredentials", "fsEvents", "fsFirst"].map((step, i) =>
                <li key={step} className="flex items-start gap-3 text-sm leading-6 text-text-secondary">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-secondary text-xs font-medium text-text-primary">{i + 1}</span>
                  {t("channelsPage." + step)}
                </li>)}
            </ol> : <p className="py-5 text-sm text-text-secondary">{t("channelsPage.credentials")}</p>)}
          {instances.filter(i => !i.enabled).map(instance =>
            <div key={instance.id} className="flex items-center gap-3 py-3 text-sm">
              {instance.name}
              <Button size="sm" variant="outline" disabled={busy}
                onClick={() => void run(() => updateIntegrationInstance(instance.id, { enabled: true }))}>
                {t("channelsPage.enableInstance")}
              </Button>
            </div>)}
          <div className="divide-y divide-border">
            {rows.map(({ instance, robot, status, office }) => {
              const bot = String((feishu ? robot.config.appId : robot.config.botId) ?? "").trim();
              const attached = data!.bindings.filter(b => b.channel === channel && b.instanceId === bot);
              const waiting = data!.pending.filter(p => p.channel === channel && p.instanceId === bot &&
                !attached.some(b => b.kind === "direct" && b.senderId === p.senderId));
              const state = connecting === robot.id ? "connecting" : !instance.enabled || !robot.enabled ? "disabled" :
                !status ? "unknown" : !bot || !status.hasSecret ? "incomplete" : status.status;
              return <section key={robot.id} className="space-y-3 py-5" aria-label={robot.name || bot}>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-40 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="max-w-60 truncate text-sm font-semibold" title={robot.name}>{robot.name || bot}</h3>
                      <Status state={state} error={connecting === robot.id ? null : status?.lastError} />
                    </div>
                    <p className="mt-1 select-text break-all font-mono text-xs text-text-secondary">
                      {[instances.length > 1 && instance.name, feishu && robot.config.domain === "lark" && "Lark", bot].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <Button variant="ghost" size="sm" disabled={busy}
                    onClick={() => open({ type: feishu ? "feishu" : "robot", robot, hasSecret: status?.hasSecret })}>
                    {t("channelsPage.configureShort")}
                  </Button>
                  {control(state, !!status?.enabled, () => connect(robot.id), () => stopIntegrationCapability(robot.id))}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {preset(channel, bot)}
                  {!feishu && <>
                    <Button variant="ghost" size="xs" disabled={busy}
                      onClick={() => open({ type: "office", robot })}>{t("channelsPage.office.title")}</Button>
                    {office && <span className="text-text-secondary">{t("channelsPage.officeState." +
                      (office.state === "ready" || office.state === "disabled" || office.state === "checking" ? office.state : "error"))}</span>}
                  </>}
                  <Button variant="ghost" size="xs" disabled={busy || !bot || !data?.canBind}
                    onClick={() => open({ type: "binding", target: { channel, botId: bot } })}>
                    {t("channelsPage.addPeer")}
                  </Button>
                </div>
                {state === "connected" && !waiting.length && !attached.length && <p className="text-xs leading-5 text-text-secondary">
                  {t("channelsPage.firstMessage")}
                </p>}
                {waiting.map(peer => <div key={peer.senderId} className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge size="sm" variant="primary">{t("channelsPage.awaiting")}</Badge>
                  <span className="min-w-24 flex-1 select-text break-all font-mono">{peer.senderId}</span>
                  <time className="text-text-secondary">{new Date(peer.receivedAt).toLocaleTimeString()}</time>
                  <Button size="xs" variant="outline" disabled={busy || !data?.canBind}
                    onClick={() => open({ type: "binding", target: { channel, botId: bot, senderId: peer.senderId } })}>
                    {t("channelsPage.authorize")}
                  </Button>
                </div>)}
                {attached.map(b => <div key={b.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge size="sm">{t("channelsPage." + b.audience)}</Badge>
                  <span className="min-w-36 flex-1 truncate" title={[b.chatId, b.topicId, title(b.threadId)].filter(Boolean).join(" · ")}>
                    {title(b.threadId)} · {b.chatId}{b.topicId && " · " + b.topicId}
                  </span>
                  {remoteApproval(b)}
                  {b.audience === "owner" && preset(channel, bot, b.id)}
                  {b.kind === "direct" && <Button variant="ghost" size="xs" disabled={busy}
                    onClick={() => open({ type: "binding", target: { channel, botId: bot, binding: b } })}>
                    {t("channelsPage.change")}
                  </Button>}
                  <IconButton ariaLabel={t("channelsPage.unlink")} disabled={busy}
                    onClick={() => remove(b.chatId, b.kind === "group" ? "groupHint" : "unbindHint", () => unbindChannel(b.id))}>
                    <Unlink2 className="size-3.5" />
                  </IconButton>
                </div>)}
              </section>;
            })}
          </div>
          {feishu && !!rows.length && <details className="border-t border-border py-3 text-xs leading-5 text-text-secondary">
            <summary className="cursor-pointer text-text-primary">{t("channelsPage.fsSetup")}</summary>
            <p className="mt-2 select-text">{t("channelsPage.fsEvents")}</p>
            <p>{t("channelsPage.fsFirst")}</p>
          </details>}
          {!feishu && data?.wecom.canConfigure && <div className="flex flex-wrap items-center gap-2 border-t border-border py-3">
            {!instances.length && <Button variant="ghost" size="sm" onClick={() => open({ type: "webhook", target: {} })}>
              {t("channelsPage.webhook")}
            </Button>}
            {instances.map(instance => {
              const hooks = instance.capabilities?.filter(c => c.type === "wecom.webhook_robot") ?? [];
              return (hooks.length ? hooks : [undefined]).map(hook =>
                <Button key={hook?.id ?? instance.id} variant="ghost" size="sm" disabled={busy || !instance.enabled}
                  onClick={() => open({ type: "webhook", target: { instanceId: instance.id, hook } })}>
                  {[t("channelsPage.webhook"), instances.length > 1 && instance.name, hooks.length > 1 && hook?.name].filter(Boolean).join(" · ")}
                </Button>);
            })}
            <span className="text-xs text-text-secondary">{t("channelsPage.webhookHint")}</span>
          </div>}
        </>}
        {(channel === "weixin" ? data?.weixin.length : rows.length) ? <p className="border-t border-border py-4 text-xs text-text-secondary">
          {t("channelsPage.commands")}
        </p> : null}
      </main>
    </div>
    {dialog?.type === "webhook" && <WecomWebhook target={dialog.target} onClose={close} />}
    {dialog?.type === "office" && <OfficeDialog robot={dialog.robot} onClose={close} />}
    {dialog?.type === "preset" && <PresetDialog scope={dialog.scope} onClose={close} />}
    {dialog?.type === "scan" && <WeixinScan replace={dialog.replace} onClose={close} onConfirmed={confirmed} />}
    {dialog?.type === "binding" && <ChatBinding target={dialog.target} bindings={data?.bindings ?? []} onClose={close} onSaved={close} />}
    {dialog?.type === "robot" && <WecomRobot robot={dialog.robot} hasSecret={dialog.hasSecret}
      instances={data?.wecom.instances ?? []} onClose={close} onSaved={close} />}
    {dialog?.type === "feishu" && <FeishuRobot robot={dialog.robot} hasSecret={dialog.hasSecret}
      instances={data?.feishu.instances ?? []} onClose={close} onSaved={(id, start) => {
        open(undefined);
        if (start) void run(() => connect(id));
        else void refresh();
      }} />}
  </SettingsPageLayout>;
}
