import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename } from "node:path";
import AdmZip from "adm-zip";
import { limits, unpack } from "./archive.js";
import {
  declaredPaths, markdown, parseManifest, publicManifest, staticAvatar, type PersonaManifest,
} from "./format.js";

export type { PersonaManifest };

export type PersonaPackage = {
  manifest: PersonaManifest;
  soul: string;
  identity?: string;
  style?: string;
  examples?: { path: string; text: string }[];
  avatar?: Buffer;
};

function fingerprint(bytes: Buffer) {
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export function readSoulDraft(bytes: Buffer) {
  return { kind: "draft" as const, soul: markdown(bytes), ...fingerprint(bytes) };
}

export async function inspectPersonaPackage(bytes: Buffer) {
  const files = unpack(bytes);
  const raw = files.get("manifest.json");
  if (!raw) throw new Error("人格包缺少 manifest.json");
  const manifest = parseManifest(raw);
  const paths = declaredPaths(manifest);
  if (files.size !== paths.length + 1 || paths.some(path => !files.has(path))) {
    throw new Error("人格包文件与清单不匹配");
  }
  const { soul, identity, style, examples, avatar } = manifest.files;
  const text = (name: string) => markdown(files.get(name)!);
  return {
    kind: "package" as const,
    ...fingerprint(bytes),
    entries: ["manifest.json", ...paths].map(path => ({ path, ...fingerprint(files.get(path)!) })),
    manifest,
    soul: text(soul),
    identity: identity && text(identity),
    style: style && text(style),
    examples: examples?.map(path => ({ path, text: text(path) })),
    avatar: avatar && await staticAvatar(avatar, files.get(avatar)!),
  };
}

export async function exportPersonaPackage(input: PersonaPackage) {
  const manifest = publicManifest.parse(input.manifest);
  const { soul, identity, style, examples = [], avatar } = manifest.files;
  declaredPaths(manifest);
  const zip = new AdmZip();
  const json = Buffer.from(JSON.stringify(manifest, null, 2));
  zip.addFile("manifest.json", json);
  let total = json.length;
  function add(name: string, data: Buffer) {
    total += data.length;
    if (total > limits.total) throw new Error("人格包解压总量超限");
    zip.addFile(name, data);
  }
  function addText(path: string, text?: string) {
    if (typeof text !== "string" || Buffer.byteLength(text) > limits.markdown) {
      throw new Error("人格包缺少声明的正文或正文超限");
    }
    const bytes = Buffer.from(text);
    if (markdown(bytes) !== text) throw new Error("人格正文无法无损编码");
    add(path, bytes);
  }
  addText(soul, input.soul);
  if (identity) addText(identity, input.identity);
  if (style) addText(style, input.style);
  for (const path of examples) {
    const matches = input.examples?.filter(item => item.path === path);
    if (matches?.length !== 1) throw new Error("人格示例缺失或重复");
    addText(path, matches[0].text);
  }
  if (avatar) {
    if (!Buffer.isBuffer(input.avatar)) throw new Error("人格包缺少声明的头像");
    add(avatar, await staticAvatar(avatar, input.avatar));
  }
  const bytes = zip.toBuffer();
  if (bytes.length > limits.archive) throw new Error("人格包体积超限");
  return bytes;
}

// Called only with a host-selected path. No ZIP entry is ever used as a
// filesystem path. Never read past the agreed ceiling if the file grows.
export async function readPersonaFile(path: string) {
  const draft = basename(path) === "SOUL.md";
  if (!draft && !path.endsWith(".mira-persona")) throw new Error("请选择人格包或 SOUL.md");
  const source = await lstat(path);
  if (!source.isFile()) throw new Error("请选择常规文件");
  let content: Buffer;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.dev !== source.dev || stat.ino !== source.ino ||
        stat.size > (draft ? limits.markdown : limits.archive)) {
      throw new Error("人格文件超限或已被替换");
    }
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("读取中人格文件发生变化");
    content = bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
  return draft ? readSoulDraft(content) : inspectPersonaPackage(content);
}
