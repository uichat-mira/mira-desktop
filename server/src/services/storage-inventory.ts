import { createHash } from "node:crypto";
import path from "node:path";
import { getSqlite } from "@/db/index.js";
import { hasSqliteTable } from "@/db/sqlite-utils";
import { protectedThreadIds } from "./storage-thread-guard.js";
import { listAttachmentOwners, listExpiredFiles, storageOwnerMatches } from "./storage-expiry.js";
import {
  contains, inspectEntry, logFiles, privateDirectory, privateEntries,
  referencedAttachmentNames, storageKey, storageRoots, type FileEntry, type Roots,
} from "./storage-files.js";

export const categories = ["temporary", "expired", "logs", "media", "history", "archived"] as const;
export type Category = typeof categories[number];
export type Selection = { categories: Category[]; olderThanDays: 0 | 30 | 90 | 180 };
type ThreadRow = { id: string; status: string; updated_at: string; created_at: string; count: number; tail: number };
export type MediaRow = { id: string; thread_id: string; message_id: string; media_type: "image" | "audio"; absolute_path: string };
export type Candidate = {
  key: string;
  category: Category;
  files: FileEntry[];
  thread?: ThreadRow;
  media?: MediaRow;
  pending?: string;
  updatedAt?: string;
  messageDigest?: string;
  mediaIds?: string[];
  threadId?: string;
};
export type Summary = { count: number; bytes: number; protectedCount: number };
export type Inventory = {
  categories: Record<Category, Summary>;
  selected: Candidate[];
  estimatedBytes: number;
  protectedCount: number;
  roots: Roots;
  revision: string;
};

export function fingerprint(item: Candidate) {
  return createHash("sha256").update(JSON.stringify(item)).digest("hex");
}

// Detect concurrent changes across async filesystem reads, including writes
// on this connection (which SQLite's data_version alone does not cover).
export function revision() {
  const db = getSqlite();
  return String(db.pragma("data_version", { simple: true })) + "/" +
    String(db.prepare("SELECT total_changes()").pluck().get());
}

function mediaRows() {
  const db = getSqlite();
  return hasSqliteTable(db, "chat_media")
    ? db.prepare("SELECT id, thread_id, message_id, media_type, absolute_path FROM chat_media ORDER BY id").all() as MediaRow[]
    : [];
}

export type PendingFiles = Pick<Candidate, "key" | "category" | "threadId" | "updatedAt" | "files">;

// SQLite datetime('now') is UTC but has no timezone suffix. ISO timestamps
// written by the application already include their timezone.
function updatedBefore(value: string | undefined, cutoff: number) {
  if (!value) return false;
  const utc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(" ", "T") + "Z" : value;
  return Date.parse(utc) < cutoff;
}

function remainingFiles(userId: number) {
  const db = getSqlite();
  if (!hasSqliteTable(db, "storage_pending_files")) return [];
  return db.prepare("SELECT payload FROM storage_pending_files WHERE user_id=?").pluck().all(userId)
    .map(value => JSON.parse(String(value)) as PendingFiles);
}

