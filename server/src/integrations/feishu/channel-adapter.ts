import { createHash } from "node:crypto";
import type {
  AdapterContext, ChannelAdapter, ChannelMenu, ChannelTarget, DeliveryResult, DisconnectReason,
  InboundMessage, OutboundMessage, PendingAttachment, TypingIndicatorRequest,
} from "@ui-chat-mira/pi-channel";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";
import { pendingMedia, safeFileName } from "./media.js";
import { clip, normalizeMentions, renderMentions } from "./mentions.js";
import { connectFeishuHistory } from "./history.js";
import {
  APP_ID_PATTERN, CHAT_ID_PATTERN, OPEN_ID_PATTERN, SEND_FORBIDDEN_CODES, SEND_RETRYABLE_CODES,
  businessCode, classifyConnectError, connectReasonFromCode, createBoundedHttpInstance, errorStatus,
  loadLarkSdk, silentLogger, type LarkClientLike, type LarkWsClientLike, type LoadLarkSdk,
} from "./sdk.js";

export interface FeishuAdapterOptions {
  domain?: "feishu" | "lark";
  loadSdk?: LoadLarkSdk;
  httpTimeoutMs?: number;
  connectTimeoutMs?: number;
  statusPollMs?: number;
  pingTimeoutSec?: number;
  authenticated?(): void;
  report?(error: string | null): void;
}

type ReplyContext = { messageId: string; target: ChannelTarget };
type MenuButton = { label: string; key: string };

const MAP_LIMIT = 512;
const MAX_BUTTONS = 30;
const TYPING_EMOJI_TYPE = "Typing";
const TYPING_MAX_LIFETIME_MS = 15 * 60_000;
const TYPING_CLEANUP_TIMEOUT_MS = 3_000;

interface FeishuTypingRun {
  eventId: string;
  chatId: string;
  messageId: string;
  reactionId?: string;
  expiry: ReturnType<typeof setTimeout>;
}

// Reactions live on Feishu's servers across WebSocket reconnects, so active
// handles are indexed per instance and cleaned by runId before replies or stop.
const feishuTypingRuns = new Map<string, Map<string, FeishuTypingRun>>();

function feishuTypingKey(instance: AdapterContext["instance"]) {
  return `${instance.accountId}:${instance.instanceId}`;
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(undefined); },
    );
  });
}

async function deleteFeishuReaction(client: LarkClientLike, messageId: string, reactionId: string) {
  if (!client.im.messageReaction) return;
  await withDeadline(client.im.messageReaction.delete({
    path: { message_id: messageId, reaction_id: reactionId },
  }).catch(() => undefined), TYPING_CLEANUP_TIMEOUT_MS);
}

async function stopFeishuTypingRun(runs: Map<string, FeishuTypingRun> | undefined, client: LarkClientLike, runId: string) {
  const entry = runs?.get(runId);
  if (!runs || !entry) return;
  runs.delete(runId);
  clearTimeout(entry.expiry);
  if (entry.reactionId) await deleteFeishuReaction(client, entry.messageId, entry.reactionId);
}

const failed = (code: string, retryable = false): DeliveryResult => ({ status: "failed", code, retryable });
const unknownReceipt = (): DeliveryResult => ({ status: "unknown", code: "no_receipt" });

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value === value.trim() && !value.includes("\0");
}

function setLru<K, V>(map: Map<K, V>, key: K, value: V) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAP_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

const topicKey = (target: ChannelTarget) => target.chatId + "\0" + (target.topicId ?? "");

function sameTarget(a: ChannelTarget, b: ChannelTarget) {
  return a.kind === b.kind && a.chatId === b.chatId && (a.topicId ?? "") === (b.topicId ?? "");
}

export { normalizeMentions, renderMentions } from "./mentions.js";

function card(menu: ChannelMenu): Record<string, unknown> {
  const buttons = menu.buttons;
  const rows: MenuButton[][] = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(buttons.slice(i, i + 5));
  const detail = clip(menu.detail ?? "", 3000);
  return {
    config: { wide_screen_mode: true, enable_forward: false },
    header: { title: { tag: "plain_text", content: clip(menu.title || "Mira", 50) }, template: "blue" },
    elements: [
      ...(detail ? [{ tag: "div", text: { tag: "plain_text", content: detail } }] : []),
      ...rows.map(row => ({
        tag: "action",
        actions: row.map(button => ({
          tag: "button",
          text: { tag: "plain_text", content: clip(button.label || button.key, 40) },
          type: "default",
          value: { menuId: menu.id, key: button.key },
        })),
      })),
    ],
  };
}

