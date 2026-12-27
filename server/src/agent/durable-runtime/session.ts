import { createHash } from "node:crypto";
import path from "node:path";
import { createRegistry, type HarnessOptions, type ModelRef, type ConversationId, type EntryRecord, type Cursor, type Tx } from "@earendil-works/pi-durable";
import { openDurableDriver } from "./driver";

export type DurableCandidateOwner = Readonly<{ userId: number; runId: string }>;

export function durableStoreFilename(owner:DurableCandidateOwner) {
  return createHash("sha256").update(JSON.stringify([owner.userId,owner.runId])).digest("hex")+".sqlite";
}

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
  // Post-answer tasks can only re-open the existing, already-bound store.
  const { harness: session, context, close } = await openDurableDriver(
    input.storageRoot, durableStoreFilename(input.owner), input.model ? "create-or-open" : "reopen",
    {
      models: input.models,
      registry: input.registry ?? createRegistry(),
      settings: input.settings,
      onReport: input.onReport,
    },
  );
  try {
    const conversation = await session.root(context, input.model ? { agent: { model: input.model } } : undefined);
    const bound = (await conversation.agent(context)).model;
    if (!bound || (input.model && (bound.provider !== input.model.provider || bound.modelId !== input.model.modelId))) {
      throw new Error("Durable candidate model binding changed.");
    }
    return { harness: session, conversation, context, close };
  } catch (error) {
    await close();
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
