import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type Database from "better-sqlite3";
import { isMemoryKind } from "./file-memory.repository.js";
import { isValidContent } from "./memory-policy.js";
import {
  appendRevision,
  consumeSource,
  currentRevision,
  memoryDatabasePath,
  normalizeMemory,
  withMemoryDatabase,
  type Revision,
} from "./memory-versions.js";
import {
  MemoryChangeError,
  type ConversationMemorySource,
  type MemoryChange,
  type MemoryPreview,
  type MemoryReceipt,
  type MemoryRecord,
  type MemorySource,
  type MemoryTarget,
} from "./types.js";

type Db = Database.Database;
type FactChange = Exclude<MemoryChange, { action: "undo" }>;

function requireTarget(db: Db, target: MemoryTarget) {
  const head = currentRevision(db, target.id);
  if (!head) throw new MemoryChangeError("missing");
  if (head.version !== target.expectedVersion || !head.record) {
    throw new MemoryChangeError("conflict");
  }
  return { head, record: JSON.parse(head.record) as MemoryRecord };
}

function undo(db: Db, receiptId: string) {
  const row = db
    .prepare<[string], { receipt: string }>("SELECT receipt FROM operations WHERE receiptId=?")
    .get(receiptId);
  if (!row) throw new MemoryChangeError("missing");
  const receipt: MemoryReceipt = JSON.parse(row.receipt);
  const head = currentRevision(db, receipt.id);
  if (receipt.action === "undo" || !head || head.version !== receipt.version) {
    throw new MemoryChangeError("conflict");
  }
  const previous = db
    .prepare<[string, number], Revision>("SELECT * FROM revisions WHERE id=? AND version=?")
    .get(head.id, head.version - 1);
  if (!previous && receipt.action !== "create") throw new Error("Missing prior revision");
  return {
    id: head.id,
    version: head.version + 1,
    record: previous?.record ? (JSON.parse(previous.record) as MemoryRecord) : null,
  };
}

function revise(db: Db, change: FactChange, source: MemorySource, now: string) {
  const prior = change.action === "create" ? null : requireTarget(db, change);
  const id = prior?.head.id ?? `mem_${randomUUID()}`;
  const version = (prior?.head.version ?? 0) + 1;
  if (change.action === "forget") return { id, version, record: null };
  if (!isValidContent(change.content) || !isMemoryKind(change.kind)) {
    throw new MemoryChangeError("invalid");
  }
  const content = change.content.trim();
  if (
    prior &&
    prior.record.kind === change.kind &&
    normalizeMemory(prior.record.content) === normalizeMemory(content)
  ) {
    throw new MemoryChangeError("conflict");
  }
  // An earlier version's evidence still belongs to that version, not to its correction.
  const record: MemoryRecord = {
    id,
    version,
    content,
    kind: change.kind,
    sources: [source],
    createdAt: prior?.record.createdAt ?? now,
    updatedAt: now,
  };
  return { id, version, record };
}

function digestOf(change: MemoryChange, source: MemorySource) {
  const fields = Object.entries(change).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const evidence =
    source.type === "manual"
      ? null
      : [source.threadId, source.userMessageId, source.assistantMessageId, source.revision];
  return createHash("sha256")
    .update(JSON.stringify([fields, evidence]))
    .digest("hex");
}

function lookup(db: Db, change: MemoryChange, source: MemorySource): MemoryReceipt | null {
  const previous = db
    .prepare<
      [string],
      { digest: string; receipt: string }
    >("SELECT digest, receipt FROM operations WHERE operationId=?")
    .get(change.operationId);
  if (!previous) return null;
  if (previous.digest !== digestOf(change, source)) throw new MemoryChangeError("conflict");
  return JSON.parse(previous.receipt);
}

function commit(db: Db, change: MemoryChange, source: MemorySource): MemoryReceipt {
  if (!change.operationId.trim()) throw new MemoryChangeError("invalid");
  const now = new Date().toISOString();
  const { id, version, record } =
    change.action === "undo" ? undo(db, change.receiptId) : revise(db, change, source, now);

  if (
    record &&
    db
      .prepare("SELECT 1 FROM revisions WHERE current=1 AND normalized=? AND id<>?")
      .get(normalizeMemory(record.content), id)
  ) {
    throw new MemoryChangeError("conflict");
  }
  if (record) record.updatedAt = now;
  appendRevision(db, id, version, record, now);
  if (change.action !== "create") {
    db.prepare("UPDATE settings SET barrier=?").run(randomUUID());
  }
  const receipt: MemoryReceipt = {
    receiptId: randomUUID(),
    operationId: change.operationId,
    action: change.action,
    id,
    version,
    active: record !== null,
  };
  db.prepare("INSERT INTO operations VALUES (?,?,?,?)").run(
    change.operationId,
    digestOf(change, source),
    receipt.receiptId,
    JSON.stringify(receipt),
  );
  return receipt;
}