function feishuFileType(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "opus": return "opus";
    case "mp4": return "mp4";
    case "pdf": return "pdf";
    case "doc": case "docx": return "doc";
    case "xls": case "xlsx": return "xls";
    case "ppt": case "pptx": return "ppt";
    default: return "stream";
  }
}

function eventEnvelope(data: unknown): { header: Record<string, unknown>; body: Record<string, unknown> } | undefined {
  if (!isRecord(data)) return;
  return {
    header: isRecord(data.header) ? data.header : data,
    body: isRecord(data.event) ? data.event : data,
  };
}

interface NormalizedInput {
  message: InboundMessage;
  openChatId: string;
  messageId: string;
  replyMessageId: string;
}

function normalizeMessage(
  data: unknown, appId: string, botOpenId: string | undefined, client: LarkClientLike,
): NormalizedInput | undefined {
  const envelope = eventEnvelope(data);
  if (!envelope) return;
  const { header, body } = envelope;
  if (typeof header.event_type === "string" && header.event_type !== "im.message.receive_v1") return;
  if (typeof header.app_id === "string" && header.app_id !== appId) return;
  const sender = isRecord(body.sender) ? body.sender : undefined;
  const message = isRecord(body.message) ? body.message : undefined;
  // Ignore bot/app/self messages and any sender without a user identity.
  if (!sender || sender.sender_type !== "user" || !message) return;
  const senderId = isRecord(sender.sender_id) ? sender.sender_id.open_id : undefined;
  if (typeof senderId !== "string" || !OPEN_ID_PATTERN.test(senderId) || senderId === botOpenId) return;
  const messageId = message.message_id;
  const openChatId = message.chat_id;
  if (!validId(messageId) || !validId(openChatId)) return;
  const chatType = message.chat_type;
  if (chatType !== "p2p" && chatType !== "group") return;
  const group = chatType === "group";
  const mentions = normalizeMentions(message.mentions);
  // Group admission requires a verified bot identity and an explicit @ of this bot.
  // Non-mentions and mentions of other bots are dropped before host inbox admission.
  if (group && (!botOpenId || !mentions.some(item => item.openId === botOpenId))) return;

  const topicId = typeof message.thread_id === "string" && message.thread_id.trim() ? message.thread_id : undefined;
  if (topicId !== undefined && !validId(topicId)) return;
  if (group && !CHAT_ID_PATTERN.test(openChatId)) return;
  const target: ChannelTarget = group
    ? { kind: "group", chatId: openChatId, ...(topicId ? { topicId } : {}) }
    : { kind: "direct", chatId: senderId };

  const messageType = message.message_type;
  if (typeof message.content !== "string") return;
  let content: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(message.content);
    if (!isRecord(parsed)) return;
    content = parsed;
  } catch {
    return;
  }

  let text = "";
  let standaloneText: boolean | undefined;
  const attachments: PendingAttachment[] = [];
  if (messageType === "text") {
    if (typeof content.text !== "string") return;
    text = renderMentions(content.text, mentions, botOpenId);
    standaloneText = !message.parent_id && !message.root_id;
  } else if (messageType === "image") {
    if (typeof content.image_key !== "string" || !content.image_key) return;
    attachments.push(pendingMedia(client, "image", messageId, content.image_key));
  } else if (messageType === "file") {
    if (typeof content.file_key !== "string" || !content.file_key) return;
    const fileName = typeof content.file_name === "string" ? content.file_name : undefined;
    attachments.push(pendingMedia(client, "file", messageId, content.file_key, fileName));
  } else {
    return;
  }
  if (!text && !attachments.length) return;

  return {
    message: {
      eventId: messageId, senderId, text, mentioned: group, target,
      ...(standaloneText !== undefined ? { standaloneText } : {}),
      ...(attachments.length ? { attachments } : {}),
    },
    openChatId, messageId, replyMessageId: messageId,
  };
}

