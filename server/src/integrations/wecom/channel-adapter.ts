import { randomUUID } from "node:crypto";
import type {
  AdapterContext, ChannelAdapter, ChannelMenu, ChannelTarget, DeliveryResult, InboundMessage, OutboundMessage, PendingAttachment,
} from "@ui-chat-mira/pi-channel";
import { pendingMedia } from "./media.js";
import type { BaseMessage, EventMessageWith, TemplateCard, TemplateCardEventData, FileContent, MixedContent, WSClient, WSClientOptions, WsFrame, WsFrameHeaders } from "@wecom/aibot-node-sdk";

export type CreateClient = (options: WSClientOptions) => Promise<WSClient>;
export const loadClient: CreateClient = async options => {
  const { WSClient } = await import("@wecom/aibot-node-sdk");
  return new WSClient(options);
};

interface AdapterOptions {
  client: CreateClient;
  mentionName: string;
  replyMode: "stream" | "send";
  authenticated(): void;
  report(error: string | null): void;
}

// SDK diagnostics include raw frames, authentication details and response URLs.
// Only the normalized outcomes below may reach the host.
const logger = { debug() {}, info() {}, warn() {}, error() {} };

function incoming(body: BaseMessage, botId: string, mentionName: string): InboundMessage | undefined {
  const senderId = body.from?.userid;
  if (body.aibotid !== botId || !body.msgid || !senderId) return;
  const group = body.chattype === "group";
  if (!group && body.chattype !== "single") return;
  const chatId = group ? body.chatid : senderId;
  if (!chatId) return;
  const attachments: PendingAttachment[] = [];
  let text = "";
  if (body.msgtype === "text") {
    text = body.text?.content;
    if (body.quote?.msgtype === "file") attachments.push(pendingMedia("file", body.quote.file));
    if (body.quote?.msgtype === "image") attachments.push(pendingMedia("image", body.quote.image));
  } else if (body.msgtype === "image") {
    attachments.push(pendingMedia("image", body.image));
  } else if (body.msgtype === "file") {
    attachments.push(pendingMedia("file", body.file));
  } else if (body.msgtype === "mixed") {
    type MixedPart = MixedContent["msg_item"][number] | { msgtype: "file"; file: FileContent };
    const items: MixedPart[] | undefined = body.mixed?.msg_item;
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (item.msgtype === "text" && typeof item.text?.content === "string") text += item.text.content;
      else if (item.msgtype === "image") attachments.push(pendingMedia("image", item.image));
      else if (item.msgtype === "file") attachments.push(pendingMedia("file", item.file));
      else return;
    }
  } else return;
  if (typeof text !== "string") return;
  text = text.trim();
  if (group) {
    const mention = "@" + (mentionName || botId);
    if (text !== mention && (!text.startsWith(mention) || !/^\s/u.test(text.slice(mention.length)))) return;
    text = text.slice(mention.length).trim();
  }
  if (!text && !attachments.length) return;
  return {
    eventId: body.msgid, senderId, text, mentioned: group,
    ...(attachments.length ? { attachments } : {}),
    target: { kind: group ? "group" : "direct", chatId },
  };
}

function click(body: EventMessageWith<TemplateCardEventData>, botId: string): InboundMessage | undefined {
  const { task_id, event_key } = body.event ?? {};
  const senderId = body.from?.userid;
  if (body.msgtype !== "event" || body.aibotid !== botId || !body.msgid || !senderId ||
      !task_id || !event_key || body.event?.eventtype !== "template_card_event") return;
  const group = body.chattype === "group";
  if (body.chattype !== "single" && !group && (body.chattype !== undefined || body.chatid)) return;
  const chatId = group ? body.chatid : senderId;
  if (!chatId) return;
  return { eventId: "card:" + body.msgid, senderId, text:"", mentioned:group,
    target:{kind:group ? "group" : "direct",chatId}, action:{menuId:task_id,key:event_key} };
}

function card(menu: ChannelMenu): TemplateCard {
  const clip = (s: string, length: number) => Array.from(s).slice(0,length).join("");
  const legends: string[] = [];
  const button_list = menu.buttons.map(({label,key},index) => {
    const long = Array.from(label).length > 10;
    if (long) legends.push((index+1)+". "+clip(label,45));
    return {text:long ? (index+1)+". "+clip(label,7) : label, key, style:1};
  });
  return {
    card_type:"button_interaction", task_id:menu.id,
    main_title:{title:clip(menu.title,26)},
    sub_title_text:[menu.detail,...legends].filter(Boolean).join("\n"),
    button_list,
  };
}

const failed = (code: string): DeliveryResult => ({ status: "failed", code, retryable: false });
const permissionDenied = (code: number) => code === 48001 || code === 48002 || code === 60011;

interface ReplyContext {
  frame: WsFrameHeaders;
  target: ChannelTarget;
  actor:string;
  menuId?:string;
}

