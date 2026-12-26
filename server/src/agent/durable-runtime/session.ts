import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, createRegistry, type HarnessOptions, type ModelRef, type ConversationId, type EntryRecord, type Cursor, type Tx } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export type DurableCandidateOwner = Readonly<{ userId: number; runId: string }>;

export function durableStoreFilename(owner:DurableCandidateOwner) {
  return createHash("sha256").update(JSON.stringify([owner.userId,owner.runId])).digest("hex")+".sqlite";
}

// A candidate Session has a single driving backend process. This set prevents
// duplicate opens in that process; the OS-backed lock below covers other processes.
const openStores = new Map<string, symbol>();

export async function openDurableCandidate(input: {
  /** Trusted server-owned directory, never a model- or request-supplied path. */
  storageRoot: string;
  owner: DurableCandidateOwner;
  model: ModelRef | null;
  models: HarnessOptions["models"];
  registry?: HarnessOptions["registry"];
  settings?: HarnessOptions["settings"];
  onReport?: HarnessOptions["onReport"];
}) {
  if (!path.isAbsolute(input.storageRoot) ||
      !Number.isSafeInteger(input.owner.userId) || input.owner.userId <= 0 ||
      !input.owner.runId.trim() || input.owner.runId.includes("\0")) {
    throw new Error("Invalid durable candidate storage ownership.");
  }
  await mkdir(input.storageRoot, { recursive: true, mode: 0o700 });
  const root = await realpath(input.storageRoot);
  const file = path.join(root,durableStoreFilename(input.owner));
  // Post-answer tasks can only re-open the existing, already-bound store.
  if (input.model === null && !existsSync(file)) throw Error("Durable store unavailable");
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
    harness = await Harness.open(storage, {
      models: input.models,
      registry: input.registry ?? createRegistry(),
      settings: input.settings,
      onReport: input.onReport,
      // Keep Durable's native timer-based wake scheduling. A no-op onWake
      // would disable automatic timer wakeups, including generation retries.
    }, context);
    const session = harness;
    void session.closed.then(releaseDriver);
    const conversation = await session.root(context, input.model ? { agent: { model: input.model } } : undefined);
    const bound = (await conversation.agent(context)).model;
    if (!bound || (input.model && (bound.provider !== input.model.provider || bound.modelId !== input.model.modelId))) {
      throw new Error("Durable candidate model binding changed.");
    }
    return { harness: session, conversation, context, close: () => session.close(context) };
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

/** The durable history is the authority for receipts and scope, even after
 * Pi removes old entries from the model-visible context. */
export async function readNativeEntries(tx: Tx, conversationId: ConversationId) {
  const entries: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await tx.scanEntries({ conversationId, order: "ascending" }, 128, cursor);
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined);
  return entries;
}
