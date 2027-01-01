import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, type HarnessOptions, type Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

// A Durable Session has a single driving backend process. This set prevents
// duplicate opens in that process; the OS-backed lock below covers other processes.
const openStores = new Map<string, symbol>();

// Callers derive the filename and the allowed capabilities from the trusted owner.
export async function openDurableDriver(
  directory: string,
  filename: string,
  mode: "create-or-open" | "reopen",
  options: Pick<HarnessOptions, "models" | "registry" | "settings" | "onReport">,
  beforeOpen?: (storage: Storage) => Promise<void>,
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(await realpath(directory), filename);
  if (mode === "reopen" && !existsSync(file)) throw Error("Durable store unavailable");
  if (openStores.has(file)) throw new Error("Durable candidate Session is already open.");
  const lease = Symbol();
  openStores.set(file, lease);
  const release = () => {
    if (openStores.get(file) === lease) openStores.delete(file);
  };

  // A separate empty SQLite file is an OS-backed driver mutex, not a state
  // store. SQLite releases its write lock on process death, including SIGKILL.
  // Do not unlink the file: concurrent contenders must lock the same inode.
  let driverLock: DatabaseSync | undefined;
  const releaseDriver = () => {
    try { driverLock?.close(); }
    finally { driverLock = undefined; release(); }
  };
  const context = BACKGROUND_CONTEXT;
  let storage: Awaited<ReturnType<typeof openNodeSqliteStorage>> | undefined;
  let harness: Harness | undefined;
  try {
    driverLock = new DatabaseSync(file + ".driver-lock");
    driverLock.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");
    storage = await openNodeSqliteStorage(file);
    if (beforeOpen) await beforeOpen(storage);
    // Keep native timer wakes for both generation retries and maintenance.
    harness = await Harness.open(storage, options, context);
    const session = harness;
    void session.closed.then(releaseDriver);
    return { harness: session, file, context, close: () => session.close(context) };
  } catch (error) {
    try {
      if (harness) await harness.close(context);
      else if (storage) await storage.close(context);
    } finally {
      releaseDriver();
    }
    throw error;
  }
}