async function deliver(
  client: WSClient, ctx: AdapterContext, mode: AdapterOptions["replyMode"],
  message: OutboundMessage, replies: Map<string, ReplyContext>,
): Promise<DeliveryResult> {
  const { target, text, attachments = [], replyTo } = message;
  const reply = replyTo ? replies.get(replyTo) : undefined;
  if (ctx.signal.aborted) return failed("disconnected");
  if (target.topicId || !target.chatId.trim()) return failed("invalid_target");
  if (replyTo && (!reply || reply.target.chatId !== target.chatId || reply.target.kind !== target.kind)) {
    return failed("reply_target_mismatch");
  }
  if (attachments.length > 1 || (attachments.length && text)) return failed("send_one_part");
  let uploading = false;
  try {
    let receipt: WsFrame;
    const file = attachments[0];
    if (message.menu || reply?.menuId) {
      if (!reply || file || (reply.menuId && message.menu && reply.menuId !== message.menu.id))
        return failed("invalid_menu_target");
      if (message.menu && (!message.menu.buttons.length || message.menu.buttons.length > 6))
        return failed("invalid_menu_size");
      const view: TemplateCard = message.menu ? card(message.menu) : {
        card_type:"text_notice", task_id:reply.menuId, main_title:{title:"Mira"},
        sub_title_text:text, card_action:{type:0},
      };
      receipt = reply.menuId ? await client.updateTemplateCard(reply.frame,view,[reply.actor])
        : await client.replyTemplateCard(reply.frame,view);
    } else if (file) {
      uploading = true;
      const upload = await client.uploadMedia(Buffer.from(file.bytes), { type: "file", filename: file.name });
      if (!upload.media_id) return failed("upload_failed");
      if (ctx.signal.aborted) return failed("disconnected");
      if (message.isCurrent && !message.isCurrent()) return failed("revoked");
      uploading = false;
      receipt = reply && mode === "stream"
        ? await client.replyMedia(reply.frame, "file", upload.media_id)
        : await client.sendMediaMessage(target.chatId, "file", upload.media_id);
    } else {
      if (!text?.trim()) return failed("empty_message");
      receipt = reply && mode === "stream"
        ? await client.replyStream(reply.frame, "stream_" + randomUUID(), text, true)
        : await client.sendMessage(target.chatId, { msgtype: "markdown", markdown: { content: text } });
    }
    if (receipt.errcode !== 0) throw receipt;
    return { status: "accepted", receiptId: receipt.headers.req_id };
  } catch (error) {
    // SDK 1.0.7 rejects negative acknowledgements with the actual receipt frame.
    const code = (error as { errcode?: number } | null)?.errcode;
    if (typeof code === "number" && code !== 0) {
      return failed(permissionDenied(code) ? "forbidden" : "wecom_" + code);
    }
    if (uploading) return failed("upload_failed");
    return { status: "unknown", code: "no_receipt" };
  }
}

export function wecomAdapter(options: (ctx: AdapterContext) => AdapterOptions): ChannelAdapter {
  return {
    async connect(ctx) {
      const botId = ctx.instance.botId;
      if (!botId) {
        ctx.disconnect("configuration");
        throw new Error("Missing Bot ID");
      }
      const config = options(ctx);
      const secret = await ctx.getCredential();
      const client = await config.client({
        botId, secret, logger, maxReconnectAttempts: 0, maxAuthFailureAttempts: 0,
      });
      ctx.signal.throwIfAborted();
      const replies = new Map<string, ReplyContext>();
      let ready = false;
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        replies.clear();
        client.removeAllListeners();
        client.disconnect();
      };
      const receive = async (headers: WsFrameHeaders["headers"], message?: InboundMessage) => {
        if (!ready || closed || ctx.signal.aborted || !headers?.req_id) return;
        if (!message || replies.has(message.eventId)) return;
        replies.set(message.eventId, { frame: { headers: { req_id: headers.req_id } }, target: message.target,
          actor:message.senderId, menuId:message.action?.menuId });
        try {
          await ctx.receive(message);
        } finally {
          replies.delete(message.eventId);
        }
      };
      const listen = <T>(normalize: (body: T) => InboundMessage | undefined) => async ({headers,body}: WsFrame<T>) => {
        if (!body || !ready || closed || ctx.signal.aborted) return;
        try {
          await receive(headers,normalize(body));
        } catch {
          if (!ctx.signal.aborted) config.report("receive_failed");
        }
      };
      client.on("message", listen<BaseMessage>(body => incoming(body,botId,config.mentionName)));
      client.on("event.template_card_event", listen<EventMessageWith<TemplateCardEventData>>(body => click(body,botId)));
      client.on("event.disconnected_event", () => ctx.disconnect("configuration"));
      client.on("disconnected", () => ctx.disconnect("network"));
      client.on("error", error => {
        const code = /\(code: (\d+)\)$/.exec(error.message)?.[1];
        if (code && permissionDenied(Number(code))) ctx.disconnect("forbidden");
        else if (error.message.startsWith("Authentication failed:") ||
          ("code" in error && error.code === "WS_AUTH_FAILURE_EXHAUSTED")) ctx.disconnect("unauthorized");
        else ctx.disconnect("network");
      });
      try {
        // Transport open is not authentication. Disabled instances must also
        // be able to interrupt a handshake that never gets an acknowledgement.
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => ctx.disconnect("network"), 15_000);
          const abort = () => {
            clearTimeout(timer);
            reject(new Error("WeCom connection stopped"));
          };
          ctx.signal.addEventListener("abort", abort, { once: true });
          client.once("authenticated", () => {
            clearTimeout(timer);
            ctx.signal.removeEventListener("abort", abort);
            ready = true;
            resolve();
          });
          try { client.connect(); } catch { ctx.disconnect("network"); }
        });
        ctx.signal.throwIfAborted();
        config.authenticated();
      } catch (error) {
        close();
        throw error;
      }
      return {
        async close() { close(); },
        async send(message) {
          const result = await deliver(client, ctx, config.replyMode, message, replies);
          if (!ctx.signal.aborted) config.report(result.status === "accepted" ? null : result.code);
          return result;
        },
      };
    },
  };
}
