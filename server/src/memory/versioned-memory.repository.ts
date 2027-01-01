import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type Database from "better-sqlite3";
import { changeConsolidation, readConsolidation, type ConsolidationState, type StoredSettings } from "./consolidation/storage.js";
import { observe, observations, type Observation } from "./learning/observations.js";
import { isMemoryKind } from "./file-memory.repository.js";
import { effectiveMemories, projectMemory } from "./memory-selection.js";
import { fragmentClaim } from "./chat-fragment-claim.js";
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
  type MemoryAccessState,
  type MemoryConversationChange,
  type MemoryPreview,
  type MemoryReceipt,
  type MemoryRecord,
  type MemorySource,
  type MemoryTarget,
} from "./types.js";

type Db = Database.Database;
type FactChange = MemoryConversationChange;
type Change = FactChange | Extract<MemoryChange, { action: "undo" }>;

function accessState(db: Db): MemoryAccessState & { writeBarrier: string } {
  const state = db
    .prepare<
      [],
      { enabled: number; autoRemember: number; access: string; learningEpoch?: string; barrier: string }
    >("SELECT enabled, autoRemember, access, learningEpoch, barrier FROM settings")
    .get()!;
  return {
    enabled: Boolean(state.enabled),
    autoRemember: Boolean(state.autoRemember),
    access: state.access,
    writeBarrier: state.barrier,
    ...(state.enabled && state.autoRemember && {
      learningEpoch: [state.access, state.barrier, state.learningEpoch].join("/"),
    }),
  };
}

function currentRecords(db: Db) {
  const rows = db
    .prepare<[], Revision>("SELECT * FROM revisions WHERE current=1 ORDER BY changedAt DESC,id")
    .all();
  return {
    updatedAt: rows[0]?.changedAt ?? null,
    heads: rows.flatMap((row) => (row.record ? [JSON.parse(row.record) as MemoryRecord] : [])),
  };
}

// Chat commands and automatic learning both cite conversation messages.
// Only the host's original learning receipt identifies the latter. Match
// the source as well so a correction supersedes it and undo restores it.
function markLearned(db: Db, heads: MemoryRecord[]) {
  const preferences = new Map(heads
    .filter(r => r.kind === "preference" && r.sources[0]?.type === "conversation")
    .map(r => [r.id, r]));
  if (!preferences.size) return;
  const rows = db.prepare<[], { id: string; thread: string; message: string }>(`
    SELECT r.id, json_extract(r.record, '$.sources[0].threadId') AS thread,
           json_extract(r.record, '$.sources[0].userMessageId') AS message
    FROM operations o JOIN revisions r
      ON r.id=json_extract(o.receipt,'$.id') AND r.version=1
    WHERE o.operationId GLOB 'preference:*'
      AND json_extract(o.receipt,'$.action')='create'
  `);
  for (const { id, thread, message } of rows.iterate()) {
    const record = preferences.get(id);
    const source = record?.sources[0];
    if (record && source?.type === "conversation" && source.threadId === thread && source.userMessageId === message)
      record.learned = true;
  }
}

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
  if (change.action === "forget") {
    if (change.expectedAffected) {
      const before = effectiveMemories(currentRecords(db).heads, Date.parse(now));
      const kept = new Set(effectiveMemories(before.filter(r => r.id !== id), Date.parse(now)).map(r => r.id));
      const affected = before.filter(r => r.id !== id && !kept.has(r.id));
      const expected = new Map(change.expectedAffected.map(r => [r.id, r.version]));
      if (expected.size !== affected.length || affected.some(r => expected.get(r.id) !== r.version))
        throw new MemoryChangeError("conflict");
    }
    return { id, version, record: null };
  }
  if (!isValidContent(change.content) || !isMemoryKind(change.kind)) {
    throw new MemoryChangeError("invalid");
  }
  if (change.expiresAt !== undefined && !(Date.parse(change.expiresAt) > Date.parse(now))) {
    throw new MemoryChangeError("invalid");
  }
  if (change.support !== undefined) {
    if (
      !change.support.length ||
      change.support.some((group) => !group.length) ||
      change.kind === "preference" ||
      (prior && !prior.record.support)
    ) {
      throw new MemoryChangeError("invalid");
    }
    // Recheck every cited revision under the same write lock as publication.
    const live = effectiveMemories(currentRecords(db).heads, Date.parse(now));
    const versions = new Map(live.map((r) => [r.id, r.version]));
    for (const group of change.support) {
      if (
        group.some(
          (ref) => ref.id === id || !ref.version || versions.get(ref.id) !== ref.version,
        )
      ) {
        throw new MemoryChangeError("conflict");
      }
    }
  }
  const content = change.content.trim();
  if (
    prior &&
    prior.record.kind === change.kind &&
    normalizeMemory(prior.record.content) === normalizeMemory(content) &&
    prior.record.expiresAt === change.expiresAt &&
    JSON.stringify(prior.record.support) === JSON.stringify(change.support)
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
    ...(change.support && {
      support: change.support.map((group) => group.map(({ id, version }) => ({ id, version }))),
    }),
    ...(change.expiresAt && { expiresAt: change.expiresAt }),
    createdAt: prior?.record.createdAt ?? now,
    updatedAt: now,
  };
  return { id, version, record };
}