function normalizeCardClick(
  data: unknown, appId: string, targetByMessageId: Map<string, ChannelTarget>,
  chatKinds: Map<string, "direct" | "group">,
): (InboundMessage & { openChatId?: string; replyMessageId: string }) | undefined {
  const envelope = eventEnvelope(data);
  if (!envelope) return;
  const { header, body } = envelope;
  if (typeof header.event_type === "string" && header.event_type !== "card.action.trigger") return;
  if (typeof header.app_id === "string" && header.app_id !== appId) return;
  const operator = isRecord(body.operator) ? body.operator : undefined;
  const senderId = operator?.open_id;
  if (typeof senderId !== "string" || !OPEN_ID_PATTERN.test(senderId)) return;
  const action = isRecord(body.action) ? body.action : undefined;
  if (!action || (typeof action.tag === "string" && action.tag !== "button")) return;
  const value = isRecord(action.value) ? action.value : undefined;
  const menuId = value?.menuId;
  const key = value?.key;
  if (typeof menuId !== "string" || !menuId || menuId.length > 128 ||
      typeof key !== "string" || !key || key.length > 128) return;
  const context = isRecord(body.context) ? body.context : undefined;
  const rawMessageId = context?.open_message_id ?? body.open_message_id;
  const rawChatId = context?.open_chat_id ?? body.open_chat_id;
  if (typeof rawMessageId !== "string" || !validId(rawMessageId)) return;
  const openChatId = typeof rawChatId === "string" && rawChatId ? rawChatId : undefined;

  const cached = targetByMessageId.get(rawMessageId);
  if (cached?.kind === "direct" && cached.chatId !== senderId) return;
  if (cached?.kind === "group" && openChatId && cached.chatId !== openChatId) return;
  const kind = cached?.kind ?? (openChatId ? chatKinds.get(openChatId) : undefined);
  // Never guess chat kind for an unknown chat: misclassifying a group card click
  // as direct would address the clicker, or vice versa.
  if (!kind) return;
  let chatId: string;
  if (kind === "direct") {
    chatId = senderId;
  } else {
    const groupChatId = openChatId && CHAT_ID_PATTERN.test(openChatId) ? openChatId
      : cached?.kind === "group" ? cached.chatId : undefined;
    if (!groupChatId) return;
    chatId = groupChatId;
  }
  const topicId = kind === "group" && cached?.kind === "group" &&
    cached.chatId === chatId ? cached.topicId : undefined;
  const target: ChannelTarget = { kind, chatId, ...(topicId ? { topicId } : {}) };
  const headerEventId = typeof header.event_id === "string" && header.event_id ? header.event_id : undefined;
  const eventId = "card:" + (headerEventId ?? createHash("sha256")
    .update(JSON.stringify([rawMessageId, senderId, menuId, key])).digest("hex").slice(0, 32));

  return {
    eventId, senderId, text: "", mentioned: kind === "group", target,
    action: { menuId, key }, replyMessageId: rawMessageId,
    ...(openChatId ? { openChatId } : {}),
  };
}

function rejectionResult(code: number | undefined, httpStatus: number | undefined): DeliveryResult {
  if ((code !== undefined && SEND_RETRYABLE_CODES.has(code)) || httpStatus === 429) {
    return failed("rate_limited", true);
  }
  if ((code !== undefined && SEND_FORBIDDEN_CODES.has(code)) || httpStatus === 403 || httpStatus === 401) {
    return failed("forbidden");
  }
  if (code !== undefined) return failed("feishu_" + code);
  if (httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500) return failed("http_" + httpStatus);
  return unknownReceipt();
}

