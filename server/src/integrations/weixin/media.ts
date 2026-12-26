import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Attachment } from "@ui-chat-mira/pi-channel";
import { lookup } from "mime-types";
import sharp from "sharp";
import { MAX_UPLOAD_FILE_BYTES } from "@/constants/knowledge-base.js";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";

// iLink wire formats: Tencent/openclaw-weixin@ffc7ae16, src/{api/types,cdn/*,messaging/send}.ts.
const CDN = "https://novac2c.cdn.weixin.qq.com";
const CDN_TIMEOUT_MS = 60_000;
type Fields = Record<string, unknown>;

function cdnUrl(action: "upload" | "download", full: unknown, param: unknown, filekey?: string) {
  const path = "/c2c/" + action;
  if (full != null && full !== "") {
    const url = typeof full === "string" && URL.parse(full);
    if (!url || url.origin !== CDN || url.username || url.password || url.pathname !== path || url.hash) {
      throw new Error("Invalid Weixin CDN URL");
    }
    return url.href;
  }
  if (typeof param !== "string" || !param.trim()) throw new Error("Missing Weixin CDN parameter");
  return CDN + path + "?encrypted_query_param=" + encodeURIComponent(param) +
    (filekey ? "&filekey=" + filekey : "");
}

function fileName(name: unknown) {
  if (typeof name !== "string" || !name.trim() || /[\\/:\x00-\x1f\x7f]/.test(name) || /^\.\.?$/.test(name.trim())) {
    throw new Error("Invalid Weixin attachment name");
  }
  return name;
}

export async function uploadFile(
  file: Attachment,
  peer: string,
  getUploadUrl: (params: Fields) => Promise<Fields>,
  request: typeof fetch,
  signal: AbortSignal,
): Promise<Fields> {
  signal.throwIfAborted();
  const name = fileName(file.name);
  const size = file.bytes.byteLength;
  if (!peer.trim() || size > MAX_UPLOAD_FILE_BYTES) throw new Error("Invalid Weixin upload");
  const key = randomBytes(16);
  const filekey = randomBytes(16).toString("hex");
  // Both the checksum and ciphertext must describe the same bytes across the async grant.
  // NOSONAR: the Weixin iLink CDN wire format mandates AES-128-ECB with a fresh random per-file key.
  const cipher = createCipheriv("aes-128-ecb", key, null); // NOSONAR
  const encrypted = Buffer.concat([cipher.update(file.bytes), cipher.final()]);
  const aeskey = key.toString("hex");
  const grant = await getUploadUrl({
    filekey, aeskey, media_type: 3, to_user_id: peer, no_need_thumb: true,
    // NOSONAR: iLink specifies MD5 as a transport checksum, not as an authentication or password hash.
    rawsize: size, rawfilemd5: createHash("md5").update(file.bytes).digest("hex"), // NOSONAR
    filesize: encrypted.length,
  });
  signal.throwIfAborted();
  const url = cdnUrl("upload", grant.upload_full_url, grant.upload_param, filekey);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(CDN_TIMEOUT_MS)]);
  const response = await request(url, {
    method: "POST", redirect: "error", signal: deadline,
    headers: { "Content-Type": "application/octet-stream" },
    body: encrypted,
  });
  await response.body?.cancel();
  deadline.throwIfAborted();
  const receipt = response.headers.get("x-encrypted-param");
  if (response.status !== 200 || !receipt?.trim()) throw new Error("Weixin upload not confirmed");
  return {
    type: 4,
    file_item: {
      file_name: name, len: String(size),
      media: {
        encrypt_query_param: receipt, encrypt_type: 1,
        aes_key: Buffer.from(aeskey, "ascii").toString("base64"),
      },
    },
  };
}

function hexKey(value: unknown) {
  if (typeof value !== "string" || !/^[\da-f]{32}$/i.test(value)) throw new Error("Invalid Weixin media key");
  return Buffer.from(value, "hex");
}

function mediaKey(image: boolean, part: Fields, media: Fields) {
  if (image && part.aeskey) return hexKey(part.aeskey);
  const encoded = media.aes_key;
  // iLink also delivers plain images. Files always require a key.
  if (image && (encoded == null || encoded === "")) return null;
  if (typeof encoded !== "string" || encoded.length > 44) throw new Error("Invalid Weixin media key");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) throw new Error("Invalid Weixin media key");
  return bytes.length === 16 ? bytes : hexKey(bytes.toString("utf8"));
}

async function readBody(response: Response, limit: number, signal: AbortSignal) {
  const length = Number(response.headers.get("content-length"));
  if (response.status !== 200 || !response.body || length > limit) {
    await response.body?.cancel();
    throw new Error("Invalid Weixin CDN response");
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  await response.body.pipeTo(new WritableStream<Uint8Array>({
    write(chunk) {
      size += chunk.byteLength;
      if (size > limit) throw new Error("Weixin attachment too large");
      chunks.push(chunk);
    },
  }), { signal });
  signal.throwIfAborted();
  return Buffer.concat(chunks, size);
}

export async function downloadFile(item: Fields, request: typeof fetch, signal: AbortSignal): Promise<Attachment> {
  signal.throwIfAborted();
  const image = item.type === 2;
  if (!image && item.type !== 4) throw new Error("Unsupported Weixin media");
  const part = (image ? item.image_item : item.file_item) as Fields | undefined;
  const media = part?.media as Fields | undefined;
  if (!part || !media) throw new Error("Missing Weixin media");
  const key = mediaKey(image, part, media);
  const url = cdnUrl("download", media.full_url, media.encrypt_query_param);
  const name = fileName(part.file_name ?? "file.bin");
  const size = !image && part.len != null ? Number(part.len) : undefined;
  if (size !== undefined && (!Number.isSafeInteger(size) || size < 0 || size > MAX_CHAT_ATTACHMENT_BYTES)) {
    throw new Error("Invalid Weixin file length");
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(CDN_TIMEOUT_MS)]);
  const response = await request(url, { signal: deadline, redirect: "error" });
  // A block-aligned plaintext still has one complete block of padding.
  let bytes = await readBody(response, MAX_CHAT_ATTACHMENT_BYTES + (key ? 16 : 0), deadline);
  if (key) {
    const cipher = createDecipheriv("aes-128-ecb", key, null);
    bytes = Buffer.concat([cipher.update(bytes), cipher.final()]);
  }
  if (bytes.length > MAX_CHAT_ATTACHMENT_BYTES || (size !== undefined && size !== bytes.length)) {
    throw new Error("Weixin attachment length mismatch");
  }
  if (!image) return { name, bytes, mediaType: lookup(name) || "application/octet-stream" };
  const { format } = await sharp(bytes).metadata();
  deadline.throwIfAborted();
  if (!format || !["jpeg", "png", "webp", "gif"].includes(format)) throw new Error("Unsupported Weixin image");
  return { name: "image." + (format === "jpeg" ? "jpg" : format), mediaType: "image/" + format, bytes };
}
