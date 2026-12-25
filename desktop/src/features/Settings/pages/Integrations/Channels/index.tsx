import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, CircleHelp, Plus, QrCode, RefreshCw } from "lucide-react";
import { Button, IconButton } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";
import Skeleton from "@/shared/ui/Skeleton";
import Tooltip from "@/shared/ui/Tooltip";
import { message } from "@/shared/ui/Message";
import { updateIntegrationInstance, startIntegrationCapability } from "@/shared/api/integrations";
import type { WeixinPeer } from "@/shared/api/weixin";
import { ChannelSidebar } from "./ChannelSidebar";
import { ChannelBrandIcon } from "./ChannelBrandIcon";
import { FeishuRobot } from "./FeishuRobot";
import { QQ_QUICK_CREATE_URL, QqRobot } from "./QqRobot";
import SettingsPageLayout from "../../../components/SettingsPageLayout";
import { ChatBinding } from "./ChatBinding";
import { WecomRobot } from "./WecomRobot";
import { WeixinScan } from "./WeixinScan";
import { WecomWebhook } from "./WecomWebhook";
import { OfficeDialog } from "./OfficeDialog";
import { FeishuOfficeDialog } from "./FeishuOfficeDialog";
import { PresetDialog } from "./PresetDialog";
import { useChannels } from "./useChannels";
import { botDisplayState, statusDotClass } from "./channel-state";
import { ChannelDetailDrawer, type ChannelDialog, type DetailSelection } from "./ChannelDetailDrawer";
import type { ChannelBinding } from "@/shared/api/pi-channel";


