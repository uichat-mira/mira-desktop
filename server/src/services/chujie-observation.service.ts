import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { verifyAccessToken, verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { threadRepository } from "@/db/repositories/thread.repository.js";
import type { ToolInvocationContext } from "@/tools/core/definitions.js";

const CHANNEL = "mira:chujie:observe:v1";
export type ChujieObservationTransport = {
  readonly connected?: boolean;
  send?: (message: unknown, callback: (error: Error | null) => void) => boolean;
  on: (event: "message" | "disconnect", listener: (message?: unknown) => void) => unknown;
  off: (event: "message" | "disconnect", listener: (message?: unknown) => void) => unknown;
};
const nativeTransport = process as unknown as ChujieObservationTransport;
type Scope = { transport: ChujieObservationTransport; userId: number; threadId: string; profileId: string; token: string; active: boolean; available: boolean };
const authority = new AsyncLocalStorage<Scope | undefined>();
type Mode = "tabs" | "page" | "snapshot" | "screenshot";
export type ChujieAction =
  | {kind:"plugin";pluginAction:"test"|"request";id:string;version:number;name:string;selector:string;script:string}
  | {kind:"plugin";pluginAction:"status"|"withdraw";id:string}
  | {kind:"navigate";url:string}
  | {kind:"click";ref:string}
  | {kind:"click"|"move";x:number;y:number}
  | {kind:"fill";ref:string;value:string}
  | {kind:"scroll";x:number;y:number;deltaX:number;deltaY:number}
  | {kind:"drag";x:number;y:number;toX:number;toY:number}
  | {kind:"type";text:string}
  | {kind:"press";key:string;code:string;keyCode:number;modifiers:number}
  | {kind:"zoom";factor:number};
const hasTransport = (transport: ChujieObservationTransport) =>
  (transport !== nativeTransport || process.env.UI_CHAT_CLOUD_IPC_CHILD === "1") &&
  transport.connected === true && typeof transport.send === "function";
const validLocalSession = (scope:Scope) => {
  try {
    return scope.active &&
      verifyAccessToken(scope.token)?.id === scope.userId &&
      verifyLocalBrowserProfileToken(scope.token) === scope.profileId &&
      !!threadRepository.findById(scope.threadId,scope.userId);
  }catch{return false;}
};
const validScope = (scope: Scope) => hasTransport(scope.transport) && validLocalSession(scope);
export function currentLocalChatSession() {
  const scope = authority.getStore();
  if (scope && validLocalSession(scope)) {
    return { profileId: scope.profileId, threadId: scope.threadId, userId: scope.userId };
  }
}
const currentScope = () => {
  const scope = authority.getStore();
  return scope?.available && validScope(scope) ? scope : undefined;
};

async function request(scope: Scope, mode: Mode | "act" | "open", tabId?: string, signal?: AbortSignal, action?: ChujieAction): Promise<Record<string, unknown>> {
  const transport = scope.transport;
  if (!hasTransport(transport) || signal?.aborted || !scope.active) throw new Error("Native Chujie unavailable");
  if (!validScope(scope)) throw new Error("Native Chujie authority expired");
  const requestId = randomUUID();
  const mutating=mode==="act"||mode==="open";
  const uncertain=(message:string)=>Object.assign(new Error(message),
    {code:"chujie_outcome_uncertain",retryable:false,suggestedAction:"Observe the same tab and reconcile effects before retrying."});
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, result?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      transport.off("message", onMessage);
      transport.off("disconnect", onDisconnect);
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error); else resolve(result!);
    };
    const send = (message: object, callback?: (error: Error | null) => void) => {
      if (!hasTransport(transport)) throw new Error("Native Chujie unavailable");
      transport.send!(message, callback ?? (() => {}));
    };
    const cancel = () => {
      try { send({ channel: CHANNEL, type: "cancel", requestId }, () => {}); } catch { /* child disconnected */ }
      finish(mutating?uncertain("Browser action cancelled or timed out; outcome uncertain. Observe before retry."):new Error("Native Chujie observation cancelled or timed out"));
    };
    const onDisconnect = () => finish(mutating?uncertain("Browser disconnected; action outcome uncertain. Observe before retry."):new Error("Native Chujie disconnected"));
    const onMessage = (raw: unknown) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const m = raw as Record<string, unknown>;
      if (m.channel !== CHANNEL || m.type !== "result" || m.requestId !== requestId) return;
      if (!scope.active || signal?.aborted || m.ok !== true || !m.result || typeof m.result !== "object" ||
          Array.isArray(m.result)) {
        finish(mutating?uncertain("Browser action unavailable or target changed; outcome uncertain. Observe before retry."):new Error("Native Chujie observation unavailable or target changed")); return;
      }
      try {
        if (!validScope(scope)) {
          finish(mutating?uncertain("Browser authority expired after dispatch; outcome uncertain. Observe before retry."):new Error("Native Chujie authority expired")); return;
        }
      } catch { finish(mutating?uncertain("Browser authority expired after dispatch; outcome uncertain. Observe before retry."):new Error("Native Chujie authority expired")); return; }
      finish(undefined, m.result as Record<string, unknown>);
    };
    const timer = setTimeout(cancel, 12000);
    transport.on("message", onMessage);
    transport.on("disconnect", onDisconnect);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      send({ channel: CHANNEL, type: "request", requestId, profileId: scope.profileId,
        threadId: scope.threadId, mode, ...(tabId ? { tabId } : {}), ...(action ? {action} : {}) },
        error => { if (error) finish(mutating?uncertain("Browser dispatch unconfirmed; outcome uncertain. Observe before retry."):new Error("Native Chujie unavailable")); });
    } catch { finish(mutating?uncertain("Browser dispatch unconfirmed; outcome uncertain. Observe before retry."):new Error("Native Chujie unavailable")); }
  });
}

