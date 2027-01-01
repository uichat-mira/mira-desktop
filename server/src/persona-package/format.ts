import sharp from "sharp";
import { z } from "zod";
import { limits, utf8 } from "./archive.js";

const example = z.string().regex(/^examples\/[A-Za-z0-9_-]{1,64}\.md$/)
  .refine(name => !/^examples\/(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(name));

const files = z.object({
  soul: z.literal("SOUL.md"),
  identity: z.literal("IDENTITY.md").optional(),
  style: z.literal("STYLE.md").optional(),
  examples: z.array(example).max(limits.examples).optional(),
  avatar: z.enum(["avatar.webp", "avatar.png"]).optional(),
});

const resource = /\b(?:https?|ftp|file|javascript|vbscript|data):|(?:^|[\s("'=<])\/\//im;
const label = z.string().min(1).max(100).refine(
  s => s.trim() === s && !/[\p{Cc}\p{Cf}<>]/u.test(s) && !resource.test(s),
);

// Default Zod projection deliberately drops fields from local objects on
// export. Incoming archives must instead reject every unrecognized field.
export const publicManifest = z.object({
  schemaVersion: z.literal(1),
  packageId: z.string().max(128).regex(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/),
  version: z.string().max(64).regex(/^[0-9]+(?:\.[0-9]+){2}(?:[-+][A-Za-z0-9.-]+)?$/),
  name: label,
  author: label.optional(),
  locale: z.string().max(40).regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/).optional(),
  files,
});

export type PersonaManifest = z.infer<typeof publicManifest>;

export function parseManifest(bytes: Buffer) {
  const json = utf8.decode(bytes).replace(/^\uFEFF/, "");
  const value = JSON.parse(json);
  // All v1 keys, including those inside files, are distinct. JSON.parse
  // alone silently keeps only the last value of a repeated key.
  const seen = new Set<string>();
  for (const match of json.matchAll(/(?:^|[{,])\s*("(?:[^"\\]|\\.)*")\s*:/g)) {
    const key: string = JSON.parse(match[1]);
    if (seen.has(key)) throw new Error("人格包清单字段重复");
    seen.add(key);
  }
  return publicManifest.extend({ files: files.strict() }).strict().parse(value);
}

export function declaredPaths(manifest: PersonaManifest) {
  const { soul, identity, style, examples = [], avatar } = manifest.files;
  const paths = [soul, identity, style, ...examples, avatar].filter((p): p is string => !!p);
  if (new Set(paths.map(p => p.toLowerCase())).size !== paths.length) throw new Error("人格包引用重复");
  return paths;
}

export function markdown(bytes: Buffer) {
  if (bytes.length > limits.markdown) throw new Error("人格正文超过 256 KiB");
  const text = utf8.decode(bytes);
  if (!text.trim() || text.includes("\0")) throw new Error("人格正文为空或包含空字符");
  if (/<\/?[a-z][^<>]*>|!\[/i.test(text) || resource.test(text)) {
    throw new Error("人格正文不支持 HTML、图片或远程资源");
  }
  return text;
}

export async function staticAvatar(name: string, bytes: Buffer) {
  if (bytes.length > limits.avatar) throw new Error("头像超过 1 MiB");
  const png = name === "avatar.png";
  if (png ? !bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) || bytes.includes("acTL")
    : bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") {
    throw new Error("头像必须是静态 PNG 或 WebP");
  }
  const image = sharp(bytes, { limitInputPixels: limits.pixels, failOn: "warning" });
  const meta = await image.metadata();
  if (meta.format !== (png ? "png" : "webp") || (meta.pages ?? 1) !== 1) {
    throw new Error("头像格式不符或含动画");
  }
  // A full decode also checks truncated pixels. Export only the visible image,
  // without EXIF, comments or trailing bytes from the source file.
  image.autoOrient();
  const clean = await (png ? image.png() : image.webp({ lossless: true })).toBuffer();
  if (clean.length > limits.avatar) throw new Error("处理后的头像超过 1 MiB");
  return clean;
}