export async function inventory(userId: number, selection: Selection, now: number,
  only?: ReadonlySet<string>): Promise<Inventory> {
  const db = getSqlite();
  const roots = storageRoots();
  const start = revision();
  const protectedIds = protectedThreadIds(userId);
  const workspaces = db.prepare("SELECT root_path FROM chat_workspaces WHERE root_path IS NOT NULL AND root_path <> ''")
    .pluck().all() as string[];
  const inWorkspace = (file: string) => workspaces.some(root => contains(root, file));
  const threads = db.prepare(`SELECT t.id,t.status,t.updated_at,t.created_at,
    (SELECT count(*) FROM messages WHERE thread_id=t.id) AS count,
    (SELECT max(rowid) FROM messages WHERE thread_id=t.id) AS tail
    FROM threads t WHERE user_id=? AND status IN ('active','archived') ORDER BY t.id`).all(userId) as ThreadRow[];
  const owned = new Set(threads.map(row => row.id));
  const selected = new Set(selection.categories);
  const summaries = Object.fromEntries(categories.map(key => [key, { count: 0, bytes: 0, protectedCount: 0 }])) as Record<Category, Summary>;
  const candidates: Candidate[] = [];
  const selectedPaths = new Set<string>();
  const pending = remainingFiles(userId);
  const reserved = new Set(pending.flatMap(item => item.files.map(entry => entry.path)));
  const refs = referencedAttachmentNames();
  const referenced = (name: string) => !refs || refs.has(storageKey(name));
  const media = mediaRows();
  const mediaPaths = new Set<string>();
  const sharedMedia = new Set<string>();
  for (const row of media) {
    const key = storageKey(path.resolve(row.absolute_path));
    if (mediaPaths.has(key)) sharedMedia.add(key);
    mediaPaths.add(key);
  }
  const files = new Map<string, FileEntry[]>();
  const mediaByThread = new Map<string, Candidate[]>();
  const addFile = (id: string, entry: FileEntry) => {
    const list = files.get(id) ?? [];
    list.push(entry);
    files.set(id, list);
  };
  const add = (item: Candidate, include = true) => {
    if (only && !only.has(item.key)) return;
    const stat = summaries[item.category];
    stat.count++;
    stat.bytes += item.files.reduce((sum, file) => sum + file.bytes, 0);
    if (include && selected.has(item.category)) candidates.push(item);
  };

  for (const file of logFiles()) {
    try {
      if (inWorkspace(file)) throw new Error("Workspace log");
      const entry = inspectEntry(roots, "log", file);
      if (entry && entry.bytes > 0) add({ key: "logs:" + file, category: "logs", files: [entry] });
    } catch { summaries.logs.protectedCount++; }
  }

  const expired = await listExpiredFiles(userId, now, referenced);
  for (const item of expired) {
    const kind = item.category === "temporary" ? "attachment" : "audio";
    try {
      if (reserved.has(item.path) || inWorkspace(item.path) || mediaPaths.has(storageKey(item.path)) ||
          item.root !== roots[kind]) continue;
      const entry = inspectEntry(roots, kind, item.path);
      if (entry) add({ key: item.category + ":" + item.path, category: item.category, files: [entry] });
    } catch { summaries[item.category].protectedCount++; }
  }

  // A URL in a message is not proof that its author owns the uploaded file.
  // Legacy uploads without a receipt, and uploads referenced elsewhere, stay.
  for (const [name, owner] of listAttachmentOwners()) {
    if (owner !== userId) continue;
    const linked = refs?.get(storageKey(name));
    if (!linked || linked.size !== 1) continue;
    const [id] = linked;
    if (!owned.has(id) || protectedIds.has(id)) continue;
    const file = path.join(roots.attachment, name);
    if (reserved.has(file) || inWorkspace(file)) continue;
    try {
      const entry = inspectEntry(roots, "attachment", file);
      if (entry && await storageOwnerMatches(userId, "attachment", name)) addFile(id, entry);
    } catch { protectedIds.add(id); }
  }

  const validMessage = db.prepare("SELECT 1 FROM messages WHERE id=? AND thread_id=?");
  const invalidMedia = new Set<string>();
  for (const row of media) {
    const id = row.thread_id;
    if (!owned.has(id)) continue;
    try {
      if (protectedIds.has(id) || inWorkspace(row.absolute_path) ||
          sharedMedia.has(storageKey(path.resolve(row.absolute_path))) ||
          !validMessage.get(row.message_id, id)) {
        invalidMedia.add(id);
        continue;
      }
      const entry = inspectEntry(roots, row.media_type, row.absolute_path);
      if (!entry) continue;
      addFile(id, entry);
      const list = mediaByThread.get(id) ?? [];
      list.push({ key: "media:" + row.id, category: "media", media: row, threadId: id, files: [entry] });
      mediaByThread.set(id, list);
    } catch { invalidMedia.add(id); }
  }

  // Stream one row at a time only for histories the user explicitly selected.
  // An in-place edit need not change the row count, tail or second-resolution clock.
  const messages = db.prepare("SELECT id, role, content, parts_json, metadata, created_at FROM messages WHERE thread_id=? ORDER BY rowid").raw();
  function messageDigest(id: string) {
    const hash = createHash("sha256");
    for (const row of messages.iterate(id)) hash.update(JSON.stringify(row));
    return hash.digest("hex");
  }
  const cutoff = now - selection.olderThanDays * 86_400_000;
  for (const thread of threads) {
    const id = thread.id;
    const category = thread.status === "archived" ? "archived" : "history";
    const eligible = !selection.olderThanDays || updatedBefore(thread.updated_at, cutoff);
    const key = category + ":" + id;
    let included = false;
    if (eligible && (!only || only.has(key))) {
      if (protectedIds.has(id) || invalidMedia.has(id)) summaries[category].protectedCount++;
      else {
        try {
          const entries = privateEntries(roots, userId, id, workspaces);
          included = selected.has(category);
          add({ key, category, thread, threadId: id, files: [...entries, ...(files.get(id) ?? [])],
            messageDigest: included ? messageDigest(id) : undefined,
            mediaIds: mediaByThread.get(id)?.map(item => item.key),
          });
        } catch { summaries[category].protectedCount++; }
      }
    }
    for (const item of mediaByThread.get(id) ?? []) add(item, !included);
  }
  for (const row of media) if (invalidMedia.has(row.thread_id)) summaries.media.protectedCount++;

  // A failed physical removal can outlive the thread. Replay only exact
  // confirmed entries, never rescan a directory for replacement files.
  for (const item of pending) {
    if (only && !only.has(item.key)) continue;
    if ((item.category === "history" || item.category === "archived") && selection.olderThanDays &&
        !updatedBefore(item.updatedAt, cutoff)) continue;
    try {
      const kept: FileEntry[] = [];
      for (const original of item.files) {
        if (original.kind === "log" || inWorkspace(original.path) || mediaPaths.has(storageKey(original.path)) ||
            (item.threadId && (owned.has(item.threadId) && original.kind === "private" || protectedIds.has(item.threadId))) ||
            (original.kind === "attachment" && referenced(path.basename(original.path))) ||
            (original.kind === "private" && (!item.threadId || !contains(privateDirectory(roots, userId, item.threadId), original.path)))) {
          throw new Error("Reused file");
        }
        const current = inspectEntry(roots, original.kind, original.path);
        if (!current) continue;
        if (current.stamp !== original.stamp) throw new Error("Replaced file");
        kept.push(current);
      }
      add({ ...item, pending: item.key, files: kept });
    } catch { summaries[item.category].protectedCount++; }
  }

  let estimatedBytes = 0;
  for (const item of candidates) {
    for (const entry of item.files) {
      if (!selectedPaths.has(entry.path)) estimatedBytes += entry.bytes;
      selectedPaths.add(entry.path);
    }
  }
  return {
    roots, revision: start, categories: summaries, selected: candidates, estimatedBytes,
    protectedCount: [...selected].reduce((total, category) => total + summaries[category].protectedCount, 0),
  };
}
