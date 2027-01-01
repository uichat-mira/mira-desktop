import path from "node:path";
import { randomUUID } from "node:crypto";
import { getSqlite } from "@/db/index.js";
import { hasSqliteTable } from "@/db/sqlite-utils";
import { createRouteError } from "@/utils/route-errors.js";
import { forgetStorageOwner } from "./storage-expiry.js";
import { inspectEntry, removeEntry, type FileEntry, type Roots } from "./storage-files.js";
import { deleteSettledThreadData, protectedThreadIds } from "./storage-thread-guard.js";
import {
  inventory, fingerprint, revision,
  type Selection, type Candidate, type MediaRow, type PendingFiles,
} from "./storage-inventory.js";

type Ticket = {
  userId: number;
  expires: number;
  selection: Selection;
  scope: Map<string, string>;
  retry: boolean;
};

const tickets = new Map<string, Ticket>();
const stale = () => createRouteError({
  statusCode: 409, code: "STORAGE_PREVIEW_STALE", message: "Storage changed. Preview again before clearing.",
});

// Only digests and stable identifiers live in the bounded confirmation cache.
// A process restart, an account change or a replay always needs a new preview.
function issue(ticket: Omit<Ticket, "expires">) {
  const now = Date.now();
  for (const [key, value] of tickets) if (value.expires <= now) tickets.delete(key);
  if (tickets.size >= 32) tickets.delete(tickets.keys().next().value!);
  const id = randomUUID();
  tickets.set(id, { ...ticket, expires: now + 5 * 60_000 });
  return id;
}

function take(userId: number, token: string, retry: boolean) {
  const ticket = tickets.get(token);
  if (!ticket || ticket.retry !== retry || ticket.userId !== userId || ticket.expires <= Date.now()) throw stale();
  // A retried or cancelled preview is a read. Only execution consumes a token.
  if (!retry) tickets.delete(token);
  return ticket;
}

export async function previewStorage(userId: number, input: Selection | { retryToken: string }) {
  const ticket = "retryToken" in input ? take(userId, input.retryToken, true) : undefined;
  const selection = "categories" in input ? input : ticket!.selection;
  const view = await inventory(userId, selection, Date.now(), ticket && new Set(ticket.scope.keys()));
  const scope = new Map(view.selected.map(item => [item.key, fingerprint(item)]));
  return {
    token: issue({ userId, selection, scope, retry: false }),
    categories: view.categories,
    selectedCount: scope.size,
    estimatedBytes: view.estimatedBytes,
    protectedCount: view.protectedCount,
  };
}

function detachMedia(row: MediaRow) {
  const db = getSqlite();
  const field = row.media_type === "audio" ? "$.media.tts" : "$.media.image";
  db.prepare(`UPDATE messages SET metadata=json_remove(metadata, ?)
    WHERE id=? AND thread_id=? AND json_extract(metadata, ?)=?`)
    .run(field, row.message_id, row.thread_id, field + ".mediaId", row.id);
  if (!db.prepare("DELETE FROM chat_media WHERE id=? AND thread_id=? AND message_id=?")
    .run(row.id, row.thread_id, row.message_id).changes) throw stale();
}

function savePending(userId: number, group: PendingFiles) {
  getSqlite().prepare(`INSERT INTO storage_pending_files (id,user_id,payload) VALUES (?,?,?)
    ON CONFLICT(id) DO UPDATE SET payload=excluded.payload WHERE user_id=excluded.user_id`)
    .run(group.key, userId, JSON.stringify(group));
}

// Commit the owned records and an exact file manifest together. No unlink
// occurs until SQLite commits; a busy file or crash leaves an explicit retry.
function commitItem(userId: number, item: Candidate, roots: Roots): PendingFiles | undefined {
  const db = getSqlite();
  const manifest = {
    category: item.category, threadId: item.threadId,
    updatedAt: item.thread?.updated_at ?? item.updatedAt, files: item.files,
  };
  if (item.pending) return { key: item.pending, ...manifest };
  for (const file of item.files) {
    if (inspectEntry(roots, file.kind, file.path)?.stamp !== file.stamp) throw stale();
  }
  if (item.thread) {
    const id = item.thread.id;
    deleteSettledThreadData(userId, id);
    if (hasSqliteTable(db, "chat_media")) db.prepare("DELETE FROM chat_media WHERE thread_id=?").run(id);
    const changes = db.prepare("DELETE FROM threads WHERE id=? AND user_id=? AND status=? AND updated_at=?")
      .run(id, userId, item.thread.status, item.thread.updated_at).changes;
    if (changes !== 1) throw stale();
  } else if (item.media) detachMedia(item.media);
  if (!item.files.length || item.category === "logs") return;
  const group = { key: "pending:" + randomUUID(), ...manifest };
  savePending(userId, group);
  return group;
}

type Result = {
  cleaned: number; failed: number; skipped: number; releasedBytes: number;
  deletedThreads: number; deletedMessages: number; retryToken?: string;
};

function release(userId: number, group: PendingFiles, roots: Roots, result: Result) {
  const remaining: FileEntry[] = [];
  for (const entry of group.files) {
    try {
      result.releasedBytes += removeEntry(roots, entry);
      if (entry.kind === "attachment" || entry.kind === "audio") {
        forgetStorageOwner(userId, entry.kind === "attachment" ? "attachment" : "tts", path.basename(entry.path));
      }
    } catch {
      remaining.push(entry);
    }
  }
  if (remaining.length) {
    savePending(userId, { ...group, files: remaining });
    return false;
  }
  getSqlite().prepare("DELETE FROM storage_pending_files WHERE id=? AND user_id=?").run(group.key, userId);
  return true;
}

export async function executeStorage(userId: number, token: string): Promise<Result> {
  const ticket = take(userId, token, false);
  if (!ticket.scope.size) throw stale();
  const { selection, scope } = ticket;
  const view = await inventory(userId, selection, Date.now(), new Set(scope.keys()));
  const result: Result = {
    cleaned: 0, skipped: scope.size, failed: 0, releasedBytes: 0, deletedThreads: 0, deletedMessages: 0,
  };
  const failed = new Map<string, string>();
  const work: Array<{ item: Candidate; group?: PendingFiles }> = [];
  const db = getSqlite();
  db.transaction(() => {
    if (revision() !== view.revision) throw stale();
    const protectedIds = protectedThreadIds(userId);
    for (const item of view.selected) {
      if (scope.get(item.key) !== fingerprint(item) || (item.threadId && protectedIds.has(item.threadId))) continue;
      result.skipped--;
      try {
        const group = db.transaction(() => commitItem(userId, item, view.roots))();
        work.push({ item, group });
        if (item.thread) {
          result.deletedThreads++;
          result.deletedMessages += item.thread.count;
        }
      } catch {
        failed.set(item.key, "");
      }
    }
    if (result.skipped === scope.size) throw stale();
  }).immediate();

  for (const { item, group } of work) {
    try {
      if (item.category === "logs") result.releasedBytes += removeEntry(view.roots, item.files[0]);
      else if (group && !release(userId, group, view.roots, result)) {
        failed.set(group.key, "");
        continue;
      }
      result.cleaned++;
    } catch {
      failed.set(group?.key ?? item.key, "");
    }
  }
  result.failed = failed.size;
  if (failed.size) result.retryToken = issue({ userId, selection, scope: failed, retry: true });
  return result;
}
