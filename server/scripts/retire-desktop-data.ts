import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import fs from "node:fs";
import path from "node:path";
import { cleanRetiredDesktopData } from "../src/db/retired-desktop-cleanup.js";

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args[0] !== "--apply") {
    throw new Error("Usage: pnpm --dir server exec tsx scripts/retire-desktop-data.ts --apply <existing-db> <new-backup-file>");
  }
  const source = path.resolve(args[1]!);
  const backup = path.resolve(args[2]!);
  if (!fs.statSync(source).isFile() || fs.existsSync(backup) || source === backup) {
    throw new Error("Specify an existing database and a new, distinct backup path");
  }
  const db = new Database(source, { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    sqliteVec.load(db);
    db.pragma("busy_timeout = 1000");
    // SQLite online backup includes committed WAL content. Never overwrite an existing backup.
    fs.closeSync(fs.openSync(backup, "wx", 0o600));
    await db.backup(backup);
    const result = cleanRetiredDesktopData(db);
    console.log(JSON.stringify({ backup, ...result }, null, 2));
  } finally {
    db.close();
  }
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
