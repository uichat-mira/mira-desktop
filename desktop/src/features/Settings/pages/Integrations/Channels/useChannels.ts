import { useCallback, useEffect, useRef, useState } from "react";
import { getIntegrationInstances, getIntegrationCapabilityStatus, type IntegrationInstanceRecord } from "@/shared/api/integrations";
import { listWeixinInstances } from "@/shared/api/weixin";
import { listChannelBindings } from "@/shared/api/pi-channel";
import { getThreads } from "@/shared/api/thread";

export const running = (state?: string) => state === "connected" || state === "connecting" || state === "reconnecting";

async function readChannels(previous?: { instances: IntegrationInstanceRecord[]; titles: Map<string, string> }) {
  const [wx, links, accounts] = await Promise.allSettled([
    listWeixinInstances(),
    listChannelBindings(),
    previous ? Promise.resolve({ instances: previous.instances })
      : getIntegrationInstances({ provider: "wecom", includeCapabilities: true }),
  ]);
  const instances = accounts.status === "fulfilled" ? accounts.value.instances : [];
  const bindings = links.status === "fulfilled" ? links.value : [];
  const robots = instances.flatMap(instance => (instance.capabilities ?? [])
    .filter(c => c.type === "wecom.smart_robot").map(robot => ({ instance, robot })));
  const missing = bindings.some(b => !previous?.titles.has(b.threadId));
  const [wecom, threads] = await Promise.all([
    Promise.all(robots.map(async item => ({
      ...item, status: await getIntegrationCapabilityStatus(item.robot.id).catch(() => null),
    }))),
    missing ? getThreads({ status: "active" }).catch(() => null) : undefined,
  ]);
  const titles = new Map(previous?.titles);
  if (threads) {
    for (const binding of bindings) titles.set(binding.threadId, "");
    for (const row of threads) if (titles.has(row.id)) titles.set(row.id, row.title);
  }
  return {
    instances, wecom, titles, bindings, weixin: wx.status === "fulfilled" ? wx.value : [],
    failed: wx.status === "rejected" || accounts.status === "rejected" || links.status === "rejected" ||
      threads === null || wecom.some(row => !row.status),
    canConfigure: accounts.status === "fulfilled", canBind: links.status === "fulfilled",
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
    if (!data.wecom.some(r => running(r.status?.status)) && !data.weixin.some(r => running(r.status) || r.status === "stopping")) return;
    const timer = setTimeout(() => {
      if (!document.hidden) void refresh(data);
    }, 5000);
    return () => clearTimeout(timer);
  }, [loading, data, refresh]);
  return { data, loading, refresh };
}
