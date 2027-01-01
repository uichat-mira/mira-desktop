import type { Attachment, AttachmentFailure, PendingAttachment } from "@ui-chat-mira/pi-channel";
import type { FileContent, ImageContent } from "@wecom/aibot-node-sdk";
import { lookup } from "mime-types";
import sharp from "sharp";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";

// Only accept media descriptors from the authenticated callback. Neither a message
// URL nor a redirect is a file grant. Keep the signed URL and key inside this adapter.
function mediaUrl(value: unknown) {
  const url = typeof value === "string" && URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return;
  if (!/(?:^|\.)(?:myqcloud\.com|qq\.com|qpic\.cn|wecom\.work)$/.test(url.hostname)) return;
  return url;
}

function originalName(header: string | null) {
  const encoded = header?.match(/filename\*\s*=\s*UTF-8''([^;]+)/i)?.[1];
  const plain = header?.match(/filename\s*=\s*(?:"([^"]*)"|([^;]*))/i);
  const value = encoded ? decodeURIComponent(encoded) : plain?.[1] ?? plain?.[2] ?? "file.bin";
  const name = value.trim();
  if (!name || /[\\/:\x00-\x1f\x7f]/.test(name) || /^\.\.?$/.test(name)) throw Error("Invalid attachment name");
  return name;
}

async function receiveMedia(
  image: boolean, part: FileContent | ImageContent | undefined, signal: AbortSignal,
): Promise<Attachment | AttachmentFailure> {
  const url = mediaUrl(part?.url);
  if (!url || !part) return "attachment_failed";
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  deadline.throwIfAborted();
  // SDK downloadFile buffers an unbounded response. Bound the wire stream and
  // use the official SDK for decryption (including up to 32 bytes of padding).
  const response = await fetch(url, { signal: deadline, redirect: "error" });
  const limit = MAX_CHAT_ATTACHMENT_BYTES + (part.aeskey ? 32 : 0);
  const tooLarge = Number(response.headers.get("content-length")) > limit;
  if (response.status !== 200 || !response.body || tooLarge) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) return "attachment_forbidden";
    if (response.status === 404 || response.status === 410) return "attachment_expired";
    if (response.status === 413 || tooLarge) return "attachment_too_large";
    return "attachment_failed";
  }
  let length = 0;
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        return "attachment_too_large";
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  deadline.throwIfAborted();
  const raw = Buffer.concat(chunks, length);
  const bytes = part.aeskey
    ? (await import("@wecom/aibot-node-sdk")).decryptFile(raw, part.aeskey)
    : raw;
  if (!bytes.length) return "attachment_failed";
  if (bytes.length > MAX_CHAT_ATTACHMENT_BYTES) return "attachment_too_large";
  if (image) {
    const { format } = await sharp(bytes).metadata();
    if (!format || !["jpeg", "png", "webp", "gif"].includes(format)) return "attachment_failed";
    return { name: "image." + (format === "jpeg" ? "jpg" : format), mediaType: "image/" + format, bytes };
  }
  const name = originalName(response.headers.get("content-disposition"));
  return { name, mediaType: lookup(name) || "application/octet-stream", bytes };
}

export function pendingMedia(
  kind: "file" | "image", part?: FileContent | ImageContent,
): PendingAttachment {
  return {
    async download(signal) {
      try {
        return await receiveMedia(kind === "image", part, signal);
      } catch {
        // Network and SDK errors may include the signed URL.
        return "attachment_failed";
      }
    },
  };
}
