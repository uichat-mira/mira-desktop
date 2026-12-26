import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import sharp from "sharp";
import CONFIG from "@/config/index.js";

export const MAX_CHAT_ATTACHMENT_BYTES = 8 * 1024 * 1024;

const MIME_EXTENSION_MAP: Record<string, string> = {
  "image/webp": ".webp",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
};

const EXTENSION_MIME_MAP: Record<string, string> = {
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".json": "application/json",
  ".jsonl": "application/jsonl",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".xml": "application/xml",
  ".html": "text/html",
  ".log": "text/plain",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const WEBP_CONVERTIBLE_MIME_TYPES = new Set([
  "image/avif",
  "image/bmp",
  "image/tiff",
]);

// Native inline raster formats are retained byte-for-byte. Non-inline
// legacy uploads still use the existing conversion for chat consumers.
const INLINE_FORMAT_MIME: Record<string, string> = {
  png: "image/png", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};

const attachmentRoot = path.resolve(process.cwd(), CONFIG.ATTACHMENTS_DIR);

export const attachmentStorageRoot = attachmentRoot;

const normalizeFileName = (fileName: string) => path.basename(fileName);

const getExtension = (mimeType: string, fileName?: string) => {
  const fromMime = MIME_EXTENSION_MAP[mimeType.toLowerCase()];
  if (fromMime) {
    return fromMime;
  }

  const fromName = fileName ? path.extname(fileName).toLowerCase() : "";
  if (!fromName && fileName && path.basename(fileName).startsWith(".")) {
    return path.basename(fileName).toLowerCase();
  }
  return fromName && /^[a-z0-9.]+$/i.test(fromName) ? fromName : ".bin";
};

const getContentType = (fileName: string) =>
  EXTENSION_MIME_MAP[path.extname(fileName).toLowerCase()] ??
  "application/octet-stream";

const toPublicUrl = (fileName: string) =>
  `/attachments/${encodeURIComponent(fileName)}`;

const tryParseAttachmentFileName = (url: string) => {
  const trimmed = url.trim();

  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith("/attachments/")) {
    return normalizeFileName(decodeURIComponent(trimmed.slice("/attachments/".length)));
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname.startsWith("/attachments/")) {
      return normalizeFileName(
        decodeURIComponent(parsed.pathname.slice("/attachments/".length)),
      );
    }
  } catch {
    return null;
  }

  return null;
};

const getSafeAttachmentPath = (fileName: string) => {
  const safeName = normalizeFileName(fileName);
  const resolved = path.resolve(attachmentRoot, safeName);

  if (!resolved.startsWith(`${attachmentRoot}${path.sep}`)) {
    throw new Error("Invalid attachment path");
  }

  return resolved;
};

export const attachmentStorageService = {
  root: attachmentRoot,
  async save(input: {
    buffer: Buffer;
    mimeType: string;
    originalName?: string;
  }) {
    await fs.mkdir(attachmentRoot, { recursive: true });

    const inputMimeType = input.mimeType.toLowerCase().split(";", 1)[0].trim();
    let storedBuffer = input.buffer;
    let storedMimeType = inputMimeType;
    const nameMime = input.originalName ? getContentType(input.originalName) : "";
    if (MIME_EXTENSION_MAP[inputMimeType] || MIME_EXTENSION_MAP[nameMime] ||
        WEBP_CONVERTIBLE_MIME_TYPES.has(inputMimeType)) {
      const image = sharp(input.buffer);
      const actualMime = INLINE_FORMAT_MIME[(await image.metadata()).format ?? ""];
      if (actualMime) storedMimeType = actualMime;
      else if (WEBP_CONVERTIBLE_MIME_TYPES.has(inputMimeType)) {
        storedBuffer = await image.webp({ quality: 82 }).toBuffer();
        storedMimeType = "image/webp";
      } else throw Error("Unsupported stored image format.");
    }
    const id = crypto.randomUUID();
    const extension = getExtension(storedMimeType, input.originalName);
    const fileName = `${id}${extension}`;
    const filePath = getSafeAttachmentPath(fileName);

    await fs.writeFile(filePath, storedBuffer);

    return {
      id,
      fileName,
      url: toPublicUrl(fileName),
      contentType: getContentType(fileName),
      size: storedBuffer.byteLength,
    };
  },

  async read(fileName: string) {
    const safeName = normalizeFileName(fileName);
    const filePath = getSafeAttachmentPath(safeName);
    const buffer = await fs.readFile(filePath);

    return {
      buffer,
      contentType: getContentType(safeName),
    };
  },

  async remove(fileName: string) {
    const filePath = getSafeAttachmentPath(fileName);
    await fs.rm(filePath, { force: true });
  },

  removeSync(fileName: string) {
    const filePath = getSafeAttachmentPath(fileName);
    fsSync.rmSync(filePath, { force: true });
  },

  isInternalAttachmentUrl(url: string) {
    return tryParseAttachmentFileName(url) !== null;
  },

  async resolveToDataUrl(url: string) {
    const fileName = tryParseAttachmentFileName(url);
    if (!fileName) {
      return url;
    }

    const file = await this.read(fileName);
    return `data:${file.contentType};base64,${file.buffer.toString("base64")}`;
  },
};
