import { ChevronRight, MessagesSquare, Unlink2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "@/shared/ui/Button";
import Badge from "@/shared/ui/Badge";
import Drawer from "@/shared/ui/Drawer";
import Switch from "@/shared/ui/Switch";
import {
  updateIntegrationInstance, stopIntegrationCapability, type IntegrationCapabilityRecord,
} from "@/shared/api/integrations";
import { startWeixin, stopWeixin, unlinkWeixin, type WeixinStatus } from "@/shared/api/weixin";
import {
  setChannelRemoteApproval, unbindChannel, type BotChannel, type ChannelBinding, type PresetScope,
} from "@/shared/api/pi-channel";
import { useChannels, running } from "./useChannels";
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
  | { type: "binding"; target: BindingTarget }
  | { type: "help" };

const feishuOfficeStates = new Set([
  "ready", "disabled", "checking", "missing", "version", "unauthorized", "unconfigured", "mismatch", "denied", "unavailable",
]);

export function ChannelDetailDrawer({ selection, data, busy, onClose, onOpenDialog, onRun, onRemove, onConnect }: {
  selection: DetailSelection | undefined;
  data: ChannelsData | undefined;
  busy: boolean;
  onClose: () => void;
  onOpenDialog: (dialog: ChannelDialog) => void;
  onRun: (action: () => Promise<unknown>) => void;
  onRemove: (label: string, kind: "unlinkHint" | "unbindHint" | "groupHint", action: () => Promise<unknown>) => void;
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
    return <span className="inline-flex items-center gap-1.5 text-xs text-text-secondary"
      title={t("channelsPage.remoteApprovalHint")}>
      {label}
      <Switch size="sm" checked={binding.remoteApproval} disabled={busy}
        ariaLabel={label + " · " + binding.instanceId + " · " + binding.chatId}
        onChange={() => onRun(() => setChannelRemoteApproval(binding.id, !binding.remoteApproval))} />
    </span>;
  }

  function control(state: string, enabled: boolean, start: () => void, stop: () => Promise<unknown>) {
    const live = running(state);
    return <Button variant="outline" size="sm" disabled={busy || state === "stopping" || (!live && !enabled)}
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

  if (selection.type === "weixin") {
    const item: WeixinStatus | undefined = data.weixin.find(entry => entry.botId === selection.botId);
    const bot = selection.botId;
    const link = data.bindings.find(b => b.channel === "weixin" && b.instanceId === bot && b.audience === "owner");
    const open = !!item;
    return <Drawer open={open} onClose={onClose} width={440} closeLabel={t("common.actions.close")}
      header={item ? <div className="flex items-center gap-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary text-icon-secondary">
          <MessagesSquare className="size-4" />
        </span>
        <div className="min-w-0">
          <div className="truncate font-mono text-sm font-semibold text-text-primary">{bot}</div>
          <div className="text-xs text-text-secondary">{t("channelsPage.status." + item.status)}</div>
        </div>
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
        {item.lastError && <p className="text-xs text-danger-text">
          {t("channelsPage.errors." + item.lastError, { defaultValue: t("channelsPage.actionFailed") })}
        </p>}
        <section>
          <div className="mb-1 text-xs font-medium text-text-tertiary">{t("channelsPage.bindingsLabel")}</div>
          <div className="flex flex-wrap items-center gap-2 py-1 text-sm">
            <span className="min-w-0 flex-1 truncate text-text-primary" title={item.threadId ? threadTitle(item.threadId) : undefined}>
              {item.threadId ? threadTitle(item.threadId) : t("channelsPage.unboundShort")}
            </span>
            {link && remoteApproval(link)}
            <Button variant="ghost" size="xs" disabled={busy || !data.canBind}
              onClick={() => onOpenDialog({ type: "binding", target: { channel: "weixin", peer: item, threadId: item.threadId } })}>
              {t(item.threadId ? "channelsPage.change" : "channelsPage.bind")}
            </Button>
          </div>
        </section>
        <section>
          <div className="mb-1 text-xs font-medium text-text-tertiary">{t("channelsPage.manage")}</div>
          {manageRow("defaults", t("channelsPage.defaults"), () => onOpenDialog({ type: "preset", scope: { channel: "weixin", instanceId: bot } }))}
          {link && manageRow("current", t("channelsPage.current"), () => onOpenDialog({ type: "preset", scope: { channel: "weixin", instanceId: bot, bindingId: link.id } }))}
          {manageRow("rescan", t("channelsPage.rescan"), () => onOpenDialog({ type: "scan", replace: bot }))}
        </section>
        <p className="text-xs text-text-tertiary">{t("channelsPage.commands")}</p>
      </div> : null}
    </Drawer>;
  }

  const { channel } = selection;
  const feishu = channel === "feishu";
  const bots = feishu ? data.feishu : data.wecom;
  const row = bots.rows.find(r => r.robot.id === selection.robotId);
  const open = !!row;
  if (!row) return <Drawer open={false} onClose={onClose}>{null}</Drawer>;

  const { instance, robot, status, office } = row;
  const botId = String((feishu ? robot.config.appId : robot.config.botId) ?? "").trim();
  const state = !instance.enabled || !robot.enabled ? "disabled" :
    !status ? "unknown" : !botId || !status.hasSecret ? "incomplete" : status.status;
  const attached = data.bindings.filter(b => b.channel === channel && b.instanceId === botId);
  const waiting = data.pending.filter(p => p.channel === channel && p.instanceId === botId &&
    !attached.some(b => b.kind === "direct" && b.senderId === p.senderId));
  const instances = bots.instances;
  const hooks = instance.capabilities?.filter(c => c.type === "wecom.webhook_robot") ?? [];
  const officeLabel = t(feishu ? "channelsPage.feishuOffice.title" : "channelsPage.office.title");
  const officeMeta = !office ? undefined : feishu
    ? t("channelsPage.feishuOfficeState." + (feishuOfficeStates.has(office.state) ? office.state : "unavailable"))
    : t("channelsPage.officeState." + (office.state === "ready" || office.state === "disabled" || office.state === "checking" ? office.state : "error"));

  return <Drawer open={open} onClose={onClose} width={440} closeLabel={t("common.actions.close")}
    header={<div className="flex items-center gap-2.5">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary text-sm font-medium text-text-secondary">
        {(robot.name || botId).slice(0, 1).toUpperCase()}
      </span>
      <div className="min-w-0">
        <div className="truncate text-sm font-semibold text-text-primary">{robot.name || botId}</div>
        <div className="truncate font-mono text-xs text-text-secondary">
          {botId}{robot.config.domain === "lark" ? " · Lark" : ""}
        </div>
      </div>
    </div>}
    footer={<div className="flex w-full items-center gap-2">
      {control(state, !!status?.enabled, () => onConnect(robot.id), () => stopIntegrationCapability(robot.id))}
    </div>}>
    <div className="space-y-5">
      {status?.lastError && <p className="break-all text-xs text-danger-text">
        {t("channelsPage.errors." + status.lastError, { defaultValue: t("channelsPage.actionFailed") })}
      </p>}

      {!instance.enabled && <div className="flex items-center justify-between gap-2 text-xs text-text-secondary">
        <span>{t("channelsPage.instanceOff")}</span>
        <Button size="sm" variant="outline" disabled={busy}
          onClick={() => onRun(() => updateIntegrationInstance(instance.id, { enabled: true }))}>
          {t("channelsPage.enableInstance")}
        </Button>
      </div>}

      {waiting.length > 0 && <section>
        <div className="mb-1 text-xs font-medium text-text-tertiary">{t("channelsPage.awaiting")}</div>
        <div className="divide-y divide-border">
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
        <div className="mb-1 flex items-center justify-between text-xs font-medium text-text-tertiary">
          <span>{t("channelsPage.bindingsLabel")}</span>
          <Button variant="ghost" size="xs" disabled={busy || !botId || !data.canBind}
            onClick={() => onOpenDialog({ type: "binding", target: { channel, botId } })}>
            {t("channelsPage.addPeer")}
          </Button>
        </div>
        {attached.length > 0 ? <div className="divide-y divide-border">
          {attached.map(b => <div key={b.id} className="py-2.5 text-xs">
            <div className="flex items-center gap-2">
              <Badge size="sm">{t("channelsPage." + b.audience)}</Badge>
              <span className="min-w-0 flex-1 truncate text-sm text-text-primary" title={[b.chatId, b.topicId, threadTitle(b.threadId)].filter(Boolean).join(" · ")}>
                {threadTitle(b.threadId)}
              </span>
              <IconButton ariaLabel={t("channelsPage.unlink")} disabled={busy} size="xs"
                onClick={() => onRemove(b.chatId, b.kind === "group" ? "groupHint" : "unbindHint", () => unbindChannel(b.id))}>
                <Unlink2 className="size-3.5" />
              </IconButton>
            </div>
            {b.kind === "direct" && <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <span>{remoteApproval(b)}</span>
              <div className="inline-flex items-center gap-1">
                {b.audience === "owner" && <Button size="xs" variant="ghost" disabled={busy || !botId}
                  onClick={() => onOpenDialog({ type: "preset", scope: { channel, instanceId: botId, bindingId: b.id } })}>
                  {t("channelsPage.current")}
                </Button>}
                <Button variant="ghost" size="xs" disabled={busy}
                  onClick={() => onOpenDialog({ type: "binding", target: { channel, botId, binding: b } })}>
                  {t("channelsPage.change")}
                </Button>
              </div>
            </div>}
          </div>)}
        </div> : <p className="text-xs leading-5 text-text-secondary">
          {state === "connected" ? t("channelsPage.firstMessage") : t("channelsPage.unbound")}
        </p>}
      </section>

      <section>
        <div className="mb-1 text-xs font-medium text-text-tertiary">{t("channelsPage.manage")}</div>
        {manageRow("config", t("channelsPage.configureShort"), () =>
          onOpenDialog({ type: feishu ? "feishu" : "robot", robot, hasSecret: status?.hasSecret }))}
        {manageRow("defaults", t("channelsPage.defaults"), () =>
          onOpenDialog({ type: "preset", scope: { channel, instanceId: botId } }))}
        {manageRow("office", officeLabel, () =>
          onOpenDialog({ type: feishu ? "feishuOffice" : "office", robot }), { meta: officeMeta, testId: "office-entry" })}
        {!feishu && (instances.length || botId) && <>
          {(hooks.length ? hooks : [undefined]).map((hook, i) => {
            const label = [t("channelsPage.webhook"), instances.length > 1 && instance.name, hooks.length > 1 && hook?.name]
              .filter(Boolean).join(" · ");
            return manageRow("hook-" + (hook?.id ?? i), label, () =>
              onOpenDialog({ type: "webhook", target: { instanceId: instance.id, ...(hook && { hook }) } }),
              { disabled: !instance.enabled });
          })}
        </>}
      </section>
      <p className="text-xs text-text-tertiary">{t("channelsPage.commands")}</p>
    </div>
  </Drawer>;
}
