import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import type { AdapterContext, ChannelAdapter, DeliveryResult, OutboundMessage } from "@ui-chat-mira/pi-channel";
import { call, field, LinkError, type Packet } from "./api.js";
import { downloadFile, uploadFile } from "./media.js";

interface Session {
  request: typeof fetch;
  peer: string;
  origin: string;
  binding(): string | undefined;
  navigation?(): string | undefined;
  recorded(eventId: string): boolean;
  ignore(eventId: string): void;
  expire(): void;
  ready(): void;
  report(code: string | null): void;
}

const failed = (code: string): DeliveryResult => ({ status: "failed", code, retryable: false });
const reason = (error: unknown) => error instanceof LinkError ? error.code : "receive_failed";

function eventKey(message: Packet) {
  const items: Packet[] = Array.isArray(message.item_list) ? message.item_list : [];
  const id = [message.message_id, ...items.map(item => item?.msg_id), message.client_id]
    .map(field).find(value => value && value !== "0");
  if (id) return id;
  if (field(message.seq)) return "seq:" + message.seq;
  throw new LinkError("missing_message_id");
}

async function receive(ctx: AdapterContext, session: Session, packet: Packet) {
  const { peer } = session;
  if (packet.from_user_id !== peer || packet.message_type !== 1 || packet.group_id ||
      (packet.to_user_id && packet.to_user_id !== ctx.instance.botId) || packet.delete_time_ms ||
      packet.message_state === 1) return;
  const eventId = eventKey(packet);
  if (session.recorded(eventId)) return;
  const items: Packet[] = Array.isArray(packet.item_list) ? packet.item_list : [];
  const text = items.filter(item => item?.type === 1)
    .map(item => field((item.text_item as Packet)?.text)).filter(Boolean).join("\n");
  const media = items.filter(item => item?.type === 2 || item?.type === 4);
  const route = !media.length && (text.trim().startsWith("/") || /^\d+$/.test(text.trim())) && session.navigation
    ? session.navigation : session.binding;
  const binding = route();
  if (!binding) return session.ignore(eventId);
  if ((!text && !media.length) || media.length > 1) {
    session.ignore(eventId);
    session.report("unsupported_message");
    return;
  }
  const attachments = [];
  if (media.length) {
    try {
      attachments.push(await downloadFile(media[0], session.request, ctx.signal));
    } catch { throw new LinkError("download_failed"); }
  }
  ctx.signal.throwIfAborted();
  if (route() !== binding) return session.ignore(eventId);
  // The reply may run inside receive(). Expose the token before admitting this
  // event, but never let an already committed redelivery roll back the token.
  const token = field(packet.context_token);
  if (token) await ctx.writeState("context", token);
  if (route() !== binding) return session.ignore(eventId);
  await ctx.receive({
    eventId, senderId: peer, target: { kind: "direct", chatId: peer }, text,
    standaloneText: items.length === 1 && items[0]?.type === 1 &&
      [packet, items[0], items[0].text_item as Packet].every(part =>
        !!part && !Object.keys(part).some(key => /^(ref_msg|quote|forward)/i.test(key))),
    ...(attachments.length && { attachments }),
  });
  if (!session.recorded(eventId)) throw new LinkError("admission_incomplete");
}

async function poll(ctx: AdapterContext, session: Session, token: string) {
  let cursor = await ctx.readState("cursor") ?? "";
  let timeout = 35_000;
  let first = true;
  while (!ctx.signal.aborted) {
    const start = Date.now();
    let response: Packet;
    try {
      response = await call(session.request, session.origin, "getupdates",
        { get_updates_buf: cursor }, ctx.signal, token, timeout + 10_000);
    } catch (error) {
      if (reason(error) !== "timeout" || Date.now() - start < timeout) throw error;
      continue;
    }
    ctx.signal.throwIfAborted();
    const messages = response.msgs === undefined ? [] : response.msgs;
    if (!Array.isArray(messages) || (!("msgs" in response) && response.ret !== 0 &&
        response.errcode !== 0 && typeof response.get_updates_buf !== "string")) {
      throw new LinkError("invalid_response");
    }
    if (first) {
      session.ready();
      first = false;
    }
    if (typeof response.longpolling_timeout_ms === "number") {
      timeout = Math.min(120_000, Math.max(1_000, response.longpolling_timeout_ms));
    }
    for (const message of messages) {
      ctx.signal.throwIfAborted();
      await receive(ctx, session, message);
    }
    const next = response.get_updates_buf;
    if (typeof next === "string" && next && next !== cursor) {
      await ctx.writeState("cursor", next);
      cursor = next;
    } else if (Date.now() - start < 1_000) {
      await pause(1_000, undefined, { signal: ctx.signal });
    }
  }
}