export class VersionedMemoryRepository {
  constructor(
    private readonly root: string,
    private readonly create = true,
  ) {}

  private read<T>(userId: number, fn: (db: Db) => T) {
    return withMemoryDatabase(
      this.root,
      userId,
      (db) => db.transaction(() => fn(db))(),
      this.create,
    );
  }

  private write<T>(userId: number, fn: (db: Db) => T) {
    return withMemoryDatabase(
      this.root,
      userId,
      (db) => db.transaction(() => fn(db)).immediate(),
      this.create,
    );
  }

  snapshot(userId: number, forContext = false) {
    return this.read(userId, (db) => {
      const settings = db
        .prepare<
          [],
          { enabled: number; autoRemember: number }
        >("SELECT enabled,autoRemember FROM settings")
        .get()!;
      if (forContext && !settings.enabled) {
        return {
          enabled: false,
          autoRemember: Boolean(settings.autoRemember),
          updatedAt: null,
          records: [],
        };
      }
      const rows = db
        .prepare<
          [],
          Revision
        >("SELECT * FROM revisions WHERE current=1 ORDER BY changedAt DESC")
        .all();
      return {
        enabled: Boolean(settings.enabled),
        autoRemember: Boolean(settings.autoRemember),
        updatedAt: rows[0]?.changedAt ?? null,
        records: rows.flatMap((row) =>
          row.record ? [JSON.parse(row.record) as MemoryRecord] : [],
        ),
      };
    });
  }

  setEnabled(userId: number, enabled: boolean) {
    this.write(userId, (db) =>
      db
        .prepare("UPDATE settings SET enabled=?, access=? WHERE enabled<>?")
        .run(Number(enabled), randomUUID(), Number(enabled)),
    );
  }

  preview(userId: number, target: MemoryTarget): MemoryPreview {
    if (!existsSync(memoryDatabasePath(this.root, userId)))
      throw new MemoryChangeError("missing");
    return this.read(userId, (db) => {
      const { head } = requireTarget(db, target);
      const rows = db
        .prepare<
          [string],
          Revision
        >("SELECT * FROM revisions WHERE id=? AND record IS NOT NULL ORDER BY version")
        .all(head.id);
      const sources = new Set<string>();
      for (const row of rows) {
        const record: MemoryRecord = JSON.parse(row.record!);
        for (const source of record.sources) {
          sources.add(
            source.type === "manual"
              ? JSON.stringify(["manual", source.operationId])
              : JSON.stringify([
                  "conversation",
                  source.threadId,
                  source.userMessageId,
                  source.revision,
                ]),
          );
        }
      }
      return {
        id: head.id,
        version: head.version,
        versions: rows.map((r) => r.version),
        sourceCount: sources.size,
      };
    });
  }

  change(userId: number, change: MemoryChange) {
    const source = { type: "manual", operationId: change.operationId } as const;
    return this.write(userId, (db) => lookup(db, change, source) ?? commit(db, change, source));
  }

  // Trusted host only. The public manual API never accepts caller-supplied evidence.
  admitConversation(userId: number, source: ConversationMemorySource) {
    return this.read(userId, (db) => {
      const admission = db
        .prepare<
          [],
          { barrier: string; access: string }
        >("SELECT barrier,access FROM settings WHERE enabled=1")
        .get();
      if (!admission) throw new MemoryChangeError("unavailable");
      return { source: { ...source }, ...admission };
    });
  }

  recordConversation(
    userId: number,
    admission: ReturnType<VersionedMemoryRepository["admitConversation"]>,
    changes: FactChange[],
  ) {
    const { source, barrier } = admission;
    if (
      !source.threadId.trim() ||
      !source.userMessageId.trim() ||
      !source.assistantMessageId.trim() ||
      !changes.length ||
      (source.revision !== undefined &&
        (!Number.isSafeInteger(source.revision) || source.revision < 1)) ||
      new Set(changes.map((c) => c.operationId)).size !== changes.length
    ) {
      throw new MemoryChangeError("invalid");
    }
    return this.write(userId, (db) => {
      if (!db.prepare("SELECT 1 FROM settings WHERE enabled=1").get()) {
        throw new MemoryChangeError("unavailable");
      }
      const found = changes.map((change) => lookup(db, change, source));
      if (found.every((r) => r !== null)) return found;
      // A previously unseen old turn can otherwise recreate a corrected fact
      // under a new id. Only a fresh host admission may introduce new facts.
      if (
        !db.prepare("SELECT 1 FROM settings WHERE access=?").get(admission.access) ||
        (changes.some((c) => c.action === "create") &&
          !db.prepare("SELECT 1 FROM settings WHERE barrier=?").get(barrier)) ||
        found.some(Boolean) ||
        !consumeSource(db, source)
      ) {
        throw new MemoryChangeError("conflict");
      }
      return changes.map((change) => commit(db, change, source));
    });
  }
}
