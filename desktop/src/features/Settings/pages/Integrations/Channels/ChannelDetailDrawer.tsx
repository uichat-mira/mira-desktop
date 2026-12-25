import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import Badge from "@/shared/ui/Badge";
import Drawer from "@/shared/ui/Drawer";
import Switch from "@/shared/ui/Switch";
import {
  updateIntegrationInstance, stopIntegrationCapability, deleteIntegrationCapability,
  type IntegrationCapabilityRecord,
} from "@/shared/api/integrations";
import { startWeixin, stopWeixin, unlinkWeixin, type WeixinStatus } from "@/shared/api/weixin";
import {
  setChannelRemoteApproval, unbindChannel, type BotChannel, type ChannelBinding, type PresetScope,
} from "@/shared/api/pi-channel";
import { useChannels, running } from "./useChannels";
import { botDisplayState, repairAction, statusDotClass } from "./channel-state";
import { ChannelBrandIcon } from "./ChannelBrandIcon";
import type { WebhookTarget } from "./WecomWebhook";
import type { BindingTarget } from "./ChatBinding";

export type ChannelsData = NonNullable<ReturnType<typeof useChannels>["data"]>;

export type DetailSelection =
  | { type: "bot"; channel: BotChannel; robotId: string }
  | { type: "weixin"; botId: string };

export type ChannelDialog =
  | { type: "office"; robot: IntegrationCapabilityRecord }
  | { type: "feishuOffice"; robot: IntegrationCapabilityRecord }
  | { type: "webhook"; target: WebhookTarget }
  | { type: "preset"; scope: PresetScope }
  | { type: "scan"; replace?: string }
  | { type: "robot" | "feishu"; robot?: IntegrationCapabilityRecord; hasSecret?: boolean }
  | { type: "qq"; robot?: IntegrationCapabilityRecord; hasSecret?: boolean }
  | { type: "binding"; target: BindingTarget }
  | { type: "help" };

const feishuOfficeStates = new Set([
  "ready", "disabled", "checking", "missing", "version", "unauthorized", "unconfigured", "mismatch", "denied", "unavailable",
]);

const connectionKeys = new Set([
  "connected", "connecting", "reconnecting", "error", "disabled", "incomplete", "unknown", "offline", "expired",
]);

function connectionKey(state: string) {
  if (state === "idle" || state === "stopped" || state === "stopping") return "offline";
  return connectionKeys.has(state) ? state : "unknown";
}

