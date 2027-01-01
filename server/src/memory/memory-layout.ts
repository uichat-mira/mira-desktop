import { lstatSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export const MEMORY_SCHEMA_VERSION = 4;

// Moving the complete legacy directory is the cutover point. Never consult
// a restored V1 file when the corresponding archive is present.
export function memoryPaths(root: string, userId: number) {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Invalid memory owner");
  const v2 = path.join(root, "v2", String(userId));
  return {
    legacy: path.join(root, "users", String(userId)),
    archive: path.join(v2, "legacy"),
    database: path.join(v2, "memory.sqlite"),
  };
}

export function isVersionedMemory(root: string, userId: number) {
  const { archive, database } = memoryPaths(root, userId);
  const stat = lstatSync(archive, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("Invalid memory archive");
  if (stat) return true;
  // The normal path needs only the archive stat. If an archive disappears
  // outside rollback, the durable activation flag still prevents V1 replay.
  if (!lstatSync(database, { throwIfNoEntry: false })) return false;
  const db = new Database(database, { fileMustExist: true, readonly: true });
  try {
    const version = db.pragma("user_version", { simple: true });
    if (version === 0) return false;
    const state = db
      .prepare<[number], { published: number }>("SELECT published FROM settings WHERE owner=?")
      .get(userId);
    if (!state || (version !== 2 && version !== 3 && version !== MEMORY_SCHEMA_VERSION)) {
      throw new Error("Memory store version or owner mismatch");
    }
    return state.published === 1;
  } finally {
    db.close();
  }
}

export function legacyMemoryDirectory(root: string, userId: number) {
  if (isVersionedMemory(root, userId)) throw new Error("Legacy memory store retired");
  return memoryPaths(root, userId).legacy;
}
