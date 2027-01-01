import type {
  GatewayDisconnect, QQBot as QQBotInstance, QQBotInboundMessage, QQBotOptions, ReplyTarget,
} from "@tencent-connect/qqbot-nodejs";
import type {
  AdapterContext, ChannelAdapter, ChannelConnection, ChannelTarget, DeliveryResult,
  InboundMessage, OutboundMessage, PendingAttachment, TypingIndicatorRequest,
} from "@ui-chat-mira/pi-channel";
import {
  isQqImageAttachment, pendingQqAttachment, type QqInboundAttachment,
} from "./media.js";

export type QqSdk = typeof import("@tencent-connect/qqbot-nodejs");
export type LoadQqSdk = () => Promise<QqSdk>;

export interface QqReplyAnchor {
  readonly msgId: string;
  readonly chatId: string;
  readonly kind: "direct" | "group";
  readonly at: number;
}

/**
 * State owned by one active QQ instance (capability). It lives in the host
 * driver entry, not inside a connection, so reply anchors and the committed
 * RESUME snapshot survive the host's reconnect attempts. A fresh state is
 * created when the instance is stopped, invalidated or re-created.
 */
export interface QqInstanceState {
  committedSession: { sessionId: string; lastSeq: number } | null;
  anchors: Map<string, QqReplyAnchor>;
  deliveryAnchors: Map<string, QqReplyAnchor>;
  replySeqs: Map<string, Set<number>>;
  kv: Map<string, string>;
  lastConnectedAt: string | null;
  lastError: string | null;
}

export function createQqInstanceState(): QqInstanceState {
  return {
    committedSession: null,
    anchors: new Map(),
    deliveryAnchors: new Map(),
    replySeqs: new Map(),
    kv: new Map(),
    lastConnectedAt: null,
    lastError: null,
  };
}

export interface QqAdapterConfig {
  /** Present when the adapter is created for one instance; otherwise resolveState is used. */
  state?: QqInstanceState;
  resolveState?: (ctx: AdapterContext) => QqInstanceState;
  loadSdk?: LoadQqSdk;
  fetchImpl?: typeof fetch;
  logger?: NonNullable<QQBotOptions["logger"]>;
  baseUrl?: string;
  tokenBaseUrl?: string;
  connectTimeoutMs?: number;
}

const SILENT_LOGGER: NonNullable<QQBotOptions["logger"]> = {
  info() {}, warn() {}, error() {}, debug() {},
};

// QQ API docs and the official DSH plugin use the unified api.bot.qq.com host.
// The 1.1.0 SDK still defaults to legacy hosts, so the adapter pins them.
export const QQ_API_BASE_URL = "https://api.bot.qq.com";
// C2C/group events only. The adapter does not expose QQ interactions/guilds.
const GROUP_AND_C2C_INTENT = 1 << 25;
const PASSIVE_REPLY_WINDOW_MS = 60 * 60 * 1000;
const MAX_ANCHORS = 500;
const MAX_DELIVERY_ANCHORS = 500;
const SYNC_COMMIT_DELAY_MS = 0;
// C2C-only input_notify. Bubble lifetime 45s, refreshed every 30s while the run
// is alive; sending the real answer clears refresh immediately.
const TYPING_INPUT_SECOND = 45;
const TYPING_REFRESH_MS = 30_000;
const TYPING_MAX_LIFETIME_MS = 15 * 60_000;

interface QqTypingRun {
  eventId: string;
  chatId: string;
  interval: ReturnType<typeof setInterval>;
  expiry: ReturnType<typeof setTimeout>;
}

// Keyed by instance so a reconnecting connection's send()/stop can still clear
// an indicator started just before a socket handover.
const qqTypingRuns = new Map<string, Map<string, QqTypingRun>>();

function qqTypingKey(instance: AdapterContext["instance"]) {
  return `${instance.accountId}:${instance.instanceId}`;
}

function stopQqTypingRun(runs: Map<string, QqTypingRun>, runId: string) {
  const entry = runs.get(runId);
  if (!entry) return;
  runs.delete(runId);
  clearInterval(entry.interval);
  clearTimeout(entry.expiry);
}