async function send(ctx: AdapterContext, session: Session, token: string, message: OutboundMessage): Promise<DeliveryResult> {
  const { peer, origin, request } = session;
  const { target, text, attachments = [] } = message;
  if (target.kind !== "direct" || target.chatId !== peer || target.topicId) return failed("invalid_target");
  const route = message.replyTo && !attachments.length && session.navigation ? session.navigation : session.binding;
  const binding = route();
  if (!binding) return failed("unbound");
  if (attachments.length > 1 || (attachments.length && text)) return failed("send_one_part");
  if (!attachments.length && !text?.trim()) return failed("empty_message");
  let item: Packet;
  if (attachments.length) {
    if (!await ctx.readState("context")) return failed("session_unavailable");
    if (session.binding() !== binding || (message.isCurrent && !message.isCurrent())) return failed("unbound");
    try {
      item = await uploadFile(attachments[0], peer,
        data => call(request, origin, "getuploadurl", data, ctx.signal, token), request, ctx.signal);
    } catch (error) {
      if (reason(error) === "login_expired") return failed("login_expired");
      return failed(ctx.signal.aborted ? "disconnected" : "upload_failed");
    }
  } else item = { type: 1, text_item: { text } };

  // A newer inbound token or an unbind may have arrived during the CDN upload.
  const context = await ctx.readState("context");
  if (ctx.signal.aborted) return failed("disconnected");
  if (route() !== binding || (message.isCurrent && !message.isCurrent())) return failed("unbound");
  if (!context) return failed("session_unavailable");
  const clientId = "mira-" + createHash("sha256").update(JSON.stringify([
    ctx.instance.accountId, ctx.instance.botId, peer, message.deliveryId,
  ])).digest("hex").slice(0, 32);
  try {
    const response = await call(request, origin, "sendmessage", { msg: {
      from_user_id: "", to_user_id: peer, client_id: clientId, message_type: 2, message_state: 2,
      context_token: context, item_list: [item],
    } }, ctx.signal, token);
    const receiptId = field(response.message_id);
    if (receiptId && receiptId !== "0") return { status: "accepted", receiptId };
    if (response.ret === 0) return { status: "accepted" };
  } catch (error) {
    const code = reason(error);
    if (/^(weixin_-?\d+|http_4\d\d|forbidden|login_expired|session_unavailable)$/.test(code) &&
        code !== "http_408") return failed(code);
  }
  return { status: "unknown", code: "no_receipt" };
}

export function weixinAdapter(options: (ctx: AdapterContext) => Session): ChannelAdapter {
  return {
    async connect(ctx) {
      const session = options(ctx);
      const token = await ctx.getCredential();
      const expire = () => {
        session.expire();
        ctx.disconnect("unauthorized");
      };
      const polling = poll(ctx, session, token).catch(error => {
        if (ctx.signal.aborted) return;
        const code = reason(error);
        session.report(code);
        if (code === "login_expired") return expire();
        ctx.disconnect(code === "forbidden" ? "forbidden" : "network");
      });
      return {
        async close() { await polling; },
        async send(message) {
          const result = await send(ctx, session, token, message);
          if (!ctx.signal.aborted) {
            session.report(result.status === "accepted" ? null : result.code);
            if (result.status === "failed" && result.code === "login_expired") expire();
          }
          return result;
        },
      };
    },
  };
}