export function ChannelDetailDrawer({ selection, data, busy, onClose, onOpenDialog, onRun, onRemove, onConnect }: {
  selection: DetailSelection | undefined;
  data: ChannelsData | undefined;
  busy: boolean;
  onClose: () => void;
  onOpenDialog: (dialog: ChannelDialog) => void;
  onRun: (action: () => Promise<unknown>) => void;
  onRemove: (label: string, kind: "unlinkHint" | "unbindHint" | "groupHint" | "removeBotHint", action: () => Promise<unknown>) => void;
  onConnect: (id: string) => void;
}) {
  const { t } = useTranslation();
  if (!data || !selection) {
    return <Drawer open={false} onClose={onClose}>{null}</Drawer>;
  }

  function threadTitle(id: string) {
    return data!.titles.get(id) || t("channelsPage.threadRef", { id: id.slice(0, 8) });
  }

  function remoteApproval(binding: ChannelBinding) {
    if (binding.kind !== "direct" || binding.audience !== "owner") return null;
    const label = t("channelsPage.remoteApproval");
    return <span className="inline-flex items-center gap-2 text-xs text-text-secondary"
      title={t("channelsPage.remoteApprovalHint")}>
      {label}
      <Switch size="sm" checked={binding.remoteApproval} disabled={busy}
        ariaLabel={label + " · " + binding.instanceId + " · " + binding.chatId}
        onChange={() => onRun(() => setChannelRemoteApproval(binding.id, !binding.remoteApproval))} />
    </span>;
  }

  function control(state: string, enabled: boolean, start: () => void, stop: () => Promise<unknown>) {
    const live = running(state);
    return <Button variant={live ? "outline" : "primary"} size="sm"
      disabled={busy || state === "stopping" || (!live && !enabled)}
      onClick={() => (live ? onRun(stop) : start())}>
      {t(live ? "channelsPage.stop" : state === "error" ? "channelsPage.retry" : "channelsPage.start")}
    </Button>;
  }

  function manageRow(rowKey: string, label: string, action: () => void, options?: { meta?: string; disabled?: boolean; testId?: string }) {
    return <Button key={rowKey} variant="ghost" size="sm" aria-label={label}
      className="h-8 w-full justify-between font-normal" disabled={busy || options?.disabled}
      data-testid={options?.testId} onClick={action}>
      <span className="truncate">{label}</span>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-text-tertiary">
        {options?.meta}
        <ChevronRight className="size-3.5" />
      </span>
    </Button>;
  }

  function connectionRow(key: string) {
    const dot = statusDotClass(key === "offline" ? "stopped" : key === "incomplete" ? "idle" : key);
    return <div data-testid="channel-state" className="flex items-center gap-2 text-sm">
      <span className={`size-2 shrink-0 rounded-full ${dot}`} />
      <span className={key === "error" || key === "expired" ? "font-medium text-danger-text" : "font-medium text-text-primary"}>
        {t("channelsPage.connection." + key)}
      </span>
    </div>;
  }

  function repairAlert(code: string, label: string, action: () => void) {
    return <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-ui-control border border-border bg-surface-secondary/50 px-3 py-2 text-xs text-danger-text">
      <p className="min-w-0 flex-1">{label}</p>
      <Button size="xs" variant="outline" disabled={busy} onClick={action}>{code}</Button>
    </div>;
  }

  function sectionTitle(title: string, action?: ReactNode) {
    return <div className="mb-1.5 flex items-center justify-between gap-2">
      <h3 className="text-xs font-medium text-text-secondary">{title}</h3>
      {action}
    </div>;
  }

  if (selection.type === "weixin") {
    const item: WeixinStatus | undefined = data.weixin.find(entry => entry.botId === selection.botId);
    const bot = selection.botId;
    const link = data.bindings.find(b => b.channel === "weixin" && b.instanceId === bot && b.audience === "owner");
    const repair = repairAction("weixin", item?.lastError);
    return <Drawer open={!!item} onClose={onClose} width={440} closeLabel={t("common.actions.close")}
      header={item ? <div className="flex h-9 min-w-0 items-center gap-2 pr-1">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary">
          <ChannelBrandIcon channel="weixin" className="size-5" />
        </span>
        <span className="shrink-0 text-sm font-semibold text-text-primary">{t("channelsPage.weixin")}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-text-secondary" title={bot}>{bot}</span>
      </div> : null}
      footer={item ? <div className="flex w-full items-center gap-2">
        {item.status !== "expired" && control(item.status, !!item.threadId,
          () => onRun(() => startWeixin(bot)), () => stopWeixin(bot))}
        <Button variant="danger-ghost" size="sm" className="ml-auto" disabled={busy}
          onClick={() => onRemove(bot, "unlinkHint", () => unlinkWeixin(bot))}>
          {t("channelsPage.unlink")}
        </Button>
      </div> : null}>
      {item ? <div className="space-y-5">
        <div className="space-y-2.5">
          {connectionRow(connectionKey(item.status))}
          {item.lastError && repairAlert(
            t(repair === "rescan" ? "channelsPage.rescan" : "channelsPage.retryOnce"),
            t("channelsPage.errors." + item.lastError, { defaultValue: t("channelsPage.actionFailed") }),
            () => repair === "rescan" ? onOpenDialog({ type: "scan", replace: bot }) : onRun(() => startWeixin(bot)),
          )}
        </div>

        <section>
          {sectionTitle(t("channelsPage.bindingsLabel"))}
          {item.threadId ? <div className="rounded-ui-control border border-border px-3 py-2.5">
            <div className="flex items-center gap-2">
              <Badge size="sm">{t("channelsPage.owner")}</Badge>
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary"
                title={threadTitle(item.threadId)}>
                {threadTitle(item.threadId)}
              </span>
              {link && <Button size="xs" variant="ghost" disabled={busy || !data.canBind}
                onClick={() => onOpenDialog({ type: "preset", scope: { channel: "weixin", instanceId: bot, bindingId: link.id } })}>
                {t("channelsPage.bindingSettings")}
              </Button>}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
              {link ? remoteApproval(link) : <span />}
              <Button size="xs" variant="ghost" disabled={busy || !data.canBind}
                onClick={() => onOpenDialog({ type: "binding", target: { channel: "weixin", peer: item, threadId: item.threadId } })}>
                {t("channelsPage.rebind")}
              </Button>
            </div>
          </div> : <div className="flex items-center justify-between gap-2 rounded-ui-control border border-border px-3 py-2.5 text-xs">
            <span className="text-text-secondary">{t("channelsPage.unbound")}</span>
            <Button size="xs" variant="outline" disabled={busy || !data.canBind}
              onClick={() => onOpenDialog({ type: "binding", target: { channel: "weixin", peer: item } })}>
              {t("channelsPage.bind")}
            </Button>
          </div>}
        </section>

        <section>
          {sectionTitle(t("channelsPage.defaultsSection"))}
          {manageRow("defaults", t("channelsPage.defaults"), () => onOpenDialog({ type: "preset", scope: { channel: "weixin", instanceId: bot } }),
            { meta: t("channelsPage.defaultsMeta") })}
        </section>

        <section>
          {sectionTitle(t("channelsPage.configSection"))}
          {manageRow("rescan", t("channelsPage.rescan"), () => onOpenDialog({ type: "scan", replace: bot }),
            { meta: t("channelsPage.weixinScanMeta") })}
        </section>
      </div> : null}
    </Drawer>;
  }

  const { channel } = selection;
  const feishu = channel === "feishu";
  const qq = channel === "qq";
  const bots = qq ? data.qq : feishu ? data.feishu : data.wecom;
  const row = bots.rows.find(r => r.robot.id === selection.robotId);
  if (!row) return <Drawer open={false} onClose={onClose}>{null}</Drawer>;

  const { instance, robot, status, office } = row;
  const botId = String((feishu || qq ? robot.config.appId : robot.config.botId) ?? "").trim();
  const name = robot.name || botId;
  const state = botDisplayState({
    channel, instanceEnabled: instance.enabled, robot, status,
  });
  const connKey = connectionKey(state);
  const attached = data.bindings.filter(b => b.channel === channel && b.instanceId === botId);
  const waiting = data.pending.filter(p => p.channel === channel && p.instanceId === botId &&
    !attached.some(b => b.kind === "direct" && b.senderId === p.senderId));
  const instances = bots.instances;
  const hooks = instance.capabilities?.filter(c => c.type === "wecom.webhook_robot") ?? [];
  const hasSecret = status?.hasSecret ?? robot.hasSecret;
  const repair = repairAction(channel, status?.lastError);
  const officeLabel = t(feishu ? "channelsPage.feishuOffice.title" : "channelsPage.office.title");
  const officeMeta = !office ? undefined : feishu
    ? t("channelsPage.feishuOfficeState." + (feishuOfficeStates.has(office.state) ? office.state : "unavailable"))
    : t("channelsPage.officeState." + (office.state === "ready" || office.state === "disabled" || office.state === "checking" ? office.state : "error"));
  const credentialsMeta = t("channelsPage.credentialsMeta." + (feishu || qq ? "app" : "bot"));

  function bindingCard(b: ChannelBinding) {
    return <div key={b.id} className="rounded-ui-control border border-border px-3 py-2.5">
      <div className="flex items-center gap-2">
        <Badge size="sm">{t("channelsPage." + b.audience)}</Badge>
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary"
          title={[b.chatId, b.topicId, threadTitle(b.threadId)].filter(Boolean).join(" · ")}>
          {threadTitle(b.threadId)}
        </span>
        {b.audience === "owner" && b.kind === "direct" && <Button size="xs" variant="ghost" disabled={busy}
          onClick={() => onOpenDialog({ type: "preset", scope: { channel, instanceId: botId, bindingId: b.id } })}>
          {t("channelsPage.bindingSettings")}
        </Button>}
        <Button size="xs" variant="ghost" className="text-text-secondary" disabled={busy}
          onClick={() => onRemove(b.chatId, b.kind === "group" ? "groupHint" : "unbindHint", () => unbindChannel(b.id))}>
          {t("channelsPage.unlink")}
        </Button>
      </div>
      {b.kind === "direct" && <div className="mt-1.5 flex min-h-6 flex-wrap items-center justify-between gap-2">
        {remoteApproval(b) ?? <span />}
        <Button size="xs" variant="ghost" disabled={busy}
          onClick={() => onOpenDialog({ type: "binding", target: { channel, botId, binding: b } })}>
          {t("channelsPage.rebind")}
        </Button>
      </div>}
    </div>;
  }

  return <Drawer open onClose={onClose} width={440} closeLabel={t("common.actions.close")}
    header={<div className="flex h-9 min-w-0 items-center gap-2.5 pr-1">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary">
        <ChannelBrandIcon channel={channel} className="size-5" />
      </span>
      {name && name !== botId
        ? <div className="flex min-w-0 flex-1 items-baseline gap-2 whitespace-nowrap" title={[name, botId].join(" · ")}>
          <span className="max-w-[40%] shrink-0 truncate text-sm font-semibold text-text-primary">{name}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-text-secondary">{botId}{robot.config.domain === "lark" ? " · Lark" : ""}</span>
        </div>
        : <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary" title={botId}>{botId}</span>}
    </div>}
    footer={<div className="flex w-full items-center gap-2">
      {control(state, !!status?.enabled, () => onConnect(robot.id), () => stopIntegrationCapability(robot.id))}
      <Button variant="danger-ghost" size="sm" className="ml-auto" disabled={busy}
        onClick={() => onRemove(name, "removeBotHint", () => deleteIntegrationCapability(robot.id))}>
        {t("channelsPage.removeBot")}
      </Button>
    </div>}>
    <div className="space-y-5">
      <div className="space-y-2.5">
        {connectionRow(connKey)}
        {status?.lastError && repairAlert(
          t(repair === "config" ? "channelsPage.fixConfig" : "channelsPage.retryOnce"),
          t("channelsPage.errors." + status.lastError, { defaultValue: t("channelsPage.actionFailed") }),
          () => repair === "config"
            ? onOpenDialog({ type: feishu ? "feishu" : qq ? "qq" : "robot", robot, hasSecret })
            : onConnect(robot.id),
        )}
        {!instance.enabled && <div className="flex items-center justify-between gap-2 text-xs text-text-secondary">
          <span>{t("channelsPage.instanceOff")}</span>
          <Button size="sm" variant="outline" disabled={busy}
            onClick={() => onRun(() => updateIntegrationInstance(instance.id, { enabled: true }))}>
            {t("channelsPage.enableInstance")}
          </Button>
        </div>}
      </div>

      {waiting.length > 0 && <section>
        {sectionTitle(t("channelsPage.awaiting"))}
        <div className="divide-y divide-border rounded-ui-control border border-border px-3">
          {waiting.map(peer => <div key={peer.senderId} className="flex flex-wrap items-center gap-2 py-2 text-xs">
            <span className="min-w-24 flex-1 select-text break-all font-mono text-text-primary">{peer.senderId}</span>
            <time className="text-text-secondary">{new Date(peer.receivedAt).toLocaleTimeString()}</time>
            <Button size="xs" variant="outline" disabled={busy || !data.canBind}
              onClick={() => onOpenDialog({ type: "binding", target: { channel, botId, senderId: peer.senderId } })}>
              {t("channelsPage.authorize")}
            </Button>
          </div>)}
        </div>
      </section>}

      <section>
        {sectionTitle(t("channelsPage.bindingsLabel"),
          <Button variant="ghost" size="xs" disabled={busy || !botId || !data.canBind}
            onClick={() => onOpenDialog({ type: "binding", target: { channel, botId } })}>
            {t("channelsPage.addPeer")}
          </Button>)}
        {attached.length > 0 ? <div className="space-y-2">
          {attached.map(bindingCard)}
        </div> : <p className="rounded-ui-control border border-dashed border-border px-3 py-2.5 text-xs leading-5 text-text-secondary">
          {connKey === "connected" ? t("channelsPage.firstMessage") : t("channelsPage.unbound")}
        </p>}
      </section>

      <section>
        {sectionTitle(t("channelsPage.defaultsSection"))}
        {manageRow("defaults", t("channelsPage.defaults"), () =>
          onOpenDialog({ type: "preset", scope: { channel, instanceId: botId } }), { meta: t("channelsPage.defaultsMeta") })}
      </section>

      <section>
        {sectionTitle(t("channelsPage.configSection"))}
        <div>
          {manageRow("config", t("channelsPage.connectionConfig"), () =>
            onOpenDialog({ type: feishu ? "feishu" : qq ? "qq" : "robot", robot, hasSecret }), { meta: credentialsMeta })}
          {!qq && manageRow("office", officeLabel, () =>
            onOpenDialog({ type: feishu ? "feishuOffice" : "office", robot }), { meta: officeMeta, testId: "office-entry" })}
          {!feishu && !qq && (hooks.length ? hooks : [undefined]).map((hook, i) => {
            const label = [t("channelsPage.webhook"), instances.length > 1 && instance.name, hooks.length > 1 && hook?.name]
              .filter(Boolean).join(" · ");
            return manageRow("hook-" + (hook?.id ?? i), label, () =>
              onOpenDialog({ type: "webhook", target: { instanceId: instance.id, ...(hook && { hook }) } }),
              { disabled: !instance.enabled });
          })}
        </div>
      </section>
    </div>
  </Drawer>;
}
