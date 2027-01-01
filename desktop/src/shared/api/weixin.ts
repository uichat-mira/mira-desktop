import { del, get, post, put } from "../lib/request";

const base = "/integrations/weixin";

export type WeixinPeer = { botId: string; peerId: string };
export type WeixinScanResult =
  | { status: "waiting" | "scanned" | "verify_code" | "expired" | "already_bound" }
  | ({ status: "confirmed" } & WeixinPeer);
export type WeixinStatus = WeixinPeer & {
  status: "stopped" | "connecting" | "connected" | "reconnecting" | "stopping" | "expired" | "error";
  threadId: string | null;
  lastError: string | null;
};

const instance = (botId: string) => `${base}/instances/${encodeURIComponent(botId)}`;

export const requestWeixinQr = (replaceBotId?: string) => post<{
  sessionId: string; status: "waiting"; qrContent: string; expiresAt: number;
}>(base + "/qr", { replaceBotId });

export const cancelWeixinQr = (sessionId: string) =>
  del<{ cancelled: boolean }>(base + "/qr/" + encodeURIComponent(sessionId));

export const pollWeixinQr = (sessionId: string, verifyCode?: string, signal?: AbortSignal) =>
  post<WeixinScanResult>(base + "/qr/poll", { sessionId, verifyCode }, { signal });

export const bindWeixinThread = ({ botId, peerId }: WeixinPeer, threadId: string) =>
  put<{ id: string; threadId: string }>("/integrations/pi-channel/bindings", {
    channel: "weixin", instanceId: botId, kind: "direct", chatId: peerId, senderId: peerId, threadId,
  });

export const listWeixinInstances = () => get<WeixinStatus[]>(base + "/instances");
export const getWeixinStatus = (botId: string) => get<WeixinStatus>(instance(botId));
export const startWeixin = (botId: string) => post<WeixinStatus>(instance(botId) + "/start");
export const stopWeixin = (botId: string) => post<WeixinStatus>(instance(botId) + "/stop");
export const unlinkWeixin = (botId: string) => del<{ status: "unbound" }>(instance(botId));
