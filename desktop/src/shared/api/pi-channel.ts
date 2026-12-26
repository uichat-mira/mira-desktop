import { del, get, post, put } from "../lib/request";

export type ChannelBinding = {
  id: string;
  channel: "wecom" | "weixin" | "feishu" | "qq";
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

export type FeishuOfficeState = "disabled" | "ready" | "checking" | "missing" | "version" | "unauthorized" |
  "unconfigured" | "mismatch" | "denied" | "unavailable";
export type FeishuOfficeOperation = { id: string; available: boolean; missingScopes: string[] };
export interface FeishuOffice {
  enabled: boolean;
  desktop?: boolean;
  version?: string;
  state: FeishuOfficeState;
  tools: string[];
  grantedScopes?: string[];
  missingScopes?: string[];
  requestedScopes?: string[];
  actualScopes?: string[];
  operations?: FeishuOfficeOperation[];
}
export interface FeishuOfficeLoginStart { flowId: string; verificationUrl: string; expiresAt: number }
export interface FeishuOfficeLoginPoll {
  status: "pending" | "ready" | "denied" | "expired" | "failed";
  office?: FeishuOffice;
  error?: string;
}
const feishuOfficePath = (id:string) => "/integrations/pi-channel/feishu/" + encodeURIComponent(id) + "/office";
export const getFeishuOffice = (id:string) => get<FeishuOffice>(feishuOfficePath(id));
export const updateFeishuOffice = (id:string, enabled:boolean, desktop?:boolean) =>
  put<FeishuOffice>(feishuOfficePath(id), {enabled, desktop}, {timeout:120_000});
export const startFeishuOfficeLogin = (id:string) =>
  post<FeishuOfficeLoginStart>(feishuOfficePath(id) + "/login", {}, {timeout:120_000});
export const pollFeishuOfficeLogin = (id:string, flowId:string) =>
  post<FeishuOfficeLoginPoll>(feishuOfficePath(id) + "/login/poll", {flowId});
export const cancelFeishuOfficeLogin = (id:string, flowId?:string) =>
  post<{cancelled:boolean}>(feishuOfficePath(id) + "/login/cancel", flowId ? {flowId} : {});
export const revokeFeishuOffice = (id:string) =>
  post<FeishuOffice>(feishuOfficePath(id) + "/revoke", {}, {timeout:120_000});
