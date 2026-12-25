import { randomBytes } from "node:crypto";

export type Packet = Record<string, unknown>;
export const ilink = "https://ilinkai.weixin.qq.com";
export const field = (value: unknown) => typeof value === "string" ? value.trim() : "";
export function validOrigin(value: unknown) {
  if (typeof value !== "string") return false;
  // Only the fixed API host and Tencent iLink regional endpoints may see credentials.
  return /^https:\/\/ilinkai(?:[0-9]+|-[a-z0-9]+)?\.weixin\.qq\.com\/?$/i.test(value);
}

export class LinkError extends Error {
  constructor(readonly code: string) { super(code); }
}

function checkResponse(packet: Packet) {
  const codes = [packet.ret, packet.errcode].filter(n => n !== undefined && n !== 0);
  if (!codes.length) return;
  if (codes.includes(-14)) throw new LinkError("login_expired");
  if (codes.includes(-2)) throw new LinkError("session_unavailable");
  const n = codes[0];
  throw new LinkError(Number.isSafeInteger(n) ? "weixin_" + n : "invalid_response");
}

// Node 26 supplies the original JSON lexeme. WeChat IDs are uint64 and
// adjacent values above MAX_SAFE_INTEGER must not collapse into one event.
function parse(text: string): Packet {
  let data;
  try {
    data = JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) =>
      (key === "message_id" || key === "seq" || key === "msg_id") && typeof value === "number"
        ? context?.source : value);
  } catch { throw new LinkError("invalid_response"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new LinkError("invalid_response");
  checkResponse(data);
  return data;
}

type Method = "get_bot_qrcode" | "get_qrcode_status" | "getupdates" | "getuploadurl" | "sendmessage" | "getconfig" | "sendtyping";

export async function call(request: typeof fetch, origin: string, method: Method,
  data: Packet, signal: AbortSignal, token?: string, timeout = 15_000): Promise<Packet> {
  if (!validOrigin(origin)) throw new LinkError("invalid_endpoint");
  const url = new URL("/ilink/bot/" + method, origin);
  const headers: Record<string, string> = {
    "iLink-App-Id": "bot", "iLink-App-ClientVersion": String(3 << 16), // iLink 3.0.0
  };
  const get = method === "get_qrcode_status";
  let body: string | undefined;
  if (get) {
    for (const [key, value] of Object.entries(data)) url.searchParams.set(key, String(value));
  } else {
    headers.AuthorizationType = "ilink_bot_token";
    headers["X-WECHAT-UIN"] = Buffer.from(String(randomBytes(4).readUInt32BE())).toString("base64");
    headers["Content-Type"] = "application/json";
    if (method === "get_bot_qrcode") {
      url.searchParams.set("bot_type", "3");
      body = JSON.stringify(data);
    } else {
      if (!token) throw new LinkError("login_expired");
      headers.Authorization = "Bearer " + token;
      body = JSON.stringify({ ...data, base_info: { channel_version: "3.0.0" } });
    }
  }
  const deadline = AbortSignal.timeout(timeout);
  try {
    const response = await request(url, {
      method: get ? "GET" : "POST", headers, body, redirect: "error", signal: AbortSignal.any([signal, deadline]),
    });
    if (response.status === 401) throw new LinkError("login_expired");
    if (response.status === 403) throw new LinkError("forbidden");
    if (!response.ok) throw new LinkError("http_" + response.status);
    return parse(await response.text());
  } catch (error) {
    if (error instanceof LinkError) throw error;
    throw new LinkError(deadline.aborted || (error as Error)?.name === "TimeoutError" ? "timeout" : "network");
  }
}