function digestOf(change: Change, source: MemorySource) {
  const fields = Object.entries(change).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const evidence =
    source.type === "manual"
      ? null
      : [source.threadId, source.userMessageId, source.assistantMessageId, source.revision];
  return createHash("sha256")
    .update(JSON.stringify([fields, evidence]))
    .digest("hex");
}

function lookup(db: Db, change: Change, source: MemorySource): MemoryReceipt | null {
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

function commit(db: Db, change: Change, source: MemorySource): MemoryReceipt {
  if (!change.operationId.trim()) throw new MemoryChangeError("invalid");
  const now = new Date().toISOString();
  const { id, version, record } =
    change.action === "undo" ? undo(db, change.receiptId) : revise(db, change, source, now);

  if (
    record &&
    db
      .prepare("SELECT 1 FROM revisions WHERE current=1 AND normalized=? AND id<>?")
      .get(normalizeMemory(record.content), id) &&
    effectiveMemories(currentRecords(db).heads).some(
      (other) =>
        other.id !== id && normalizeMemory(other.content) === normalizeMemory(record.content),
    )
  ) {
    throw new MemoryChangeError("conflict");
  }
  if (change.action === "undo" && record && (record.expiresAt || record.support)) {
    const heads = currentRecords(db).heads.filter((r) => r.id !== id);
    if (!effectiveMemories([...heads, record], Date.parse(now)).some((r) => r.id === id)) {
      throw new MemoryChangeError("conflict");
    }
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

export interface MemoryActionStore {
  barrier: string;
  current: MemoryRecord[];
  revision(id: string): number | undefined;
  sources(id:string): MemorySource[];
  read(): string | undefined;
  save(state: string): void;
  reserveFragments(canReplace: (previous: string) => boolean): boolean;
  publish(change: MemoryChange, sourceKind?: "fragment"): MemoryReceipt;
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

  accessState(userId: number) {
    return this.read(userId, accessState);
  }

  // Keep the interaction and the fact in the same SQLite transaction.
  // A failed fact write rolls back its source consumption and receipt as well.
  chatAction<T>(
    userId: number, source: ConversationMemorySource, access: string, key: string,
    operation: (store: MemoryActionStore) => T,
  ): T {
    return this.write(userId, db => {
      const settings = accessState(db);
      if (!settings.enabled || settings.access !== access) throw new MemoryChangeError("unavailable");
      db.exec(`CREATE TABLE IF NOT EXISTS chat_actions (
        key TEXT PRIMARY KEY, state TEXT NOT NULL
      ) WITHOUT ROWID`);
      return operation({
        barrier: settings.writeBarrier,
        current: effectiveMemories(currentRecords(db).heads),
        revision: id => currentRevision(db, id)?.version,
        sources: id => db.prepare<[string],{sources:string}>(
          "SELECT json_extract(record,'$.sources') AS sources FROM revisions WHERE id=? AND record IS NOT NULL"
        ).all(id).flatMap(row => JSON.parse(row.sources) as MemorySource[]),
        read: () => db.prepare<[string], {state:string}>("SELECT state FROM chat_actions WHERE key=?").get(key)?.state,
        save: state => {
          db.prepare("INSERT INTO chat_actions VALUES (?,?) ON CONFLICT(key) DO UPDATE SET state=excluded.state").run(key,state);
        },
        reserveFragments: canReplace => fragmentClaim(db, source, key).reserve(canReplace),
        publish: (change, sourceKind) => db.transaction(() => {
          const replay = lookup(db, change, source);
          if (replay) return replay;
          if (change.action !== "undo") {
            const accepted = sourceKind === "fragment"
              ? fragmentClaim(db, source, key).consume()
              : consumeSource(db, source);
            if (!accepted) throw new MemoryChangeError("conflict");
          }
          return commit(db, change, source);
        })(),
      });
    });
  }

  processedTurns(userId: number, threadId: string) {
    // This ledger only contains turn identifiers. Never select a fact body
    // or infer whether a particular fact still exists while memory is off.
    return this.read(userId, db => new Set(db
      .prepare<[string], { userMessageId: string }>("SELECT userMessageId FROM processed WHERE threadId=?")
      .all(threadId).map(row => row.userMessageId)));
  }

  projectionState(userId: number) {
    return this.read(userId, (db) => {
      const state = accessState(db);
      if (!state.enabled) return projectMemory(state, [], []);
      const { heads } = currentRecords(db);
      markLearned(db, heads);
      const previous = db
        .prepare<[], { record: string }>(
          "SELECT record FROM revisions WHERE current=0 AND record IS NOT NULL ORDER BY changedAt DESC,id,version DESC",
        )
        .all()
        .map((row) => JSON.parse(row.record) as MemoryRecord);
      return projectMemory(state, heads, previous);
    });
  }

  snapshot(userId: number, forContext = false) {
    return this.read(userId, (db) => {
      const { enabled, autoRemember } = accessState(db);
      if (forContext && !enabled) {
        return { enabled, autoRemember, updatedAt: null, records: [] };
      }
      const { heads, updatedAt } = currentRecords(db);
      if (forContext) markLearned(db, heads);
      return { enabled, autoRemember, updatedAt, records: effectiveMemories(heads) };
    });
  }

  registerObservation(userId: number, resolve: () => Observation | undefined) {
    return this.write(userId, db => {
      const row = resolve();
      if (row) observe(db, row);
    });
  }

  observations(userId: number, epoch: string, ids?: string[]) {
    return this.read(userId, db => observations(db, epoch, ids));
  }

  consolidationState(userId: number) {
    return this.read(userId, readConsolidation);
  }

  updateConsolidation(userId: number, update: (current: ConsolidationState) => StoredSettings) {
    this.write(userId, db => changeConsolidation(db, update));
  }

  setAutoRemember(userId: number, enabled: boolean) {
    this.write(userId, db => {
      // Rotate only the learning grant. Changing this option must not
      // invalidate an explicit memory action awaiting the owner's decision.
      db.prepare("UPDATE settings SET autoRemember=?, learningEpoch=?, consolidation=json_remove(consolidation,'$.grant') WHERE autoRemember<>?")
        .run(Number(enabled), randomUUID(), Number(enabled));
    });
  }

  setEnabled(userId: number, enabled: boolean) {
    this.write(userId, (db) =>
      db
        .prepare("UPDATE settings SET enabled=?, access=?, consolidation=json_remove(consolidation,'$.grant') WHERE enabled<>?")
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
      const now = Date.now();
      const live = effectiveMemories(currentRecords(db).heads, now);
      const remaining = new Set(
        effectiveMemories(
          live.filter((r) => r.id !== head.id),
          now,
        ).map((r) => r.id),
      );
      const affected = live
        .filter((r) => r.id !== head.id && !remaining.has(r.id))
        .map((r) => ({ id: r.id, version: r.version! }));
      return {
        ...(affected.length ? { affected } : {}),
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
      const receipts = changes.map((change) => commit(db, change, source));
      if (changes.some((change) => "support" in change && change.support)) {
        // A later edit in this very batch can invalidate an earlier inference.
        const live = new Set(
          effectiveMemories(currentRecords(db).heads).map((record) => record.id),
        );
        if (receipts.some((receipt) => receipt.active && !live.has(receipt.id))) {
          throw new MemoryChangeError("conflict");
        }
      }
      return receipts;
    });
  }
}
