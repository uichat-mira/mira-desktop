import { crc32, inflateRawSync } from "node:zlib";
import AdmZip from "adm-zip";

export const limits = {
  archive: 2 * 1024 * 1024 + 64 * 1024,
  total: 2 * 1024 * 1024,
  manifest: 8 * 1024,
  markdown: 256 * 1024,
  avatar: 1024 * 1024,
  examples: 12,
  pixels: 1024 * 1024,
} as const;

export const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// adm-zip creates implicit parent folders while parsing the directory. Bound
// each name before that step rather than normalizing hostile paths afterwards.
const readOptions = {
  readEntries: false,
  decoder: {
    encode: (name: string) => Buffer.from(name),
    decode(bytes: Buffer) {
      if (bytes.length > 100) throw new Error("人格包条目名称过长");
      return utf8.decode(bytes);
    },
  },
};

function checkEntry(entry: AdmZip.IZipEntry) {
  const { attr, entryName, header } = entry;
  const type = (attr >>> 16) & 0xf000;
  const folder = entryName === "examples/";
  if ((type && type !== (folder ? 0x4000 : 0x8000)) || (!folder && (attr & 0x10))) {
    throw new Error("人格包不支持链接或特殊文件");
  }
  if (folder ? header.size || header.compressedSize : !header.size) {
    throw new Error("人格包条目长度无效");
  }
  if (header.extraLength || header.commentLength || header.diskNumStart ||
      (header.flags & ~0x806) || ![0, 8].includes(header.method)) {
    throw new Error("不支持此 ZIP 条目格式");
  }
  const limit = entryName === "manifest.json" ? limits.manifest
    : entryName.startsWith("avatar.") ? limits.avatar : limits.markdown;
  if (header.size > limit) throw new Error("人格包单个文件过大");
}

// v1 has no data descriptors or aliases. The local header and central index
// must describe exactly the same file, including its raw name and extent.
function payload(bytes: Buffer, entry: AdmZip.IZipEntry, end: number) {
  const { offset, flags, method, crc, compressedSize, size, fileNameLength } = entry.header;
  const start = offset + 30 + fileNameLength;
  if (start + compressedSize !== end || bytes.readUInt32LE(offset) !== 0x04034b50 ||
      bytes.readUInt16LE(offset + 6) !== flags || bytes.readUInt16LE(offset + 8) !== method ||
      bytes.readUInt32LE(offset + 14) !== crc || bytes.readUInt32LE(offset + 18) !== compressedSize ||
      bytes.readUInt32LE(offset + 22) !== size || bytes.readUInt16LE(offset + 26) !== fileNameLength ||
      bytes.readUInt16LE(offset + 28) || !bytes.subarray(offset + 30, start).equals(entry.rawEntryName)) {
    throw new Error("人格包文件与目录不一致");
  }
  const raw = bytes.subarray(start, end);
  const content = method === 8 ? inflateRawSync(raw, { maxOutputLength: size }) : Buffer.from(raw);
  if (content.length !== size || crc32(content) !== crc) throw new Error("人格包文件损坏");
  return content;
}

export function unpack(bytes: Buffer) {
  const end = bytes.length - 22;
  if (end < 0 || bytes.length > limits.archive || bytes.readUInt32LE(end) !== 0x06054b50 ||
      bytes.readUInt32LE(end + 4) || bytes.readUInt16LE(end + 20)) {
    throw new Error("需要完整的单卷人格包");
  }
  const count = bytes.readUInt16LE(end + 10);
  const directory = bytes.readUInt32LE(end + 16);
  const zip = new AdmZip(bytes, readOptions);
  if (count < 2 || count > limits.examples + 6 || count !== bytes.readUInt16LE(end + 8) ||
      zip.getEntryCount() !== count || directory + bytes.readUInt32LE(end + 12) !== end) {
    throw new Error("人格包目录或条目数无效");
  }
  const entries = zip.getEntries().sort((a, b) => a.header.offset - b.header.offset);
  const paths = new Set<string>();
  let total = 0;
  let directoryEnd = directory;
  for (const entry of entries) {
    checkEntry(entry);
    const key = entry.entryName.toLowerCase();
    if (paths.has(key)) throw new Error("人格包路径重复");
    paths.add(key);
    directoryEnd += 46 + entry.header.fileNameLength;
    total += entry.header.size;
    if (total > limits.total) throw new Error("人格包解压总量超限");
  }
  if (directoryEnd !== end || entries[0].header.offset !== 0) throw new Error("人格包目录损坏");
  const files = new Map<string, Buffer>();
  for (const [i, entry] of entries.entries()) {
    const data = payload(bytes, entry, entries[i + 1]?.header.offset ?? directory);
    if (entry.entryName !== "examples/") files.set(entry.entryName, data);
  }
  return files;
}
