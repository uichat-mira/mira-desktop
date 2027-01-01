import fs from "node:fs/promises";
import path from "node:path";
import { getSqlite } from "@/db/index.js";
import { hasSqliteTable } from "@/db/sqlite-utils.js";
import { attachmentStorageRoot } from "./attachment-storage.service.js";
import { chatMediaService } from "./chat-media.service.js";

type FileKind = "attachment" | "tts";
type Receipt = {
  kind: FileKind;
  file_name: string;
  stamp: string;
};
type ExpiredFile = {
  category: "temporary" | "expired";
  root: string;
  path: string;
};

// A failed upload can be retried by a draft. Give it a week before offering
// unused bytes for cleanup. A successful voice output is never a default item.
const GRACE_MS = 7 * 24 * 60 * 60 * 1000;
// Keep the uploader's dotfiles and arbitrarily long, numeric or Unicode extensions.
const UPLOAD_NAME = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.[^/\\\0]*$/u;
const AUDIO_NAME = /^[\da-f]{32}\.[a-z0-9]{1,10}$/;

function managedFile(kind: FileKind, name: string) {
  const root = kind === "attachment" ? attachmentStorageRoot : chatMediaService.managedRoots().ttsRoot;
  if (!root || !(kind === "attachment" ? UPLOAD_NAME : AUDIO_NAME).test(name)) return;
  return { root, path: path.join(root, name) };
}

// A path alone must never transfer an account's claim to a replacement file.
async function fileStamp(file: string) {
  try {
    const s = await fs.lstat(file, { bigint: true });
    if (s.isFile() && s.nlink === 1n) {
      return [s.dev, s.ino, s.birthtimeNs, s.size, s.mtimeNs].join(":");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function registerStorageOwner(userId: number, kind: FileKind, fileName: string) {
  const file = managedFile(kind, fileName);
  if (!file) throw new Error("Invalid managed file name or root");
  const stamp = await fileStamp(file.path);
  if (!stamp) {
    // A failed synthesizer often never creates its output at all.
    if (kind === "tts") return;
    throw new Error("Uploaded attachment is unavailable");
  }
  getSqlite().prepare(`
    INSERT INTO storage_file_owners (kind, file_name, user_id, created_at, stamp)
    VALUES (?, ?, ?, ?, ?)
  `).run(kind, fileName, userId, new Date().toISOString(), stamp);
}

export function listAttachmentOwners(): Map<string, number> {
  const db = getSqlite();
  if (!hasSqliteTable(db, "storage_file_owners")) return new Map();
  const owners = db.prepare("SELECT file_name, user_id FROM storage_file_owners WHERE kind='attachment'")
    .all() as { file_name: string; user_id: number }[];
  return new Map(owners.map(row => [row.file_name, row.user_id]));
}

export async function storageOwnerMatches(userId: number, kind: FileKind, fileName: string) {
  const db = getSqlite();
  const file = managedFile(kind, fileName);
  if (!file || !hasSqliteTable(db, "storage_file_owners")) return false;
  const recorded = db.prepare(
    "SELECT stamp FROM storage_file_owners WHERE user_id=? AND kind=? AND file_name=?",
  ).pluck().get(userId, kind, fileName);
  return typeof recorded === "string" && recorded === await fileStamp(file.path);
}

export function forgetStorageOwner(userId: number, kind: FileKind, fileName: string) {
  const db = getSqlite();
  if (!hasSqliteTable(db, "storage_file_owners")) return;
  db.prepare("DELETE FROM storage_file_owners WHERE user_id=? AND kind=? AND file_name=?")
    .run(userId, kind, fileName);
}

export async function listExpiredFiles(
  userId: number,
  now: number,
  referenced: (name: string) => boolean,
): Promise<ExpiredFile[]> {
  const db = getSqlite();
  if (!hasSqliteTable(db, "storage_file_owners")) return [];
  const cutoff = new Date(now - GRACE_MS).toISOString();
  const receipts = db.prepare(`
    SELECT kind, file_name, stamp FROM storage_file_owners
    WHERE user_id=? AND julianday(created_at) <= julianday(?)
  `).all(userId, cutoff) as Receipt[];
  const hasMedia = hasSqliteTable(db, "chat_media");
  const failedVoice = hasMedia && hasSqliteTable(db, "tts_synthesis_jobs") && db.prepare(`
    SELECT 1 FROM tts_synthesis_jobs AS job
    WHERE job.id=? AND job.output_path=? AND job.status='failed'
      AND julianday(job.completed_at) <= julianday(?)
      AND NOT EXISTS (
        SELECT 1 FROM chat_media WHERE task_id=job.id OR absolute_path=job.output_path
      )
  `);
  const files: ExpiredFile[] = [];
  for (const { kind, file_name: name, stamp } of receipts) {
    const file = managedFile(kind, name);
    if (!file) continue;
    // Protect every thread's references, not merely the currently visible ones.
    if (kind === "attachment") {
      if (referenced(name)) continue;
    } else if (!failedVoice || !failedVoice.get(path.parse(name).name, file.path, cutoff)) {
      continue;
    }
    if (await fileStamp(file.path) !== stamp) continue;
    files.push({ category: kind === "attachment" ? "temporary" : "expired", ...file });
  }
  return files;
}
