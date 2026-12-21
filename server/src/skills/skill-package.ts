import AdmZip from "adm-zip";
import fs from "node:fs/promises";
import path from "node:path";
import { isStandardManifest, parseFrontmatter, validateSkillSummary } from "./standard-manifest.js";

export const MAX_FILES = 1024;
export const MAX_BYTES = 32 * 1024 * 1024;
export type PackageFiles = Map<string, Buffer>;

export function checkPath(name: string) {
  if (name.split("/").some(part => !part || /[. ]$|[<>:"\\|?*\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) {
    throw new Error("技能包路径无效");
  }
}

// Check both uploaded directory paths and raw archive entries before extracting anything.
export class PackageInput {
  readonly files: PackageFiles = new Map();
  private names = new Set<string>();
  private bytes = 0;

  add(name: string, data: Buffer) {
    checkPath(name);
    const key = name.normalize("NFC").toLowerCase();
    if (this.names.has(key)) throw new Error("技能包路径重复");
    this.names.add(key);
    this.bytes += data.length;
    if (this.names.size > MAX_FILES || this.bytes > MAX_BYTES) throw new Error("技能包超过 1024 个文件或 32 MiB");
    this.files.set(name, data);
  }

  unzip(data: Buffer) {
    const zip = new AdmZip(data);
    if (zip.getEntryCount() > MAX_FILES) throw new Error("技能包条目过多");
    for (const entry of zip.getEntries()) {
      const type = (entry.attr >>> 16) & 0xf000;
      if (type && type !== (entry.isDirectory ? 0x4000 : 0x8000)) throw new Error("技能包不支持链接或特殊文件");
      if (entry.isDirectory) {
        checkPath(entry.entryName.replace(/\/$/, ""));
        continue;
      }
      checkPath(entry.entryName);
      const { size, compressedSize } = entry.header;
      if (size > MAX_BYTES - this.bytes || (!size && compressedSize > 2)) throw new Error("技能包解压大小异常");
      const content = entry.getData();
      if (content.length !== size) throw new Error("技能包文件不完整");
      this.add(entry.entryName, content);
    }
  }
}

export const decodeMarkdown = (bytes: Buffer) => {
  if (bytes.length > 512 * 1024) throw new Error("技能正文超过 512 KiB");
  return new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes);
};

function piRoots(files: PackageFiles) {
  const roots: string[] = [];
  for (const [file, bytes] of files) {
    if (!/^([^/]+\/)?package\.json$/.test(file)) continue;
    const manifest = JSON.parse(decodeMarkdown(bytes).replace(/^\uFEFF/, ""));
    if (!manifest?.pi && !manifest?.keywords?.includes?.("pi-package")) continue;
    const base = file.slice(0, -"package.json".length);
    const sources = manifest.pi?.skills ?? ["skills"];
    if (!Array.isArray(sources)) throw new Error("Pi 技能来源无效");
    for (const source of sources) {
      if (typeof source !== "string") throw new Error("Pi 技能路径无效");
      const relative = source.replace(/^\.\//, "").replace(/\/$/, "").replace(/\/SKILL\.md$/, "");
      checkPath(relative);
      roots.push(base + relative + "/");
    }
    return roots;
  }
  return null;
}

export function packageChoices(files: PackageFiles) {
  const roots = piRoots(files);
  const choices = [];
  for (const [file, bytes] of files) {
    if (!/(^|\/)SKILL\.md$/.test(file) || /(^|\/)(node_modules|__MACOSX|\.git)\//.test(file)) continue;
    if (roots && !roots.some(root => file.startsWith(root))) continue;
    const prefix = file.slice(0, -"SKILL.md".length);
    const content = decodeMarkdown(bytes);
    const {frontmatter} = parseFrontmatter(content);
    const id = isStandardManifest(frontmatter) ? validateSkillSummary(frontmatter).name : frontmatter.id;
    if (typeof id !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) throw new Error("技能标识无效");
    checkSkillId(id);
    choices.push({file, prefix, id, content});
  }
  if (!choices.length) throw new Error("未找到可导入的 SKILL.md");
  return choices;
}

export function selectFiles(files: PackageFiles, prefix: string) {
  const result: PackageFiles = new Map();
  for (const [name, data] of files) {
    if (!name.startsWith(prefix)) continue;
    const relative = name.slice(prefix.length);
    if (relative.endsWith("/SKILL.md")) throw new Error("技能目录不能包含其他技能");
    if (!/(^|\/)(\.git|__MACOSX|\.DS_Store)(\/|$)/.test(relative)) result.set(relative, data);
  }
  return result;
}

export function checkSkillId(id: string) {
  checkPath(id);
  if (id.includes("/") || /^[._]/.test(id)) throw new Error("技能标识无效");
}

export async function checkDirectory(root: string, dir: string) {
  const relative = path.relative(root, dir);
  if (path.isAbsolute(relative)) throw new Error("技能目录超出安装范围");
  checkPath(relative.split(path.sep).join("/"));
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    if (!(await fs.lstat(current)).isDirectory()) throw new Error("技能目录不支持链接");
  }
}

export async function readPackageFiles(root: string, dir: string) {
  await checkDirectory(root, dir);
  const input = new PackageInput();
  async function visit(prefix: string) {
    for (const item of await fs.readdir(path.join(dir, prefix), {withFileTypes: true})) {
      const file = prefix + item.name;
      const target = path.join(dir, file);
      if (item.isDirectory()) await visit(file + "/");
      else if (item.isFile() && (await fs.lstat(target)).size <= MAX_BYTES) input.add(file, await fs.readFile(target));
      else throw new Error("无法导出链接、特殊文件或超大文件");
    }
  }
  await visit("");
  return input.files;
}

export async function exportPackage(root: string, dir: string) {
  const files = await readPackageFiles(root, dir);
  const zip = new AdmZip();
  for (const [file, bytes] of files) zip.addFile(path.basename(dir) + "/" + file, bytes);
  const archive = zip.toBuffer();
  if (archive.length > MAX_BYTES) throw new Error("导出 ZIP 超过 32 MiB");
  return archive;
}
