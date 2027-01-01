import type { Attachment, AttachmentFailure, PendingAttachment } from "@ui-chat-mira/pi-channel";
import { lookup } from "mime-types";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";

/** Subset of the official SDK's inbound attachment fields that Mira consumes. */
export interface QqInboundAttachment {
  url?: string;
  content_type?: string;
  filename?: string;
  size?: number;
}

const DOWNLOAD_TIMEOUT_MS = 60_000;

// QQ serves user media from Tencent-owned download hosts. Restricting the URL
// to HTTPS on those domains (and refusing redirects) keeps an event payload
// from turning the host into an SSRF fetcher.
const QQ_MEDIA_SUFFIXES = [".qq.com.cn", ".qpic.cn", ".gtimg.cn", ".qq.com", ".gtimg.com"];

export function safeAttachmentUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > 4096) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return undefined;
  const host = url.hostname.toLowerCase();
  if (!QQ_MEDIA_SUFFIXES.some(suffix => host.endsWith(suffix))) return undefined;
  return url.href;
}

export function safeAttachmentName(value: unknown, mediaType: string, fallback: string): string {
  const candidate = typeof value === "string" ? value.trim() : "";
  if (candidate && candidate.length <= 200 && !/^\.+/u.test(candidate) &&
      !/[\\/:\x00-\x1f\x7f]/u.test(candidate)) {
    if (Array.from(candidate).length <= 120) return candidate;
    const dot = candidate.lastIndexOf(".");
    const ext = dot > 0 && candidate.length - dot <= 16 ? candidate.slice(dot) : "";
    return Array.from(candidate.slice(0, 120 - ext.length)).join("") + ext;
  }
  const ext = extensionFor(mediaType) || "bin";
  return `${fallback}.${ext}`;
}

function extensionFor(mediaType: string): string | undefined {
  const known: Record<string, string> = {
    "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp",
    "application/pdf": "pdf", "text/plain": "txt", "application/zip": "zip", "application/json": "json",
  };
  if (known[mediaType]) return known[mediaType];
  const slash = mediaType.indexOf("/");
  if (slash < 0) return undefined;
  const subtype = mediaType.slice(slash + 1).split("+")[0].replace(/[^a-z0-9]/gi, "");
  return subtype ? subtype.slice(0, 12).toLowerCase() : undefined;
}

function normalizedMediaType(attachment: QqInboundAttachment): string {
  const value = (attachment.content_type ?? "").trim().toLowerCase();
  if (value && value !== "file" && value.includes("/")) return value;
  return lookup(attachment.filename ?? "") || "application/octet-stream";
}

function isSupportedInbound(attachment: QqInboundAttachment): boolean {
  const contentType = (attachment.content_type ?? "").toLowerCase();
  if (!safeAttachmentUrl(attachment.url)) return false;
  if (contentType.startsWith("image/")) return true;
  if (contentType === "file") return true;
  if (contentType.startsWith("video/") || contentType === "voice" || contentType.startsWith("audio/")) return false;
  // Current platform payloads use `file` for generic files, but some may carry
  // an application/text MIME. Treat those as files; voice/video stay out.
  return contentType === "" || contentType === "application/octet-stream" ||
    contentType.startsWith("application/") || contentType.startsWith("text/");
}

function classifyHttpStatus(status: number): AttachmentFailure {
  if (status === 401 || status === 403) return "attachment_forbidden";
  if (status === 404 || status === 410) return "attachment_expired";
  return "attachment_failed";
}

/**
 * Lazily download a QQ inbound image/file only after the host has verified the
 * sender binding, audience and replay status (PendingAttachment contract).
 */
export function pendingQqAttachment(
  attachment: QqInboundAttachment,
  fetchImpl: typeof fetch = globalThis.fetch,
): PendingAttachment | undefined {
  const url = safeAttachmentUrl(attachment.url);
  if (!url || !isSupportedInbound(attachment)) return undefined;
  const advertisedSize = typeof attachment.size === "number" && Number.isFinite(attachment.size)
    ? attachment.size : undefined;
  const contentType = normalizedMediaType(attachment);
  const image = contentType.startsWith("image/");
  const name = safeAttachmentName(attachment.filename, contentType, image ? "image" : "file");

  return {
    async download(signal): Promise<Attachment | AttachmentFailure> {
      if (signal.aborted) return "attachment_failed";
      if (advertisedSize !== undefined && advertisedSize > MAX_CHAT_ATTACHMENT_BYTES) return "attachment_too_large";
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
      let response: Response;
      try {
        response = await fetchImpl(url, { method: "GET", redirect: "error", signal: deadline });
      } catch {
        return "attachment_failed";
      }
      try {
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          return classifyHttpStatus(response.status);
        }
        const headerLength = Number(response.headers.get("content-length"));
        if (Number.isFinite(headerLength) && headerLength > MAX_CHAT_ATTACHMENT_BYTES) {
          await response.body?.cancel().catch(() => {});
          return "attachment_too_large";
        }
        if (!response.body) return "attachment_failed";
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > MAX_CHAT_ATTACHMENT_BYTES) {
              await reader.cancel().catch(() => {});
              return "attachment_too_large";
            }
            chunks.push(value);
          }
        } catch {
          await reader.cancel().catch(() => {});
          return "attachment_failed";
        } finally {
          reader.releaseLock();
        }
        if (!length) return "attachment_failed";
        const headerType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
        const mediaType = contentType !== "application/octet-stream" ? contentType :
          (headerType && headerType !== "application/octet-stream" ? headerType : contentType);
        return { name, mediaType, bytes: new Uint8Array(Buffer.concat(chunks, length)) };
      } catch {
        return "attachment_failed";
      }
    },
  };
}

/** QQ accepts only these image MIME types for its native image message type. */
export function isQqImageAttachment(attachment: Attachment): boolean {
  return /^image\/(?:jpeg|jpg|png|gif|webp|bmp)$/i.test(attachment.mediaType);
}
