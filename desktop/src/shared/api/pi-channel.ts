import { del, get, post, put } from "../lib/request";

export type ChannelBinding = {
  id: string;
  channel: "wecom" | "weixin" | "feishu";
  instanceId: string;
  threadId: string;
  kind: "direct" | "group";
  chatId: string;
  senderId: string;
  topicId?: string;
  audience: "owner" | "guest" | "group";
  remoteApproval: boolean;
};

const bindings = "/integrations/pi-channel/bindings";
export const listChannelBindings = () => get<ChannelBinding[]>(bindings);

export type BotChannel = Exclude<ChannelBinding["channel"], "weixin">;
export type PendingPeer = { channel: BotChannel; instanceId: string; senderId: string; receivedAt: number };
export const listPendingPeers = () => get<PendingPeer[]>("/integrations/pi-channel/pending");

export function bindBotDirect(channel: BotChannel, botId: string, userId: string, threadId: string, asOwner: boolean) {
  return put<ChannelBinding>(bindings, {
    channel, instanceId: botId, kind: "direct", chatId: userId,
    senderId: userId, threadId, asOwner,
  });
}

export function setChannelRemoteApproval(id: string, enabled: boolean) {
  return put<{ enabled: boolean }>(bindings + "/" + encodeURIComponent(id) + "/remote-approval", { enabled });
}

export function unbindChannel(id: string) {
  return del<{ deleted: boolean }>(bindings + "/" + encodeURIComponent(id));
}

export type PresetScope = Pick<ChannelBinding, "channel" | "instanceId"> & {bindingId?: string};
type ModelRef = {providerId: string; modelId: string};
export type Selection = {agent: "mira"; model: ModelRef | null; workspaceId: string | null};
export interface ChannelSettings {
  agents: {id: string; name: string}[];
  models: (ModelRef & {name: string})[];
  workspaces: {id: string; name: string}[];
  main: ModelRef | null;
  value: Selection;
  busy: boolean;
  available: boolean;
}

const settings = "/integrations/pi-channel/settings";
export const getChannelSettings = (scope: PresetScope) =>
  get<ChannelSettings>(settings + "?" + new URLSearchParams(scope));
export const saveChannelSettings = (scope: PresetScope, value: Selection) =>
  put<Selection>(settings, {...scope, value});

export function createBoundThread(channel: ChannelBinding["channel"], instanceId: string, peer: string, asOwner: boolean, title: string) {
  return post<ChannelBinding>("/integrations/pi-channel/threads", {
    channel, instanceId, kind: "direct", chatId: peer, senderId: peer, asOwner, title,
  });
}

export interface WecomOffice {
  enabled: boolean;
  desktop?: boolean;
  version?: string;
  state: "disabled" | "ready" | "checking" | "missing" | "version" | "unauthorized" | "mismatch" | "unavailable" | "denied";
  tools: string[];
}
const officePath = (id:string) => "/integrations/pi-channel/wecom/" + encodeURIComponent(id) + "/office";
export const getWecomOffice = (id:string) => get<WecomOffice>(officePath(id));
export const updateWecomOffice = (id:string, enabled:boolean, desktop?:boolean) =>
  put<WecomOffice>(officePath(id), {enabled, desktop}, {timeout:120_000});
