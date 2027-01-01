import { randomUUID } from "node:crypto";
import { badRequest, createRouteError } from "@/utils/route-errors.js";
import { call, field, ilink, LinkError, validOrigin } from "./api.js";
import type { Identity } from "./store.js";

interface Scan {
  id: string;
  owner: number;
  replace?: Identity;
  controller: AbortController;
  expires: number;
  origin: string;
  code?: string;
  pin: boolean;
  polling: boolean;
}

function qrFailure(error: unknown) {
  return createRouteError({
    statusCode: 502, code: "WEIXIN_QR_FAILED",
    message: error instanceof LinkError ? error.code : "qr_failed",
  });
}

// The renderer receives only the display payload and an opaque local handle.
// An add has no bot ID until confirmed. A replacement is pinned to the
// specific login that was visible when its QR was requested.
export function scans(request: typeof fetch) {
  const active = new Map<string, Scan>();
  function cancel(scan: Scan) {
    active.delete(scan.id);
    scan.controller.abort();
  }
  function cancelFor(owner: number, bot?: string) {
    for (const scan of active.values()) {
      if (scan.owner === owner && (bot === undefined || scan.replace?.bot === bot)) cancel(scan);
    }
  }
  function revoke(owner: number, sessionId: string) {
    const scan = active.get(sessionId);
    if (scan?.owner !== owner) return false;
    cancel(scan);
    return true;
  }
  async function create(owner: number, replace?: Identity) {
    for (const pending of active.values()) {
      if (pending.expires <= Date.now()) cancel(pending);
    }
    if (replace) cancelFor(owner, replace.bot);
    const scan: Scan = {
      id: randomUUID(), owner, replace, controller: new AbortController(), origin: ilink,
      expires: Date.now() + 300_000, pin: false, polling: false,
    };
    active.set(scan.id, scan);
    try {
      const packet = await call(request, ilink, "get_bot_qrcode", { local_token_list: [] }, scan.controller.signal);
      scan.controller.signal.throwIfAborted();
      scan.code = field(packet.qrcode);
      const qrContent = field(packet.qrcode_img_content);
      if (!scan.code || !qrContent) throw new LinkError("invalid_qr");
      return { sessionId: scan.id, status: "waiting", qrContent, expiresAt: scan.expires };
    } catch (error) {
      cancel(scan);
      throw qrFailure(error);
    }
  }
  async function poll(owner: number, sessionId: string, pin: string | undefined,
    save: (bot: string, peer: string, origin: string, token: string, replace?: Identity) => Promise<void>) {
    const scan = active.get(sessionId);
    if (!scan?.code || scan.owner !== owner || scan.polling) throw badRequest("Invalid or busy scan");
    if (pin !== undefined && (!scan.pin || !/^\d{4,10}$/.test(pin))) throw badRequest("Invalid PIN");
    if (Date.now() >= scan.expires) {
      cancel(scan);
      return { status: "expired" };
    }
    if (scan.pin && !pin) return { status: "verify_code" };
    scan.polling = true;
    try {
      const packet = await call(request, scan.origin, "get_qrcode_status", {
        qrcode: scan.code, ...(pin && { verify_code: pin }),
      }, scan.controller.signal, undefined, 35_000);
      scan.controller.signal.throwIfAborted();
      const status = field(packet.status);
      if (Date.now() >= scan.expires || status === "expired" || status === "verify_code_blocked") {
        cancel(scan);
        return { status: "expired" };
      }
      if (status === "binded_redirect") {
        cancel(scan);
        return { status: "already_bound" };
      }
      scan.pin = status === "need_verifycode" || status === "confirmed_but_need_verifycode";
      if (scan.pin) return { status: "verify_code" };
      if (status === "wait") return { status: "waiting" };
      if (status === "scaned_but_redirect") {
        const next = "https://" + field(packet.redirect_host);
        if (!validOrigin(next)) throw new LinkError("invalid_endpoint");
        scan.origin = next;
        return { status: "scanned" };
      }
      if (status === "scaned") return { status: "scanned" };
      const bot = field(packet.ilink_bot_id);
      const peer = field(packet.ilink_user_id);
      const token = field(packet.bot_token);
      const origin = field(packet.baseurl) || scan.origin;
      if (status !== "confirmed" || !bot || !peer || !token || !validOrigin(origin)) {
        throw new LinkError("invalid_confirmation");
      }
      // The commit and cancellation of the old listener start synchronously.
      active.delete(sessionId);
      await save(bot, peer, origin, token, scan.replace);
      return { status: "confirmed", botId: bot, peerId: peer };
    } catch (error) {
      if (scan.controller.signal.aborted) throw badRequest("Scan cancelled");
      if (error instanceof LinkError && error.code === "timeout") return { status: "waiting" };
      if (!(error instanceof LinkError && error.code === "network")) cancel(scan);
      if (error instanceof LinkError) throw qrFailure(error);
      throw error;
    } finally {
      scan.polling = false;
    }
  }
  return { create, poll, revoke, cancelFor, close() { for (const scan of active.values()) cancel(scan); } };
}