async function deliver(
  client: LarkClientLike, ctx: AdapterContext, message: OutboundMessage,
  replies: Map<string, ReplyContext>, targetByMessageId: Map<string, ChannelTarget>,
  topicAnchors: Map<string, string>, chatKinds: Map<string, "direct" | "group">,
): Promise<DeliveryResult> {
  const { target, text, attachments = [], replyTo } = message;
  if (ctx.signal.aborted) return failed("disconnected");
  if (!validId(target.chatId)) return failed("invalid_target");
  if (target.kind === "direct") {
    if (!OPEN_ID_PATTERN.test(target.chatId) || target.topicId) return failed("invalid_target");
  } else if (target.kind === "group") {
    if (!CHAT_ID_PATTERN.test(target.chatId)) return failed("invalid_target");
  } else return failed("invalid_target");

  if (attachments.length > 1 || (!message.menu && attachments.length && text)) return failed("send_one_part");
  if (message.menu && (!message.menu.id || message.menu.id.length > 128 ||
      !message.menu.buttons.length || message.menu.buttons.length > MAX_BUTTONS ||
      message.menu.buttons.some(button => !button.key || button.key.length > 128))) return failed("invalid_menu_size");

  // Resolve the reply anchor and verify it belongs to the requested target.
  const reply = replyTo ? replies.get(replyTo) : undefined;
  if (reply && !sameTarget(reply.target, target)) return failed("reply_target_mismatch");
  let anchorMessageId = reply?.messageId;
  if (!anchorMessageId && replyTo) {
    const known = targetByMessageId.get(replyTo);
    if (known && !sameTarget(known, target)) return failed("reply_target_mismatch");
    if (known) anchorMessageId = replyTo;
  }
  if (!anchorMessageId && target.topicId) anchorMessageId = topicAnchors.get(topicKey(target));
  // Feishu create cannot post into an existing topic thread; never fall back to
  // the top-level group when a topic anchor is unavailable.
  if (target.topicId && !anchorMessageId) return failed("topic_unavailable");

  const uuid = createHash("sha256").update("mira-feishu-delivery:" + message.deliveryId).digest("hex").slice(0, 32);
  let msgType: string;
  let content: string;

  if (message.menu) {
    msgType = "interactive";
    content = JSON.stringify(card(message.menu));
  } else if (attachments.length) {
    const file = attachments[0];
    if (!file.bytes || !file.bytes.length) return failed("empty_message");
    if (file.bytes.length > MAX_CHAT_ATTACHMENT_BYTES) return failed("file_too_large");
    const isImage = file.mediaType.toLowerCase().startsWith("image/");
    const name = safeFileName(file.name) ?? (isImage ? "image.png" : "file.bin");
    let key: string | undefined;
    try {
      if (isImage) {
        const uploaded = await client.im.image.create({
          data: { image_type: "message", image: Buffer.from(file.bytes) },
        }) as { image_key?: unknown } | null;
        key = typeof uploaded?.image_key === "string" && uploaded.image_key ? uploaded.image_key : undefined;
      } else {
        const uploaded = await client.im.file.create({
          data: { file_type: feishuFileType(name), file_name: name, file: Buffer.from(file.bytes) },
        }) as { file_key?: unknown } | null;
        key = typeof uploaded?.file_key === "string" && uploaded.file_key ? uploaded.file_key : undefined;
      }
    } catch (error) {
      const code = businessCode(error);
      const status = errorStatus(error);
      if ((code !== undefined && SEND_FORBIDDEN_CODES.has(code)) || status === 401 || status === 403) {
        return failed("forbidden");
      }
      if ((code !== undefined && SEND_RETRYABLE_CODES.has(code)) || status === 429) {
        return failed("rate_limited", true);
      }
      // Upload only creates a media token; no chat message was attempted.
      return failed("upload_failed");
    }
    if (!key) return failed("upload_failed");
    // Revalidate immediately before handing off the message to Feishu.
    if (ctx.signal.aborted) return failed("disconnected");
    if (message.isCurrent && !message.isCurrent()) return failed("revoked");
    msgType = isImage ? "image" : "file";
    content = JSON.stringify(isImage ? { image_key: key } : { file_key: key });
  } else {
    if (typeof text !== "string" || !text.trim()) return failed("empty_message");
    msgType = "text";
    content = JSON.stringify({ text });
  }

  if (ctx.signal.aborted) return failed("disconnected");
  if (!message.menu && !attachments.length && message.isCurrent && !message.isCurrent()) return failed("revoked");

  try {
    const res = anchorMessageId
      ? await client.im.message.reply({
          path: { message_id: anchorMessageId },
          data: { msg_type: msgType, content, uuid, ...(target.topicId ? { reply_in_thread: true } : {}) },
        }) as Record<string, unknown> | null
      : await client.im.message.create({
          params: { receive_id_type: target.kind === "direct" ? "open_id" : "chat_id" },
          data: {
            receive_id: target.chatId, msg_type: msgType, content, uuid,
          },
        }) as Record<string, unknown> | null;
    if (ctx.signal.aborted) return unknownReceipt();
    const code = typeof res?.code === "number" ? res.code : undefined;
    const data = isRecord(res?.data) ? res.data : undefined;
    const receiptId = typeof data?.message_id === "string" && data.message_id ? data.message_id : undefined;
    if (code === 0 || (code === undefined && receiptId)) {
      if (!receiptId) return unknownReceipt();
      setLru(targetByMessageId, receiptId, target);
      if (target.topicId) setLru(topicAnchors, topicKey(target), receiptId);
      if (typeof data?.chat_id === "string" && data.chat_id) setLru(chatKinds, data.chat_id, target.kind);
      return { status: "accepted", receiptId };
    }
    if (code !== undefined) return rejectionResult(code, undefined);
    // code === 0 without message_id or malformed body: outcome is unconfirmed.
    return unknownReceipt();
  } catch (error) {
    // Definite business/HTTP rejection vs transport uncertainty. Never turn a
    // lost receipt (timeout, reset, 5xx, missing code) into a retryable failure.
    const code = businessCode(error);
    const status = errorStatus(error);
    if (status !== undefined && status >= 500) return unknownReceipt();
    if (code !== undefined || status === 429 || (status !== undefined && status >= 400 && status < 500)) {
      return rejectionResult(code, status);
    }
    return unknownReceipt();
  }
}

