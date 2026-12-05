import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { verifyAccessToken, verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { threadRepository } from "@/db/repositories/thread.repository.js";
import type { ToolInvocationContext } from "@/mcp/core/definitions.js";

const CHANNEL = "mira:chujie:observe:v1";
export type ChujieObservationTransport = {
  readonly connected?: boolean;
  send?: (message: unknown, callback: (error: Error | null) => void) => boolean;
  on: (event: "message" | "disconnect", listener: (message?: unknown) => void) => unknown;
  off: (event: "message" | "disconnect", listener: (message?: unknown) => void) => unknown;
};
const nativeTransport = process as unknown as ChujieObservationTransport;
type Scope = { transport: ChujieObservationTransport; userId: number; threadId: string; profileId: string; token: string; active: boolean; available: boolean };
const authority = new AsyncLocalStorage<Scope>();
type Mode = "tabs" | "page" | "snapshot" | "screenshot";
export type ChujieAction = {kind:"navigate";url:string} | {kind:"click";ref:string} | {kind:"fill";ref:string;value:string} | {kind:"scroll";snapshotId:string;x:number;y:number};
const hasTransport = (transport: ChujieObservationTransport) =>
  (transport !== nativeTransport || process.env.UI_CHAT_CLOUD_IPC_CHILD === "1") &&
  transport.connected === true && typeof transport.send === "function";
const currentScope = () => {
  const scope = authority.getStore();
  return scope?.active && scope.available && hasTransport(scope.transport) ? scope : undefined;
};

async function request(scope: Scope, mode: Mode | "act" | "open", tabId?: string, signal?: AbortSignal, action?: ChujieAction): Promise<Record<string, unknown>> {
  const transport = scope.transport;
  if (!hasTransport(transport) || signal?.aborted || !scope.active) throw new Error("Native Chujie unavailable");
  if (verifyLocalBrowserProfileToken(scope.token) !== scope.profileId ||
      !threadRepository.findById(scope.threadId, scope.userId)) throw new Error("Native Chujie authority expired");
  const requestId = randomUUID();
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
      finish(new Error((mode === "act" || mode === "open") ? "Browser action cancelled or timed out; outcome uncertain. Observe before retry." : "Native Chujie observation cancelled or timed out"));
    };
    const onDisconnect = () => finish(new Error("Native Chujie disconnected"));
    const onMessage = (raw: unknown) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const m = raw as Record<string, unknown>;
      if (m.channel !== CHANNEL || m.type !== "result" || m.requestId !== requestId) return;
      if (!scope.active || signal?.aborted || m.ok !== true || !m.result || typeof m.result !== "object" ||
          Array.isArray(m.result)) {
        finish(new Error((mode === "act" || mode === "open") ? "Browser action unavailable or target changed; outcome uncertain. Observe before retry." : "Native Chujie observation unavailable or target changed")); return;
      }
      try {
        if (verifyLocalBrowserProfileToken(scope.token) !== scope.profileId ||
            !threadRepository.findById(scope.threadId, scope.userId)) {
          finish(new Error("Native Chujie authority expired")); return;
        }
      } catch { finish(new Error("Native Chujie authority expired")); return; }
      finish(undefined, m.result as Record<string, unknown>);
    };
    const timer = setTimeout(cancel, 12000);
    transport.on("message", onMessage);
    transport.on("disconnect", onDisconnect);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      send({ channel: CHANNEL, type: "request", requestId, profileId: scope.profileId,
        threadId: scope.threadId, mode, ...(tabId ? { tabId } : {}), ...(action ? {action} : {}) },
        error => { if (error) finish(new Error("Native Chujie unavailable")); });
    } catch { finish(new Error("Native Chujie unavailable")); }
  });
}

// The local authenticated chat entry grants ephemeral execution authority,
// not a persisted Agent/approval field. Approval resume can explicitly reacquire
// it from a fresh authenticated local request; remote requests cannot inherit it.
export async function withLocalChujieAuthority<T>(input: {
  token?: string; userId: number; threadId: string;
}, execute: () => Promise<T>, transport = nativeTransport): Promise<T> {
  const token = input.token;
  if (!token || !hasTransport(transport)) return execute();
  const profileId = verifyLocalBrowserProfileToken(token);
  if (!profileId || verifyAccessToken(token)?.id !== input.userId || !threadRepository.findById(input.threadId, input.userId)) return execute();
  const scope: Scope = { ...input, token, profileId, transport, active: true, available: false };
  try {
    // Metadata-only preflight: no page content or screenshots until requested.
    const result = await request(scope, "tabs").catch(() => null);
    scope.available = Array.isArray(result?.tabs) && (result.tabs.length > 0 || result.openable === true);
    return await authority.run(scope, execute);
  } finally { scope.active = false; scope.token = ""; }
}

export const resolveChujieReadiness = () => currentScope()
  ? { state: "ready" as const, reason: "Local Thread can use Chujie Browser." }
  : { state: "unavailable" as const, reason: "Native Chujie is only available in an authorized local Agent turn with a live Workbench or Browser tabs." };

export async function observeChujie(context: ToolInvocationContext, mode: Mode, tabId?: string) {
  const scope = currentScope();
  if (!scope || scope.userId !== context.userId || scope.threadId !== context.threadId) {
    throw new Error("Native Chujie requires the authorized local Agent Thread");
  }
  return request(scope, mode, tabId, context.signal);
}

export async function interactChujie(context:ToolInvocationContext,tabId:string,action:ChujieAction) {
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