export function classifyQqCloseCode(code: number): "network" | "unauthorized" | "forbidden" | "configuration" {
  if (code === 4004) return "unauthorized";
  if (code === 4914 || code === 4915) return "forbidden";
  if ([4001, 4002, 4010, 4011, 4012, 4013, 4014].includes(code)) return "configuration";
  return "network";
}

export function classifyQqConnectError(error: unknown): "network" | "unauthorized" | "forbidden" | "configuration" {
  const closeCode = (error as { closeCode?: unknown } | null)?.closeCode;
  if (typeof closeCode === "number") return classifyQqCloseCode(closeCode);
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/invalid appid or secret|appid invalid|robot.*does not exist|100016|100007|10004/i.test(message)) {
    return "unauthorized";
  }
  if (/token fetch failed: HTTP (?:401|403)\b/i.test(message)) return "unauthorized";
  if (/100001|too many requests|http 429|rate limit/i.test(message)) return "network";
  if (/token fetch failed: HTTP 5\d\d|network error|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|timeout|socket|websocket/i.test(message)) return "network";
  return "configuration";
}

function stableMsgSeq(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 65535 + 1;
}

function pruneReplyState(state: QqInstanceState, now: number) {
  for (const [id, anchor] of state.anchors) {
    if (now - anchor.at <= PASSIVE_REPLY_WINDOW_MS) continue;
    state.anchors.delete(id);
    state.replySeqs.delete(id);
  }
  while (state.anchors.size >= MAX_ANCHORS) {
    const oldest = state.anchors.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    state.anchors.delete(oldest);
    state.replySeqs.delete(oldest);
  }
  for (const [id, anchor] of state.deliveryAnchors) {
    if (now - anchor.at > PASSIVE_REPLY_WINDOW_MS) state.deliveryAnchors.delete(id);
  }
  while (state.deliveryAnchors.size >= MAX_DELIVERY_ANCHORS) {
    const oldest = state.deliveryAnchors.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    state.deliveryAnchors.delete(oldest);
  }
}

function failed(code: string, retryable = false): DeliveryResult {
  return { status: "failed", code, retryable };
}

/**
 * Production QQ adapter for one instance. Only C2C/group chats, text, images
 * and files are supported. Active sends and the QR connector are deliberately
 * absent; a reply must be tied to the original inbound platform message.
 */