export function feishuAdapter(options: (ctx: AdapterContext) => FeishuAdapterOptions): ChannelAdapter {
  return {
    async connect(ctx) {
      const config = options(ctx);
      const appId = ctx.instance.instanceId;
      const failSetup = (reason: DisconnectReason): never => {
        if (!ctx.signal.aborted) ctx.disconnect(reason);
        throw new Error("Feishu connect failed: " + reason);
      };
      if (!APP_ID_PATTERN.test(appId) || (ctx.instance.botId && ctx.instance.botId !== appId)) {
        return failSetup("configuration");
      }

      let secret: string;
      try {
        secret = await ctx.getCredential();
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return failSetup("configuration");
      }
      if (typeof secret !== "string" || !secret || secret.length > 256 || /\s/.test(secret)) {
        return failSetup("configuration");
      }

      const domainName = config.domain === "lark" ? "lark" : "feishu";
      const httpTimeoutMs = config.httpTimeoutMs ?? 20_000;
      const connectTimeoutMs = config.connectTimeoutMs ?? 15_000;
      const statusPollMs = config.statusPollMs ?? 5_000;

      const replies = new Map<string, ReplyContext>();
      const targetByMessageId = new Map<string, ChannelTarget>();
      const topicAnchors = new Map<string, string>();
      const chatKinds = new Map<string, "direct" | "group">();

      let closed = false;
      let ready = false;
      let botOpenId: string | undefined;
      let wsClient: LarkWsClientLike | undefined;
      let pollTimer: ReturnType<typeof setInterval> | undefined;
      let unregisterHistory: (() => void) | undefined;
      let larkClient: LarkClientLike | undefined;

      const typingKey = feishuTypingKey(ctx.instance);
      // A reaction lives on Feishu's side, so stopping the channel must retire
      // its handles explicitly; otherwise a stale "typing" marker survives the
      // stop (and any process restart) until the 15-minute safety expiry.
      const retireTyping = async () => {
        const runs = feishuTypingRuns.get(typingKey);
        if (!runs) return;
        const active = larkClient;
        if (active) await Promise.all([...runs.keys()].map(runId => stopFeishuTypingRun(runs, active, runId)));
        else {
          // No client handle (connect never completed): drop handles and timers.
          for (const runId of [...runs.keys()]) {
            const entry = runs.get(runId);
            if (entry) clearTimeout(entry.expiry);
            runs.delete(runId);
          }
        }
        if (runs.size === 0) feishuTypingRuns.delete(typingKey);
      };
      const close = () => {
        if (closed) return;
        closed = true;
        ready = false;
        unregisterHistory?.();
        unregisterHistory = undefined;
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = undefined;
        ctx.signal.removeEventListener("abort", close);
        try { wsClient?.close({ force: true }); } catch { /* best-effort close */ }
        replies.clear();
        targetByMessageId.clear();
        topicAnchors.clear();
        chatKinds.clear();
      };
      ctx.signal.addEventListener("abort", close, { once: true });

      const onCardAction = (data: unknown) => {
        // Ack immediately: WSClient sends the frame ack after this returns.
        // Host work (which can exceed Feishu's callback window) runs in background.
        void (async () => {
          if (!ready || closed || ctx.signal.aborted) return;
          const click = normalizeCardClick(data, appId, targetByMessageId, chatKinds);
          if (!click || replies.has(click.eventId)) return;
          setLru(replies, click.eventId, { messageId: click.replyMessageId, target: click.target });
          setLru(targetByMessageId, click.replyMessageId, click.target);
          if (click.openChatId) setLru(chatKinds, click.openChatId, click.target.kind);
          await ctx.receive(click);
        })().catch(() => {
          if (!closed && !ctx.signal.aborted) config.report?.("receive_failed");
        });
        return {};
      };

      try {
        ctx.signal.throwIfAborted();
        const sdk = await (config.loadSdk ?? loadLarkSdk)();
        ctx.signal.throwIfAborted();
        const domain = domainName === "lark" ? sdk.Domain.Lark : sdk.Domain.Feishu;
        const httpInstance = createBoundedHttpInstance(sdk.defaultHttpInstance, httpTimeoutMs);
        const client = new sdk.Client({
          appId, appSecret: secret, appType: sdk.AppType.SelfBuild, domain,
          // The SDK's global cache keys by appId alone, including across secret rotation.
          cache: new sdk.DefaultCache(),
          logger: silentLogger, loggerLevel: sdk.LoggerLevel.error, httpInstance,
        }) as unknown as LarkClientLike;
        larkClient = client;

        const onMessageEvent = (data: unknown) => {
          void (async () => {
            if (!ready || closed || ctx.signal.aborted) return;
            const incoming = normalizeMessage(data, appId, botOpenId, client);
            if (!incoming || replies.has(incoming.message.eventId)) return;
            setLru(chatKinds, incoming.openChatId, incoming.message.target.kind);
            setLru(targetByMessageId, incoming.messageId, incoming.message.target);
            setLru(replies, incoming.message.eventId, { messageId: incoming.replyMessageId, target: incoming.message.target });
            if (incoming.message.target.topicId) {
              setLru(topicAnchors, topicKey(incoming.message.target), incoming.replyMessageId);
            }
            await ctx.receive(incoming.message);
          })().catch(() => {
            if (!closed && !ctx.signal.aborted) config.report?.("receive_failed");
          });
          return {};
        };

        // Probe bot identity before opening the socket so group mentions can be
        // verified from the first delivered frame.
        let res: Record<string, unknown> | null = null;
        try {
          res = await client.request({
            method: "GET", url: "/open-apis/bot/v3/info", signal: ctx.signal,
          }) as Record<string, unknown> | null;
        } catch (error) {
          if (ctx.signal.aborted) throw error;
          failSetup(classifyConnectError(error));
        }
        ctx.signal.throwIfAborted();
        const code = typeof res?.code === "number" ? res.code : undefined;
        const bot = isRecord(res?.bot) ? res.bot : undefined;
        const openId = typeof bot?.open_id === "string" ? bot.open_id : "";
        if (code !== 0 || !OPEN_ID_PATTERN.test(openId)) {
          failSetup(connectReasonFromCode(code));
        }
        botOpenId = openId;

        const dispatcher = new sdk.EventDispatcher({ logger: silentLogger, loggerLevel: sdk.LoggerLevel.error })
          .register({
            "im.message.receive_v1": onMessageEvent,
            "card.action.trigger": onCardAction,
          });

        ctx.signal.throwIfAborted();
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            if (!ctx.signal.aborted) ctx.disconnect("network");
            reject(new Error("Feishu connect failed: network"));
          }, connectTimeoutMs);
          const abort = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error("Feishu connect stopped"));
          };
          ctx.signal.addEventListener("abort", abort, { once: true });
          const cleanup = () => {
            clearTimeout(timer);
            ctx.signal.removeEventListener("abort", abort);
          };
          const handleRuntimeError = (error: unknown) => {
            if (closed || ctx.signal.aborted) return;
            ctx.disconnect(classifyConnectError(error));
          };
          try {
            wsClient = new sdk.WSClient({
              appId, appSecret: secret, domain, httpInstance,
              logger: silentLogger, loggerLevel: sdk.LoggerLevel.error,
              autoReconnect: false, handshakeTimeoutMs: Math.min(connectTimeoutMs, 15_000),
              ...(config.pingTimeoutSec ? { wsConfig: { pingTimeout: config.pingTimeoutSec } } : {}),
              onReady: () => {
                if (settled || closed || ctx.signal.aborted) return;
                settled = true;
                cleanup();
                ready = true;
                resolve();
              },
              onError: (error: unknown) => {
                if (closed || ctx.signal.aborted) return;
                if (settled) {
                  handleRuntimeError(error);
                  return;
                }
                settled = true;
                cleanup();
                const reason = classifyConnectError(error);
                ctx.disconnect(reason);
                reject(new Error("Feishu connect failed: " + reason));
              },
            }) as unknown as LarkWsClientLike;
          } catch (error) {
            settled = true;
            cleanup();
            if (!ctx.signal.aborted) ctx.disconnect("configuration");
            reject(error);
            return;
          }
          const clientInstance = wsClient;
          void Promise.resolve(clientInstance.start({ eventDispatcher: dispatcher })).catch((error: unknown) => {
            if (settled || closed || ctx.signal.aborted) return;
            settled = true;
            cleanup();
            const reason = classifyConnectError(error);
            ctx.disconnect(reason);
            reject(new Error("Feishu connect failed: " + reason));
          });
        });

        ctx.signal.throwIfAborted();
        unregisterHistory = connectFeishuHistory(Number(ctx.instance.accountId), appId, {
          client,
          signal: ctx.signal,
          isReady: () => !closed && ready && !ctx.signal.aborted,
        });
        // With autoReconnect disabled, post-connect socket close leaves the SDK
        // in non-connected state without onError. Poll state and hand network
        // recovery to the channel manager's bounded backoff.
        const activeWs = wsClient as LarkWsClientLike | undefined;
        if (activeWs && typeof activeWs.getConnectionStatus === "function") {
          pollTimer = setInterval(() => {
            if (closed || ctx.signal.aborted) return;
            let state: string;
            try {
              state = activeWs.getConnectionStatus!().state;
            } catch {
              return;
            }
            if (state !== "connected") {
              ctx.disconnect("network");
              close();
            }
          }, statusPollMs);
          pollTimer.unref?.();
        }
        config.authenticated?.();

        return {
          async close() {
            await retireTyping();
            close();
          },
          async send(message) {
            if (closed || ctx.signal.aborted) return failed("disconnected");
            // Clear the original message's Typing reaction right before its reply.
            const runs = feishuTypingRuns.get(typingKey);
            if (runs) {
              await Promise.all([...runs.keys()].filter(runId => {
                const entry = runs.get(runId);
                return entry && (message.replyTo
                  ? entry.eventId === message.replyTo
                  : entry.chatId === message.target.chatId);
              }).map(runId => stopFeishuTypingRun(runs, client, runId)));
            }
            const result = await deliver(client, ctx, message, replies, targetByMessageId, topicAnchors, chatKinds);
            if (!closed && !ctx.signal.aborted) config.report?.(result.status === "accepted" ? null : result.code);
            return result;
          },
          async typing(request: TypingIndicatorRequest, active: boolean) {
            const key = typingKey;
            let runs = feishuTypingRuns.get(key);
            if (!active) {
              await stopFeishuTypingRun(runs, client, request.runId);
              if (runs && runs.size === 0) feishuTypingRuns.delete(key);
              return;
            }
            if (closed || ctx.signal.aborted || !client.im.messageReaction || !request.replyTo ||
                !validId(request.replyTo) || runs?.has(request.runId)) return;
            if (!runs) {
              runs = new Map();
              feishuTypingRuns.set(key, runs);
            }
            const store = runs;
            const eventId = request.replyTo;
            const expiry = setTimeout(() => {
              void stopFeishuTypingRun(store, client, request.runId);
            }, TYPING_MAX_LIFETIME_MS);
            expiry.unref?.();
            const entry: FeishuTypingRun = {
              eventId, chatId: request.target.chatId, messageId: eventId, expiry,
            };
            store.set(request.runId, entry);
            const response = await withDeadline(client.im.messageReaction!.create({
              path: { message_id: eventId },
              data: { reaction_type: { emoji_type: TYPING_EMOJI_TYPE } },
            }).catch(() => undefined), 5_000) as { code?: number; data?: { reaction_id?: unknown } } | undefined;
            const reactionId = response && (response.code === undefined || response.code === 0) &&
              typeof response.data?.reaction_id === "string" ? response.data.reaction_id : undefined;
            if (!reactionId) return;
            // The task may have finished while create() was in flight.
            if (store.get(request.runId) !== entry || closed || ctx.signal.aborted) {
              await deleteFeishuReaction(client, eventId, reactionId);
              return;
            }
            entry.reactionId = reactionId;
          },
        };
      } catch (error) {
        close();
        throw error;
      }
    },
  };
}
