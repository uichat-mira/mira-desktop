import type { Readable } from "node:stream";
import type { Attachment, AttachmentFailure, PendingAttachment } from "@ui-chat-mira/pi-channel";
import { lookup } from "mime-types";
import sharp from "sharp";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";
import {
  businessCode, errorStatus, RESOURCE_EXPIRED_CODES, RESOURCE_FORBIDDEN_CODES, type LarkClientLike,
} from "./sdk.js";

const JSON_ERROR_LIMIT = 64 * 1024;

function headerValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const getter = (headers as { get?: (key: string) => unknown }).get;
  const fromGet = typeof getter === "function" ? getter.call(headers, name) : undefined;
  const raw = fromGet ?? Object.entries(headers as Record<string, unknown>)
    .find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  return typeof raw === "string" ? raw : Array.isArray(raw) && typeof raw[0] === "string" ? raw[0] : undefined;
}

export function safeFileName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  if (!name || name.length > 200 || /^\.+/u.test(name) || /[\\/:\x00-\x1f\x7f]/u.test(name)) return undefined;
  if (Array.from(name).length <= 120) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
  return Array.from(name.slice(0, 120 - ext.length)).join("") + ext;
}

function dispositionName(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      const decoded = safeFileName(decodeURIComponent(encoded.trim()));
      if (decoded) return decoded;
    } catch { /* fall through to plain filename */ }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]*))/i.exec(header);
  return safeFileName(plain?.[1] ?? plain?.[2]);
}

function classifyHttpFailure(error: unknown): AttachmentFailure {
  const status = errorStatus(error);
  const code = businessCode(error);
  if (status === 401 || status === 403 || (code !== undefined && RESOURCE_FORBIDDEN_CODES.has(code))) {
    return "attachment_forbidden";
  }
  if (status === 404 || status === 410 || (code !== undefined && RESOURCE_EXPIRED_CODES.has(code))) {
    return "attachment_expired";
  }
  return "attachment_failed";
}

function classifyJsonFailure(code: number | undefined): AttachmentFailure {
  if (code !== undefined && RESOURCE_FORBIDDEN_CODES.has(code)) return "attachment_forbidden";
  if (code !== undefined && RESOURCE_EXPIRED_CODES.has(code)) return "attachment_expired";
  return "attachment_failed";
}

async function readBounded(
  stream: Readable, limit: number, signal: AbortSignal,
): Promise<{ bytes?: Buffer; failure?: AttachmentFailure }> {
  let length = 0;
  const chunks: Buffer[] = [];
  const onAbort = () => {
    if (typeof stream.destroy === "function") stream.destroy();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    for await (const chunk of stream) {
      const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      length += part.length;
      if (length > limit) {
        onAbort();
        return { failure: "attachment_too_large" };
      }
      chunks.push(part);
    }
    if (signal.aborted) return { failure: "attachment_failed" };
    return { bytes: Buffer.concat(chunks, length) };
  } catch {
    return { failure: "attachment_failed" };
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (!stream.readableEnded && typeof stream.destroy === "function") stream.destroy();
  }
}

export function pendingMedia(
  client: LarkClientLike, kind: "image" | "file", messageId: string,
  fileKey: string, fileName?: string,
): PendingAttachment {
  return {
    // Host calls this only after audience, binding and inbox replay checks pass.
    async download(signal): Promise<Attachment | AttachmentFailure> {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
      if (deadline.aborted || !fileKey || !messageId) return "attachment_failed";
      let response: unknown;
      try {
        response = await client.im.messageResource.get({
          params: { type: kind }, path: { message_id: messageId, file_key: fileKey },
        });
      } catch (error) {
        return classifyHttpFailure(error);
      }
      try {
        const res = response as { getReadableStream?: () => Readable; headers?: unknown } | null;
        if (!res || typeof res.getReadableStream !== "function") return "attachment_failed";
        const stream = res.getReadableStream();
        if (!stream || typeof stream.on !== "function") return "attachment_failed";
        const contentLength = Number(headerValue(res.headers, "content-length"));
        if (Number.isFinite(contentLength) && contentLength > MAX_CHAT_ATTACHMENT_BYTES) {
          stream.destroy();
          return "attachment_too_large";
        }
        const contentType = (headerValue(res.headers, "content-type") ?? "").toLowerCase();
        if (contentType.includes("application/json")) {
          const body = await readBounded(stream, JSON_ERROR_LIMIT, deadline);
          if (!body.bytes) return body.failure ?? "attachment_failed";
          let code: number | undefined;
          try {
            const parsed = JSON.parse(body.bytes.toString("utf8")) as { code?: unknown };
            code = typeof parsed?.code === "number" ? parsed.code : undefined;
          } catch {
            return "attachment_failed";
          }
          return classifyJsonFailure(code);
        }
        const body = await readBounded(stream, MAX_CHAT_ATTACHMENT_BYTES, deadline);
        if (!body.bytes || !body.bytes.length) return body.failure ?? "attachment_failed";
        if (kind === "image") {
          let format: string | undefined;
          try {
            format = (await sharp(body.bytes).metadata()).format;
          } catch {
            return "attachment_failed";
          }
          if (!format || !["jpeg", "png", "webp", "gif"].includes(format)) return "attachment_failed";
          return {
            name: "image." + (format === "jpeg" ? "jpg" : format),
            mediaType: "image/" + format, bytes: new Uint8Array(body.bytes),
          };
        }
        const name = safeFileName(fileName) ?? dispositionName(headerValue(res.headers, "content-disposition")) ?? "file.bin";
        return {
          name, mediaType: lookup(name) || "application/octet-stream", bytes: new Uint8Array(body.bytes),
        };
      } catch {
        return "attachment_failed";
      }
    },
  };
}
