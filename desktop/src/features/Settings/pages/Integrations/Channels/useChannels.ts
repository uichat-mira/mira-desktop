import { useCallback, useEffect, useRef, useState } from "react";
import { getIntegrationInstances, getIntegrationCapabilityStatus, type IntegrationInstanceRecord } from "@/shared/api/integrations";
import { listWeixinInstances } from "@/shared/api/weixin";
import { listChannelBindings, getWecomOffice, getFeishuOffice, listPendingPeers } from "@/shared/api/pi-channel";
import { getThreads } from "@/shared/api/thread";

export const running = (state?: string) => state === "connected" || state === "connecting" || state === "reconnecting";

async function readBots(provider: "wecom" | "lark" | "qq", cached?: IntegrationInstanceRecord[]) {
  const instances = cached ?? await getIntegrationInstances({ provider, includeCapabilities: true })
    .then(result => result.instances).catch(() => null);
  const type = provider === "lark" ? "lark.bot" : provider === "qq" ? "qq.bot" : "wecom.smart_robot";
  const robots = (instances ?? []).flatMap(instance => (instance.capabilities ?? [])
    .filter(c => c.type === type).map(robot => ({ instance, robot })));
  const rows = await Promise.all(robots.map(async item => {
    const officeCall = provider === "wecom" && item.robot.config.botId
      ? getWecomOffice(item.robot.id)
      : provider === "lark" && item.robot.config.appId
        ? getFeishuOffice(item.robot.id) : null;
    const [status, officeResult] = await Promise.all([
      getIntegrationCapabilityStatus(item.robot.id).catch(() => null),
      officeCall ? officeCall.then(value => ({ value, unavailable: false }),
        () => ({ value: null, unavailable: true })) : Promise.resolve({ value: null, unavailable: false }),
    ]);
    return { ...item, status, office: officeResult.value, officeUnavailable: officeResult.unavailable };
  }));
  return { instances: instances ?? [], rows, canConfigure: !!instances,
    failed: !instances || rows.some(row => !row.status) };
}

type Bots = Awaited<ReturnType<typeof readBots>>;
async function readChannels(previous?: { wecom: Bots; feishu: Bots; qq: Bots; titles: Map<string, string> }) {
  const [wx, links, pending, wecom, feishu, qq] = await Promise.all([
    listWeixinInstances().catch(() => null),
    listChannelBindings().catch(() => null),
    listPendingPeers().catch(() => null),
    readBots("wecom", previous?.wecom.canConfigure ? previous.wecom.instances : undefined),
    readBots("lark", previous?.feishu.canConfigure ? previous.feishu.instances : undefined),
    readBots("qq", previous?.qq.canConfigure ? previous.qq.instances : undefined),
  ]);
  const bindings = links ?? [];
  const missing = bindings.some(b => !previous?.titles.has(b.threadId));
  const threads = missing ? await getThreads({ status: "active" }).catch(() => null) : undefined;
  const titles = new Map(previous?.titles);
  if (threads) {
    for (const binding of bindings) titles.set(binding.threadId, "");
    for (const row of threads) if (titles.has(row.id)) titles.set(row.id, row.title);
  }
  return {
    wecom, feishu, qq, titles, bindings, weixin: wx ?? [], pending: pending ?? [],
    failed: !links || threads === null, discoveryFailed: !pending, weixinFailed: !wx, canBind: !!links,
  };
}

export function useChannels() {
  const [data, setData] = useState<Awaited<ReturnType<typeof readChannels>>>();
  const epoch = useRef(0);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async (cached?: Parameters<typeof readChannels>[0]) => {
    const request = ++epoch.current;
    if (!cached) setLoading(true);
    const next = await readChannels(cached);
    if (request !== epoch.current) return;
    setData(next);
    setLoading(false);
  }, []);
  useEffect(() => {
    void refresh();
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    return () => {
      epoch.current++;
      window.removeEventListener("focus", focus);
    };
  }, [refresh]);
  useEffect(() => {
    if (loading || !data) return;
    const bots = [...data.wecom.rows, ...data.feishu.rows, ...data.qq.rows];
    if (!bots.some(r => running(r.status?.status) || r.office?.state === "checking") &&
        !data.weixin.some(r => running(r.status) || r.status === "stopping")) return;
    const timer = setTimeout(() => {
      if (!document.hidden) void refresh(data);
    }, 5000);
    return () => clearTimeout(timer);
  }, [loading, data, refresh]);
  return { data, loading, refresh };
}