export default function ChannelSettings() {
  const { t } = useTranslation();
  const { data, loading, refresh } = useChannels();
  const [channel, select] = useState<ChannelBinding["channel"]>("weixin");
  const [dialog, setDialog] = useState<ChannelDialog>();
  const [detail, setDetail] = useState<DetailSelection>();
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState<string>();

  async function connect(id: string) {
    setConnecting(id);
    try {
      const status = await startIntegrationCapability(id);
      if (status.status === "error") {
        message.error(t("channelsPage.errors." + (status.lastError ?? "connect_failed"), {
          defaultValue: t("channelsPage.errors.connect_failed"),
        }));
      }
    } finally {
      setConnecting(undefined);
    }
  }
  const closeDialog = useCallback(() => {
    setDialog(undefined);
    void refresh();
  }, [refresh]);
  const confirmed = useCallback((peer: WeixinPeer) => {
    setDialog({ type: "binding", target: { channel: "weixin", peer } });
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
  function remove(label: string, kind: "unlinkHint" | "unbindHint" | "groupHint" | "removeBotHint", action: () => Promise<unknown>) {
    const removeBot = kind === "removeBotHint";
    Modal.confirm({
      title: t(removeBot ? "channelsPage.removeBot" : "channelsPage.unlink"), tone: "danger",
      description: t("channelsPage." + kind, { name: label }),
      confirmText: t(removeBot ? "channelsPage.removeBot" : "channelsPage.unlink"), onConfirm: () => run(action),
    });
  }
  function title(id: string) {
    return data?.titles.get(id) || t("channelsPage.threadRef", { id: id.slice(0, 8) });
  }

  function switchChannel(next: ChannelBinding["channel"]) {
    select(next);
    setDetail(undefined);
  }

  const feishu = channel === "feishu";
  const qq = channel === "qq";
  const bots = qq ? data?.qq : feishu ? data?.feishu : data?.wecom;
  const instances = bots?.instances ?? [];
  const blank = channel === "wecom" && bots?.rows.find(({ robot, status }) =>
    robot.isDefault && !robot.config.botId && status && !status.hasSecret);
  const failed = data?.failed || (channel === "weixin" ? data?.weixinFailed : bots?.failed || data?.discoveryFailed);
  const ready = !!data && !loading && !failed;
  const count = (key: "wecom" | "feishu" | "qq") => data?.pending.filter(p => p.channel === key).length ?? 0;
  const rows = bots?.rows.filter(row => row !== blank) ?? [];
  const orphanDisabled = instances.filter(i => !i.enabled && !rows.some(r => r.instance.id === i.id));

  return <SettingsPageLayout miniTitle="Mira Pi Channel" title={t("channelsPage.title")}
    scrollBody={false} contentClassName="pt-6 !pb-0 !pr-0"
    slot={<Button size="sm" variant="ghost" disabled={loading || busy} onClick={() => void refresh()}>
      <RefreshCw className={loading ? "size-4 animate-spin" : "size-4"} />{t("channelsPage.refresh")}
    </Button>}>
    <div className="grid h-full min-h-0 grid-cols-[clamp(176px,22%,260px)_minmax(0,1fr)] overflow-hidden">
      <ChannelSidebar selected={channel} onSelect={switchChannel}
        counts={{ weixin: data?.weixin.length ?? 0, wecom: data?.wecom.rows.filter(r => !r.robot.isDefault || !!r.robot.config.botId || r.status?.hasSecret).length ?? 0, feishu: data?.feishu.rows.length ?? 0, qq: data?.qq.rows.length ?? 0 }}
        pending={{ weixin: 0, wecom: count("wecom"), feishu: count("feishu"), qq: count("qq") }} />
      <main key={channel} className="stable-scrollbar min-h-0 min-w-0 overflow-y-auto px-5 pb-6 xl:px-7">
        <header className="flex items-center gap-1.5 border-b border-border pb-3 pt-1">
          <h2 className="text-base font-semibold text-text-primary">{t("channelsPage." + channel)}</h2>
          <IconButton size="xs" ariaLabel={t("channelsPage.setupHelp")} onClick={() => setDialog({ type: "help" })}>
            <CircleHelp className="size-4" />
          </IconButton>
          <div className="ml-auto">
            {channel === "weixin" ?
              <Button size="sm" onClick={() => setDialog({ type: "scan" })} disabled={!data?.canBind || busy}>
                <QrCode className="size-4" />{t("channelsPage.scan")}
              </Button> :
              <Button size="sm" disabled={!bots?.canConfigure || busy}
                onClick={() => setDialog(feishu ? { type: "feishu" } : qq ? { type: "qq" } : { type: "robot", robot: blank ? blank.robot : undefined })}>
                <Plus className="size-4" />{t(feishu ? "channelsPage.addFeishu" : qq ? "channelsPage.addQq" : "channelsPage.add")}
              </Button>}
          </div>
        </header>
        {failed && <p role="alert" className="py-3 text-sm text-danger-text">{t("channelsPage.loadFailed")}</p>}
        {loading && !data ? <div className="divide-y divide-border" aria-busy="true">
          {[0, 1, 2].map(i => <div key={i} className="flex items-center gap-3 py-3">
            <Skeleton width={32} height={32} />
            <Skeleton width="28%" height={14} />
            <Skeleton width="22%" height={12} className="ml-auto" />
          </div>)}
        </div> : channel === "weixin" ? <div className="divide-y divide-border">
          {ready && !data.weixin.length && <p className="py-8 text-sm text-text-secondary">{t("channelsPage.scanEmpty")}</p>}
          {data?.weixin.map(item => {
            const bot = item.botId;
            const error = item.lastError ? t("channelsPage.errors." + item.lastError, { defaultValue: t("channelsPage.actionFailed") }) : "";
            return <button key={bot} type="button" aria-label={bot}
              onClick={() => setDetail({ type: "weixin", botId: bot })}
              className="group flex w-full items-center gap-3 rounded-ui-control px-2 py-3 text-left hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary text-icon-secondary">
                <ChannelBrandIcon channel={channel} className="size-5" />
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-medium text-text-primary" title={bot}>{bot}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">
                {item.threadId ? title(item.threadId) : <span className="text-text-tertiary">{t("channelsPage.unboundShort")}</span>}
              </span>
              <Tooltip text={error} placement="left">
                <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs ${item.status === "error" || item.status === "expired" ? "text-danger-text" : item.status === "connected" ? "text-text-secondary" : "text-text-tertiary"}`}>
                  <span className={`size-1.5 rounded-full ${statusDotClass(item.status)}`} />
                  {item.status === "error" && error ? error : t("channelsPage.status." + item.status)}
                </span>
              </Tooltip>
              <ChevronRight className="size-3.5 shrink-0 text-icon-tertiary" />
            </button>;
          })}
        </div> : <>
          {ready && !rows.length && ((feishu || qq) ?
            <ol className="space-y-3 py-6">
              {(feishu ? ["appCredentials", "fsEvents", "fsFirst"] : ["qqQuickCreate", "qqCredentials", "qqFirst"]).map((step, i) =>
                <li key={step} className="flex items-start gap-3 text-sm leading-6 text-text-secondary">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-secondary text-xs text-text-primary">{i + 1}</span>
                  {t("channelsPage." + step)}
                </li>)}
            </ol> : <div className="py-8 text-sm text-text-secondary">
              <p>{t("channelsPage.credentials")}</p>
              {!instances.length && data?.wecom.canConfigure && <Button size="sm" variant="ghost" className="mt-3" disabled={busy}
                onClick={() => setDialog({ type: "webhook", target: {} })}>
                {t("channelsPage.webhook")}
              </Button>}
            </div>)}
          {!!rows.length && <div className="divide-y divide-border pt-1">
            {rows.map(({ instance, robot, status }) => {
              const bot = String((feishu || qq ? robot.config.appId : robot.config.botId) ?? "").trim();
              const attached = data!.bindings.filter(b => b.channel === channel && b.instanceId === bot);
              const state = botDisplayState({
                channel, instanceEnabled: instance.enabled, robot, status,
                connecting: connecting === robot.id,
              });
              const error = status?.lastError ? t("channelsPage.errors." + status.lastError, { defaultValue: t("channelsPage.actionFailed") }) : "";
              const label = robot.name || bot;
              return <button key={robot.id} type="button" aria-label={label}
                onClick={() => setDetail({ type: "bot", channel, robotId: robot.id })}
                className="flex w-full items-center gap-3 rounded-ui-control px-2 py-3 text-left hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary text-icon-secondary">
                  <ChannelBrandIcon channel={channel} className="size-5" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-text-primary" title={label}>{label}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">
                  {attached.length ? <>
                    <span className="truncate">{title(attached[0].threadId)}</span>
                    {attached.length > 1 && <span className="ml-1 text-text-tertiary">+{attached.length - 1}</span>}
                  </> : <span className="text-text-tertiary">{t("channelsPage.unboundShort")}</span>}
                </span>
                <Tooltip text={error} placement="left">
                  <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs ${state === "error" ? "text-danger-text" : state === "connected" ? "text-text-secondary" : "text-text-tertiary"}`}>
                    <span className={`size-1.5 rounded-full ${statusDotClass(state)}`} />
                    {state === "error" && error ? error : t("channelsPage.status." + state)}
                  </span>
                </Tooltip>
                <ChevronRight className="size-3.5 shrink-0 text-icon-tertiary" />
              </button>;
            })}
          </div>}
          {orphanDisabled.map(instance => <div key={instance.id} className="flex items-center justify-between gap-2 border-t border-border py-3 text-sm">
            <span className="text-text-secondary">{instance.name}</span>
            <Button size="sm" variant="outline" disabled={busy}
              onClick={() => void run(() => updateIntegrationInstance(instance.id, { enabled: true }))}>
              {t("channelsPage.enableInstance")}
            </Button>
          </div>)}
        </>}
      </main>
    </div>

    <ChannelDetailDrawer selection={detail} data={data} busy={busy}
      onClose={() => setDetail(undefined)} onOpenDialog={setDialog}
      onRun={run} onRemove={remove} onConnect={id => void run(() => connect(id))} />

    {dialog?.type === "webhook" && <WecomWebhook target={dialog.target} onClose={closeDialog} />}
    {dialog?.type === "office" && <OfficeDialog key={dialog.robot.id} robot={dialog.robot} onClose={closeDialog} />}
    {dialog?.type === "feishuOffice" && <FeishuOfficeDialog key={dialog.robot.id} robot={dialog.robot}
      onClose={closeDialog} onChanged={() => void refresh()} />}
    {dialog?.type === "preset" && <PresetDialog scope={dialog.scope} onClose={closeDialog} />}
    {dialog?.type === "scan" && <WeixinScan replace={dialog.replace} onClose={closeDialog} onConfirmed={confirmed} />}
    {dialog?.type === "binding" && <ChatBinding target={dialog.target} bindings={data?.bindings ?? []} onClose={closeDialog} onSaved={closeDialog} />}
    {dialog?.type === "robot" && <WecomRobot robot={dialog.robot} hasSecret={dialog.hasSecret}
      instances={data?.wecom.instances ?? []} onClose={closeDialog} onSaved={(id, start) => {
        setDialog(undefined);
        if (start) void run(() => connect(id));
        else void refresh();
      }} />}
    {dialog?.type === "feishu" && <FeishuRobot robot={dialog.robot} hasSecret={dialog.hasSecret}
      instances={data?.feishu.instances ?? []} onClose={closeDialog} onSaved={(id, start) => {
        setDialog(undefined);
        if (start) void run(() => connect(id));
        else void refresh();
      }} />}
    {dialog?.type === "qq" && <QqRobot robot={dialog.robot} hasSecret={dialog.hasSecret}
      instances={data?.qq.instances ?? []} onClose={closeDialog} onSaved={(id, start) => {
        setDialog(undefined);
        if (start) void run(() => connect(id));
        else void refresh();
      }} />}
    {dialog?.type === "help" && <Modal open width={460} title={t("channelsPage.setupHelp")} onClose={closeDialog}>
      <div className="space-y-3 text-sm leading-6 text-text-secondary">
        <p>{t(channel === "weixin" ? "channelsPage.wxHint" : feishu ? "channelsPage.fsEvents" : qq ? "channelsPage.qqHint" : "channelsPage.credentials")}</p>
        {feishu && <p>{t("channelsPage.fsFirst")}</p>}
        {qq && <>
          <p><a href={QQ_QUICK_CREATE_URL} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{t("channelsPage.qqQuickCreate")} ↗</a></p>
          <p>{t("channelsPage.qqFirst")}</p>
        </>}
        <p className="border-t border-border pt-3 text-xs">{t("channelsPage.commands")}</p>
      </div>
    </Modal>}
  </SettingsPageLayout>;
}
