import fs from "node:fs";
import path from "node:path";
import { getSqlite } from "@/db/index.js";
import { buildPrivateAgentWorkspacePath, resolvePrivateAgentWorkspaceStorageRoot } from "./agent-workspace.service.js";
import { attachmentStorageRoot } from "./attachment-storage.service.js";
import { chatMediaService } from "./chat-media.service.js";
import { LOG_FILE, ERROR_LOG_FILE, LOG_DIR } from "@/logger";

export type FileKind = "attachment" | "image" | "audio" | "private" | "log";
export type FileEntry = {
  kind: FileKind;
  path: string;
  stamp: string;
  bytes: number;
  directory: boolean;
};

export function storageRoots() {
  const { imageGenerationRoot, ttsRoot } = chatMediaService.managedRoots();
  return {
    attachment: attachmentStorageRoot, image: imageGenerationRoot, audio: ttsRoot,
    private: resolvePrivateAgentWorkspaceStorageRoot(), log: LOG_DIR,
  };
}
export type Roots = ReturnType<typeof storageRoots>;

export const logFiles = () => [LOG_FILE, ERROR_LOG_FILE];

// A second spelling can refer to the same file on a case-insensitive volume.
// Conservatively keep ambiguous names on case-sensitive volumes as well.
export const storageKey = (name: string) => name.normalize("NFC").toLowerCase();

export function referencedAttachmentNames() {
  const refs = new Map<string, Set<string>>();
  const rows = getSqlite().prepare(
    "SELECT thread_id, parts_json FROM messages WHERE instr(parts_json, 'attachments') > 0",
  ).iterate() as Iterable<{thread_id: string; parts_json: string}>;
  for (const row of rows) {
    try {
      const parts: unknown = JSON.parse(row.parts_json);
      if (!Array.isArray(parts)) return;
      for (const part of parts) {
        const url = part?.type === "file" ? part.data : part?.type === "image" ? part.image : null;
        if (typeof url !== "string" || !url.includes("attachments")) continue;
        const pathname = new URL(url, "http://localhost").pathname;
        if (!pathname.startsWith("/attachments/")) continue;
        const name = storageKey(path.basename(decodeURIComponent(pathname.slice("/attachments/".length))));
        if (!name || /[\\/]/.test(name)) continue;
        const ids = refs.get(name) ?? new Set<string>();
        ids.add(row.thread_id);
        refs.set(name, ids);
      }
    } catch (error) {
      // An unreadable reference invalidates proof of exclusivity for uploads,
      // but does not affect unrelated items such as explicit log cleanup.
      if (error instanceof SyntaxError || error instanceof URIError || error instanceof TypeError) return;
      throw error;
    }
  }
  return refs;
}

export function privateDirectory(roots: Roots, userId: number, threadId: string) {
  return buildPrivateAgentWorkspacePath({ storageRoot: roots.private, userId, threadId });
}

// The caller supplies a trusted service root, never a path from the request.
// Check each component before traversing it, including on retries.
export function inspectEntry(roots: Roots, kind: FileKind, file: string): FileEntry | undefined {
  const root = roots[kind];
  if (!root || !path.isAbsolute(file)) throw new Error("Unmanaged path");
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Outside storage root");
  let current = root;
  let stat = fs.lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid storage root");
  for (const component of relative.split(path.sep)) {
    current = path.join(current, component);
    stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) throw new Error("Linked entry");
  }
  if ((!stat.isFile() || stat.nlink !== 1) && !(kind === "private" && stat.isDirectory())) {
    throw new Error("Unsafe entry");
  }
  const directory = stat.isDirectory();
  // Directory timestamps change when a confirmed child is removed. Its
  // identity stays fixed and rmdir will reject any unexpected new children.
  const stamp = [stat.dev, stat.ino, stat.birthtimeMs, ...(directory ? [] : [stat.size, stat.mtimeMs, stat.ctimeMs])].join(":");
  return { kind, path: current, stamp, bytes: directory ? 0 : stat.size, directory };
}

export function privateEntries(roots: Roots, userId: number, threadId: string, workspaceRoots: string[]) {
  const root = privateDirectory(roots, userId, threadId);
  const items: FileEntry[] = [];
  const visit = (item: string) => {
    const entry = inspectEntry(roots, "private", item);
    if (!entry) return;
    if (item === root && !entry.directory) throw new Error("Invalid private directory");
    if (entry.directory) {
      const names = fs.readdirSync(item).sort((left, right) => {
        if (left === right) return 0;
        return left < right ? -1 : 1;
      });
      for (const name of names) visit(path.join(item, name));
    }
    items.push(entry);
  };
  if (workspaceRoots.some(value => contains(value, root) || contains(root, value))) {
    throw new Error("User workspace overlaps private directory");
  }
  visit(root);
  return items;
}

export const contains = (root: string, file: string) => {
  const relative = path.relative(storageKey(root), storageKey(file));
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

export function removeEntry(roots: Roots, entry: FileEntry) {
  const current = inspectEntry(roots, entry.kind, entry.path);
  if (!current) return 0;
  if (current.stamp !== entry.stamp || current.directory !== entry.directory) throw new Error("Storage changed");
  if (current.directory) fs.rmdirSync(current.path);
  else if (entry.kind === "log") {
    const fd = fs.openSync(entry.path, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(fd);
      if (stat.size !== entry.bytes || stat.ino !== Number(entry.stamp.split(":")[1]) || stat.nlink !== 1) {
        throw new Error("Log changed");
      }
      fs.ftruncateSync(fd, 0);
    } finally { fs.closeSync(fd); }
  } else fs.unlinkSync(current.path);
  return current.bytes;
}