export function qqAdapter(config: QqAdapterConfig): ChannelAdapter {
  const loadSdk: LoadQqSdk = config.loadSdk ?? (() => import("@tencent-connect/qqbot-nodejs"));
  const baseUrl = config.baseUrl ?? QQ_API_BASE_URL;
  const tokenBaseUrl = config.tokenBaseUrl ?? baseUrl;
  const connectTimeoutMs = config.connectTimeoutMs ?? 10_000;
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;
  const logger = config.logger ?? SILENT_LOGGER;

  return {
    async connect(ctx): Promise<ChannelConnection> {
      const state = config.state ?? config.resolveState?.(ctx);
      if (!state) throw new Error("QQ adapter state unavailable");
      const appId = ctx.instance.instanceId.trim();
      if (!appId || appId.length > 128 || /\s/.test(appId)) {
        if (!ctx.signal.aborted) ctx.disconnect("configuration");
        throw new Error("QQ AppID is invalid");
      }
      let appSecret: string;
      try {
        appSecret = (await ctx.getCredential()).trim();
      } catch (error) {
        if (!ctx.signal.aborted) ctx.disconnect("configuration");
        throw error;
      }
      if (!appSecret || appSecret.length > 512 || /\s/.test(appSecret)) {
        if (!ctx.signal.aborted) ctx.disconnect("configuration");
        throw new Error("QQ AppSecret is invalid");
      }

      let sdk: QqSdk;
      try {
        sdk = await loadSdk();
      } catch {
        // Not a platform credential failure; report a connect failure and stop.
        throw new Error("QQ SDK could not be loaded");
      }
      if (typeof sdk.QQBot !== "function") throw new Error("QQ SDK is invalid");

      let closed = false;
      let bot: QQBotInstance | undefined;
      let inflight = 0;
      let receiveFailed = false;
      let commitTimer: ReturnType<typeof setTimeout> | undefined;
      let pendingSession = state.committedSession ? { ...state.committedSession } : null;
      let readyResolve: (() => void) | undefined;
      const ready = new Promise<void>((resolve) => { readyResolve = resolve; });

      const commitIfIdle = () => {
        if (closed || receiveFailed || inflight > 0 || !pendingSession) return;
        const current = state.committedSession;
        if (current && current.sessionId === pendingSession.sessionId && current.lastSeq === pendingSession.lastSeq) return;
        state.committedSession = { ...pendingSession };
      };
      const scheduleCommit = () => {
        if (commitTimer) return;
        commitTimer = setTimeout(() => {
          commitTimer = undefined;
          commitIfIdle();
        }, SYNC_COMMIT_DELAY_MS);
        commitTimer.unref?.();
      };
      const sessionPersistence: NonNullable<QQBotOptions["sessionPersistence"]> = {
        load: () => state.committedSession ? { ...state.committedSession } : null,
        save: (snapshot) => {
          if (typeof snapshot.lastSeq !== "number") return;
          pendingSession = { sessionId: snapshot.sessionId, lastSeq: snapshot.lastSeq };
          scheduleCommit();
        },
        clear: () => {
          state.committedSession = null;
          pendingSession = null;
        },
      };

      const markReady = () => {
        // READY/RESUMED updates the session sequence through save() before the
        // event fires. Commit that control snapshot immediately so a message
        // arriving right after READY can still be replayed if it is interrupted.
        if (!closed && inflight === 0 && !receiveFailed && pendingSession) {
          state.committedSession = { ...pendingSession };
        }
        state.lastConnectedAt = new Date().toISOString();
        state.lastError = null;
        readyResolve?.();
      };
      const onDisconnected = (event: GatewayDisconnect) => {
        if (closed) return;
        const reason = classifyQqCloseCode(event.code);
        state.lastError = reason;
        ctx.disconnect(reason);
      };
      const onError = () => { /* SDK may report transient errors; disconnect events drive lifecycle. */ };
      const onMessage = (_middleware: unknown, msg: QQBotInboundMessage) => {
        void handleInbound(msg);
      };

      const rememberAnchor = (eventId: string, target: ChannelTarget) => {
        const now = Date.now();
        pruneReplyState(state, now);
        const anchor: QqReplyAnchor = { msgId: eventId, chatId: target.chatId, kind: target.kind, at: now };
        state.anchors.set(eventId, anchor);
      };

      async function handleInbound(raw: QQBotInboundMessage): Promise<void> {
        if (closed || ctx.signal.aborted) return;
        try {
          if (raw.kind !== "c2c" && raw.kind !== "group") return;
          const senderId = typeof raw.author?.id === "string" ? raw.author.id.trim() : "";
          const eventId = typeof raw.messageId === "string" ? raw.messageId.trim() : "";
          if (!senderId || !eventId) return;
          let target: ChannelTarget;
          if (raw.kind === "c2c") {
            target = { kind: "direct", chatId: senderId };
          } else {
            const groupId = typeof raw.groupOpenid === "string" ? raw.groupOpenid.trim() : "";
            if (!groupId) return;
            const mentioned = raw.rawEventType === "GROUP_AT_MESSAGE_CREATE" ||
              raw.mentions?.some((mention) => mention.is_you === true) === true;
            if (!mentioned) return;
            target = { kind: "group", chatId: groupId };
          }
          const attachments: PendingAttachment[] = [];
          for (const attachment of raw.attachments ?? []) {
            const pending = pendingQqAttachment(attachment as QqInboundAttachment, fetchImpl);
            if (pending) attachments.push(pending);
          }
          const text = typeof raw.content === "string" ? raw.content : "";
          if (!text.trim() && attachments.length === 0) return;
          const standalone = raw.kind === "c2c" && attachments.length === 0 && (raw.msgType ?? 0) === 0 &&
            !raw.refMsgIdx && text.trim().length > 0;
          const common = {
            eventId, senderId, target,
            ...(raw.kind === "group" ? { mentioned: true } : {}),
            ...(standalone ? { standaloneText: true } : {}),
          };
          const inbound: InboundMessage = attachments.length > 0
            ? { ...common, ...(text.trim() ? { text } : {}), attachments: attachments as [PendingAttachment, ...PendingAttachment[]] }
            : { ...common, text };

          // Mira's host can reply from inside ctx.receive (before it resolves),
          // so the passive anchor must exist before calling receive.
          rememberAnchor(eventId, target);
          inflight += 1;
          Promise.resolve(ctx.receive(inbound)).then(
            () => { /* accepted by host */ },
            () => { receiveFailed = true; },
          ).finally(() => {
            inflight -= 1;
            commitIfIdle();
          });
        } catch {
          // A malformed platform event is dropped; no model/authorization side effects.
        }
      }

      try {
        bot = new sdk.QQBot({
          appId, appSecret,
          baseUrl, tokenBaseUrl,
          transport: "websocket",
          markdownSupport: false,
          intents: GROUP_AND_C2C_INTENT,
          reconnect: { maxAttempts: 0 },
          sessionPersistence,
          logger,
        });
      } catch (error) {
        if (!ctx.signal.aborted) ctx.disconnect("configuration");
        throw error;
      }
      bot.on("ready", markReady);
      bot.on("resumed", markReady);
      bot.on("disconnected", onDisconnected);
      bot.on("error", onError);
      bot.on("message", onMessage);

      const stopBot = () => {
        if (!bot) return;
        try { bot.stop(); } catch { /* best effort during teardown */ }
        try {
          bot.off("ready", markReady);
          bot.off("resumed", markReady);
          bot.off("disconnected", onDisconnected);
          bot.off("error", onError);
          bot.off("message", onMessage);
        } catch { /* no-op */ }
      };

      const startResult = bot.start().then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      type Outcome = { kind: "ready" } | { kind: "start"; ok: boolean; error?: unknown } | { kind: "timeout" } | { kind: "aborted" };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let abortHandler: (() => void) | undefined;
      const outcome = await new Promise<Outcome>((resolve) => {
        let settled = false;
        const finish = (value: Outcome) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        void ready.then(() => finish({ kind: "ready" }));
        void startResult.then((result) => finish({ kind: "start", ...result }));
        timer = setTimeout(() => finish({ kind: "timeout" }), connectTimeoutMs);
        timer.unref?.();
        abortHandler = () => finish({ kind: "aborted" });
        if (ctx.signal.aborted) finish({ kind: "aborted" });
        else ctx.signal.addEventListener("abort", abortHandler, { once: true });
      });
      if (timer) clearTimeout(timer);
      if (abortHandler) ctx.signal.removeEventListener("abort", abortHandler);

      if (outcome.kind !== "ready") {
        closed = true;
        if (commitTimer) clearTimeout(commitTimer);
        stopBot();
        let error: Error;
        if (outcome.kind === "start" && outcome.ok === false) {
          error = outcome.error instanceof Error ? outcome.error : new Error("QQ connection failed");
        } else if (outcome.kind === "timeout") {
          error = new Error("QQ connection timed out");
        } else if (outcome.kind === "aborted") {
          error = new Error("QQ connection aborted");
        } else {
          error = new Error("QQ connection ended before READY");
        }
        if (!ctx.signal.aborted) {
          const reason = outcome.kind === "start" && outcome.ok === false
            ? classifyQqConnectError(outcome.error)
            : "network";
          state.lastError = reason;
          ctx.disconnect(reason);
        }
        throw error;
      }

      const currentBot = bot;
      const instanceKey = qqTypingKey(ctx.instance);
      let typingRuns = qqTypingRuns.get(instanceKey);
      if (!typingRuns) {
        typingRuns = new Map();
        qqTypingRuns.set(instanceKey, typingRuns);
      }
      const activeRuns = typingRuns;
      const clearTypingFor = (message: OutboundMessage) => {
        for (const [runId, entry] of [...activeRuns]) {
          const match = message.replyTo
            ? entry.eventId === message.replyTo
            : entry.chatId === message.target.chatId;
          if (match) stopQqTypingRun(activeRuns, runId);
        }
      };
      return {
        async send(message: OutboundMessage): Promise<DeliveryResult> {
          const blocked = (): DeliveryResult | undefined => {
            if (closed || ctx.signal.aborted) return failed("disconnected");
            if (message.isCurrent && !message.isCurrent()) return failed("revoked");
            return undefined;
          };
          const initial = blocked();
          if (initial) return initial;
          if (message.target.kind !== "direct" && message.target.kind !== "group") {
            return failed("unsupported_target");
          }
          if (message.attachments && message.attachments.length > 1) return failed("qq_attachments_unsupported");
          const text = typeof message.text === "string" ? message.text : "";
          if (!message.attachments?.length && !text.trim()) return failed("missing_content");
          const deliveryId = typeof message.deliveryId === "string" ? message.deliveryId : "";
          if (!deliveryId) return failed("missing_delivery_id");

          const deliveryBase = deliveryId.replace(/-\d+$/, "");
          const part = deliveryBase !== deliveryId;
          let anchor = message.replyTo ? state.anchors.get(message.replyTo) : undefined;
          if (!anchor && part) anchor = state.deliveryAnchors.get(deliveryBase);
          if (!anchor) {
            return failed(message.replyTo ? "qq_reply_target_unavailable" : "qq_active_not_supported");
          }
          if (Date.now() - anchor.at > PASSIVE_REPLY_WINDOW_MS) return failed("qq_reply_expired");
          if (anchor.kind !== message.target.kind || anchor.chatId !== message.target.chatId) {
            return failed("qq_reply_target_mismatch");
          }
          if (part) state.deliveryAnchors.set(deliveryBase, anchor);

          const seq = stableMsgSeq(deliveryId);
          const used = state.replySeqs.get(anchor.msgId) ?? new Set<number>();
          // Ordinary group replies allow 5 per inbound message. The 50-reply
          // allowance for admin-owned groups is not wired (no reliable bot-role
          // signal in the event); stay conservative instead of guessing.
          const limit = message.target.kind === "group" ? 5 : 4;
          if (!used.has(seq) && used.size >= limit) return failed("qq_passive_reply_limit");
          used.add(seq);
          state.replySeqs.set(anchor.msgId, used);

          const scope = message.target.kind === "direct" ? "c2c" as const : "group" as const;
          const replyTarget: ReplyTarget = {
            scope, targetId: message.target.chatId, msgId: anchor.msgId,
          };
          const apiError = (error: unknown): DeliveryResult => classifySendError(error, sdk);
          try {
            if (message.attachments?.length) {
              const attachment = message.attachments[0];
              const fileType = isQqImageAttachment(attachment) ? sdk.MediaFileType.IMAGE : sdk.MediaFileType.FILE;
              if (attachment.bytes.byteLength > sdk.getMaxUploadSize(fileType)) {
                return failed("qq_attachment_too_large");
              }
              let upload: Awaited<ReturnType<QQBotInstance["uploadMedia"]>>;
              try {
                upload = await currentBot.uploadMedia({
                  target: replyTarget,
                  fileType,
                  buffer: Buffer.from(attachment.bytes),
                  fileName: attachment.name,
                  srvSendMsg: false,
                });
              } catch (error) {
                if (error instanceof sdk.ApiError) return apiError(error);
                return failed("qq_upload_failed");
              }
              const uploadBody = (upload && typeof upload === "object" ? upload : {}) as Record<string, unknown>;
              if (typeof uploadBody.file_info !== "string" || !uploadBody.file_info.trim()) {
                const code = readBizCode(uploadBody);
                if (code !== undefined) return classifyBizCode(code);
                return failed("qq_upload_failed");
              }
              // Uploading can take seconds. The host may revoke the binding,
              // stop this connection or abort the send while we awaited the
              // platform; never hand the uploaded file to sendRaw in that state.
              // Reuse the host's own current() check (ChannelManager also checks
              // it before the first transport call).
              const stale = blocked();
              if (stale) return stale;
              clearTypingFor(message);
              const body: Record<string, unknown> = {
                msg_type: 7,
                media: { file_info: uploadBody.file_info },
                msg_id: anchor.msgId,
                msg_seq: seq,
              };
              if (text.trim()) body.content = text;
              const response = await currentBot.messageApi.sendRaw(scope, message.target.chatId, currentBot.getCredentials(), body);
              return classifyMessageResponse(response);
            }
            clearTypingFor(message);
            const response = await currentBot.messageApi.sendRaw(scope, message.target.chatId, currentBot.getCredentials(), {
              msg_type: 0, content: text, msg_id: anchor.msgId, msg_seq: seq,
            });
            return classifyMessageResponse(response);
          } catch (error) {
            return apiError(error);
          }
        },
        async close() {
          if (closed) return;
          closed = true;
          if (commitTimer) { clearTimeout(commitTimer); commitTimer = undefined; }
          for (const runId of [...activeRuns.keys()]) stopQqTypingRun(activeRuns, runId);
          if (activeRuns.size === 0) qqTypingRuns.delete(instanceKey);
          stopBot();
        },
        async typing(request: TypingIndicatorRequest, active: boolean) {
          if (!active) {
            stopQqTypingRun(activeRuns, request.runId);
            return;
          }
          if (closed || ctx.signal.aborted || request.target.kind !== "direct") return;
          if (activeRuns.has(request.runId)) return;
          const anchor = request.replyTo ? state.anchors.get(request.replyTo) : undefined;
          if (!anchor || anchor.kind !== "direct" || anchor.chatId !== request.target.chatId) return;
          const sendTyping = () => {
            if (closed || ctx.signal.aborted || !activeRuns.has(request.runId)) return Promise.resolve();
            return currentBot.sendTyping({
              scope: "c2c", targetId: anchor.chatId, msgId: anchor.msgId,
            }, TYPING_INPUT_SECOND).catch(() => undefined);
          };
          const entry: QqTypingRun = {
            eventId: request.replyTo!,
            chatId: anchor.chatId,
            interval: setInterval(() => { void sendTyping(); }, TYPING_REFRESH_MS),
            expiry: setTimeout(() => stopQqTypingRun(activeRuns, request.runId), TYPING_MAX_LIFETIME_MS),
          };
          entry.interval.unref?.();
          entry.expiry.unref?.();
          activeRuns.set(request.runId, entry);
          await sendTyping();
        },
      };
    },
  };
}