// The local authenticated chat entry owns ephemeral authority for its
// entire execution lifetime. No persisted Agent or approval field carries
// a bearer token. Refresh may only renew the SAME profile/thread scope.
export type RefreshLocalChujieAuthority = (token:string) => Promise<boolean>;
export async function withLocalChujieAuthority<T>(input: {
  token?: string; userId: number; threadId: string;
}, execute: (refresh?:RefreshLocalChujieAuthority) => Promise<T>, transport = nativeTransport): Promise<T> {
  const token = input.token;
  const unprivileged = () => authority.run(undefined,()=>execute());
  if (!token) return unprivileged();
  let profileId:string|null;
  try {
    profileId=verifyLocalBrowserProfileToken(token);
    if(!profileId||verifyAccessToken(token)?.id!==input.userId||!threadRepository.findById(input.threadId,input.userId))return unprivileged();
  }catch{return unprivileged();}
  const scope: Scope = { ...input, token, profileId, transport, active: true, available: false };
  const preflight=async()=>{
    const result=await request(scope,"tabs").catch(()=>null);
    return validScope(scope)&&Array.isArray(result?.tabs)&&
      (result.tabs.some(t=>t?.status==="live")||result.openable===true);
  };
  const refresh:RefreshLocalChujieAuthority=async fresh=>{
    try {
      if(!scope.active||!scope.available||!hasTransport(transport)||
         verifyAccessToken(fresh)?.id!==scope.userId||verifyLocalBrowserProfileToken(fresh)!==scope.profileId||
         !threadRepository.findById(scope.threadId,scope.userId))return false;
    }catch{return false;}
    scope.token=fresh;
    scope.available=await preflight();
    return scope.available;
  };
  try {
    scope.available=hasTransport(transport) && await preflight();
    return await authority.run(scope,()=>execute(hasTransport(transport) ? refresh : undefined));
  } finally { scope.active = false; scope.available=false; scope.token = ""; }
}

// Used only to bind a native capability fingerprint to its original
// authenticated profile, never to grant authority from a stored identity.
export const currentChujieProfileBinding=()=>currentScope()?.profileId;

// Native scheduling can be woken by unrelated HTTP/IPC callbacks. Bind the
// existing driver-owned scope, not the scheduler's ambient async context.
// No token or identity is accepted from the caller; expiry/revocation and
// driver close still invalidate the captured object.
export type LocalChujieAuthorityBinding = <T>(execute:()=>T)=>T;
export function captureLocalChujieAuthority():LocalChujieAuthorityBinding {
  const scope=authority.getStore();
  return execute=>authority.run(scope && validLocalSession(scope) ? scope : undefined,execute);
}


export const resolveChujieReadiness = () => currentScope()
  ? { state: "ready" as const, reason: "Local Thread can use Chujie Browser." }
  : { state: "unavailable" as const, reason: "Native Chujie is only available in an authorized local Agent turn with a live Workbench or Browser tabs." };

export async function observeChujie(context: ToolInvocationContext, mode: Mode, tabId?: string): Promise<Record<string, unknown>> {
  const scope = currentScope();
  if (!scope || scope.userId !== context.userId || scope.threadId !== context.threadId) {
    throw new Error("Native Chujie requires the authorized local Agent Thread");
  }
  return request(scope, mode, tabId, context.signal);
}

export async function interactChujie(context:ToolInvocationContext,tabId:string,action:ChujieAction): Promise<Record<string, unknown>> {
  const scope = currentScope();
  if (!scope || scope.userId !== context.userId || scope.threadId !== context.threadId) {
    throw new Error("Native Chujie requires the authorized local Agent Thread");
  }
  if (typeof tabId !== "string" || !tabId || !action || typeof action !== "object") throw new Error("Invalid browser action target");
  // A distinct target sentinel cannot collide with opaque UUIDs or checkpoint IDs.
  if (tabId === "new") {
    if (action.kind !== "navigate") throw new Error("New tab requires navigate");
    return request(scope,"open",undefined,context.signal,action);
  }
  return request(scope,"act",tabId,context.signal,action);
}