function classifySendError(error: unknown, sdk: QqSdk): DeliveryResult {
  if (error instanceof sdk.ApiError) {
    if (error.httpStatus === 0) return { status: "unknown", code: "no_receipt" };
    if (error.httpStatus === 429 || error.httpStatus >= 500 || error.bizCode === 100001) {
      return failed("qq_rate_limited", true);
    }
    if (error.httpStatus === 401 || error.bizCode === 40011027) return failed("qq_unauthorized");
    if (typeof error.bizCode === "number") return classifyBizCode(error.bizCode);
    return failed("qq_" + (error.httpStatus ?? "send_failed"));
  }
  // A thrown transport error after a possible send is an unknown receipt. The
  // delivery layer stops automatic retries for unknown outcomes.
  return { status: "unknown", code: "no_receipt" };
}

function classifyBizCode(code: number): DeliveryResult {
  if (code === 100001) return failed("qq_rate_limited", true);
  if (code === 40011027) return failed("qq_unauthorized");
  if (code === 40034005) return failed("qq_reply_expired");
  if (code === 40054013) return failed("qq_user_rejected_active");
  if (code === 40034105) return failed("qq_group_active_disabled");
  return failed("qq_" + code);
}

// Some QQ OpenAPI errors are returned as HTTP 200 with `err_code`/`code` in the
// body. SDK 1.1.0 treats any 2xx JSON as success, so the adapter must verify a
// real message id and surface an explicit failure instead of claiming accepted.
function classifyMessageResponse(response: unknown): DeliveryResult {
  const body = (response && typeof response === "object" ? response : {}) as Record<string, unknown>;
  const id = body.id;
  if (typeof id === "string" && id.trim()) return { status: "accepted", receiptId: id };
  const code = readBizCode(body);
  if (code !== undefined) return classifyBizCode(code);
  return { status: "unknown", code: "no_receipt" };
}

// QQ can report a business error in a 2xx JSON body as err_code/code/biz_code.
function readBizCode(body: Record<string, unknown>): number | undefined {
  const raw = body.err_code ?? body.code ?? body.biz_code;
  const code = typeof raw === "number" ? raw :
    typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isFinite(code) && code !== 0 ? code : undefined;
}
