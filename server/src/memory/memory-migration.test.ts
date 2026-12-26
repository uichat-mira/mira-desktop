import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "vitest";
import { FileMemoryRepository, renderMemoryBlock } from "./file-memory.repository.js";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger.js";
import { readLegacyMemorySnapshot } from "./legacy-memory-snapshot.js";
import { memoryPaths } from "./memory-layout.js";
import {
  migrateMemoryUser,
  prepareMemoryMigration,
  rollbackMemoryUser,
} from "./memory-migration.js";
import { createMemoryService } from "./memory-store.js";
import { withMemoryDatabase } from "./memory-versions.js";
import type { MemoryRecord } from "./types.js";

const dir = fileURLToPath(new URL("../../../.test-artifact/mem-755-756/", import.meta.url));
let root: string;
beforeEach(() => {
  mkdirSync(dir, { recursive: true });
  root = mkdtempSync(dir + "cutover-");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const open = () =>
  createMemoryService(root, {
    async propose() {
      throw new Error("Unexpected model call");
    },
  });
const source = {
  type: "conversation",
  threadId: "lamp",
  userMessageId: "user1",
  assistantMessageId: "assistant1",
} as const;
const stamp = "2026-01-01T00:00:00.000Z";
function fact(id: string, content: string): MemoryRecord {
  return {
    id,
    kind: "constraint",
    content,
    sources: [source],
    createdAt: stamp,
    updatedAt: stamp,
  };
}
const quota = fact("quota", "每分钟 23 次");
const signing = fact("signing", "每次必须签名");
async function seed() {
  const repo = new FileMemoryRepository(root);
  await repo.apply(
    1,
    [quota, signing].map((record) => ({
      operation: "create" as const,
      record,
      reason: "confirmed",
    })),
  );
  const corrected = {
    ...quota,
    content: "每分钟 31 次",
    sources: [source, { type: "manual" as const, operationId: "fix" }],
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
  await repo.apply(1, [
    { operation: "replace", targetId: quota.id, record: corrected, reason: "correction" },
  ]);
  await repo.apply(1, [{ operation: "delete", targetId: quota.id, reason: "withdrawn" }]);
  await new FileMemoryTurnLedger(root).mark(1, { ...source, userMessageId: "no-result" });
  return repo;
}

describe("Offline memory cutover", () => {
  it("verifies full V1 bytes, keeps custom prose, disabled state, evidence, tombstones and both owners separate", async () => {
    const { legacy, archive } = memoryPaths(root, 1);
    const repo = await seed();
    await repo.updateSettings(1, { enabled: false });
    await repo.apply(2, [
      { operation: "create", record: fact("separate", "另一个账号的事实"), reason: "other" },
    ]);
    const prose = "我的手工段落\n".repeat(26000);
    const extra = Array.from({ length: 44 }, (_, i) =>
      renderMemoryBlock({
        ...fact("extra-" + i, "手工记录第 " + i + " 条"),
        sources: [],
      }).replace('"sources":[],', ""),
    );
    appendFileSync(path.join(legacy, "MEMORY.md"), "\n" + prose + extra.join("\n"));
    const before = readLegacyMemorySnapshot(legacy);
    assert.equal(repo.listSync(1).length, 0);
    const service = open();
    const result = migrateMemoryUser(root, 1);
    assert.deepEqual(result, {
      status: "migrated",
      versions: 48,
      active: 45,
      forgotten: 1,
      processed: 2,
      enabled: false,
    });
    assert.equal(readLegacyMemorySnapshot(archive).fingerprint, before.fingerprint);
    assert.equal(existsSync(legacy), false);
    assert.deepEqual(migrateMemoryUser(root, 1), { status: "active" });
    const current = await service.getOverview(1);
    assert.equal(current.enabled, false);
    assert.equal(current.autoRemember, false);
    assert.equal(current.records.length, 45);
    assert.equal(current.records.filter((r) => r.origin === "unknown").length, 44);
    assert.ok(!current.records.some((r) => r.id === quota.id));
    assert.equal(open().buildContextSync(1).recordCount, 0);
    assert.deepEqual(
      (await open().getOverview(2)).records.map((r) => r.id),
      ["separate"],
    );
    await assert.rejects(
      repo.apply(1, [{ operation: "create", record: quota, reason: "late" }]),
      /retired/,
    );
    await assert.rejects(new FileMemoryTurnLedger(root).mark(1, source), /retired/);
    await service.setEnabled(1, true);
    for (const userMessageId of ["user1", "no-result"]) {
      const admission = service.admitConversation(1, {
        ...source,
        userMessageId,
        assistantMessageId: "regenerated",
      });
      await assert.rejects(
        service.recordConversation(1, admission, [
          {
            action: "create",
            operationId: userMessageId,
            kind: "fact",
            content: "迟到的旧限额",
          },
        ]),
        { code: "conflict" },
      );
    }
    assert.deepEqual(migrateMemoryUser(root, 2), {
      status: "migrated",
      versions: 1,
      active: 1,
      forgotten: 0,
      processed: 1,
      enabled: true,
    });
    assert.equal((await open().getOverview(2)).records[0].id, "separate");
  });

  it("resumes after the importing process exits before publication and preserves an intervening V1 edit", async () => {
    await seed();
    const { legacy, archive } = memoryPaths(root, 1);
    const original = readLegacyMemorySnapshot(legacy);
    const child = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        'import { prepareMemoryMigration } from "./src/memory/memory-migration.ts"; prepareMemoryMigration(process.env.ROOT,1); process.exit(73);',
      ],
      {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env: { ...process.env, ROOT: root },
        encoding: "utf8",
      },
    );
    assert.equal(child.status, 73, child.stderr);
    assert.equal(existsSync(archive), false);
    assert.equal(readLegacyMemorySnapshot(legacy).fingerprint, original.fingerprint);
    assert.equal((await open().getOverview(1)).records[0].version, undefined);
    await open().setEnabled(1, false);
    const changed = readLegacyMemorySnapshot(legacy);
    migrateMemoryUser(root, 1);
    assert.equal((await open().getOverview(1)).enabled, false);
    rollbackMemoryUser(root, 1);
    assert.equal(readLegacyMemorySnapshot(legacy).fingerprint, changed.fingerprint);
    assert.equal((await open().getOverview(1)).records[0].version, undefined);
    assert.equal(existsSync(archive), false);
    migrateMemoryUser(root, 1);
    assert.equal((await open().getOverview(1)).records.length, 1);
  });

  it("does not activate an invalid or partially committed import and can repeat it safely", async () => {
    await seed();
    const { legacy, archive } = memoryPaths(root, 1);
    const settings = path.join(legacy, ".meta", "settings.json");
    writeFileSync(settings, "{broken");
    assert.throws(() => migrateMemoryUser(root, 1), /settings.json/);
    assert.equal(readFileSync(settings, "utf8"), "{broken");
    writeFileSync(settings, JSON.stringify({ enabled: false }));
    const previous = readLegacyMemorySnapshot(legacy);
    withMemoryDatabase(root, 1, (db) =>
      db.exec(`
      CREATE TRIGGER interrupt BEFORE INSERT ON processed
      BEGIN SELECT RAISE(ABORT,'interrupted import'); END;
    `),
    );
    assert.throws(() => migrateMemoryUser(root, 1), /interrupted import/);
    assert.equal(existsSync(archive), false);
    assert.equal(readLegacyMemorySnapshot(legacy).fingerprint, previous.fingerprint);
    withMemoryDatabase(root, 1, (db) => {
      assert.deepEqual(db.prepare("SELECT * FROM revisions").all(), []);
      db.exec("DROP TRIGGER interrupt");
    });
    assert.equal(migrateMemoryUser(root, 1).status, "migrated");
    assert.equal((await open().getOverview(1)).records[0].id, signing.id);
  });

  it("refuses rollback after a correction or withdrawal, even when an obsolete Markdown copy reappears", async () => {
    await seed();
    migrateMemoryUser(root, 1);
    const service = open();
    const changed = await service.change(1, {
      action: "replace",
      operationId: "fix",
      kind: "constraint",
      content: "签名增加时间戳",
      id: signing.id,
      expectedVersion: 1,
    });
    assert.throws(() => rollbackMemoryUser(root, 1), /Unsafe/);
    assert.match(open().buildContextSync(1).content, /时间戳/);
    await service.change(1, {
      action: "forget",
      operationId: "stop",
      id: signing.id,
      expectedVersion: changed.version,
    });
    assert.throws(() => rollbackMemoryUser(root, 1), /Unsafe/);
    const { legacy, archive, database } = memoryPaths(root, 1);
    mkdirSync(legacy);
    writeFileSync(path.join(legacy, "MEMORY.md"), renderMemoryBlock(signing));
    assert.equal(migrateMemoryUser(root, 1).status, "active");
    assert.equal((await open().getOverview(1)).records.length, 0);
    assert.ok(existsSync(archive));
    renameSync(archive, archive + ".away");
    assert.equal((await open().getOverview(1)).records.length, 0);
    await assert.rejects(new FileMemoryRepository(root).list(1), /retired/);
    renameSync(archive + ".away", archive);
    renameSync(database, database + ".away");
    await assert.rejects(open().getOverview(1));
    assert.throws(() => migrateMemoryUser(root, 1));
    assert.equal(existsSync(database), false);
  });

  it("starts an empty account with explicit memory on and automatic learning off", async () => {
    assert.equal(migrateMemoryUser(root, 3).status, "migrated");
    assert.deepEqual(await open().getOverview(3), {
      enabled: true,
      autoRemember: false,
      records: [],
    });
  });

  it("blocks downgrade if original Markdown alone would resurrect a deleted fact", async () => {
    await seed();
    const { legacy } = memoryPaths(root, 1);
    appendFileSync(path.join(legacy, "MEMORY.md"), renderMemoryBlock(quota));
    prepareMemoryMigration(root, 1);
    migrateMemoryUser(root, 1);
    assert.throws(() => rollbackMemoryUser(root, 1), /legacy projection/);
    assert.deepEqual(
      (await open().getOverview(1)).records.map((r) => r.id),
      [signing.id],
    );
  });

  it("keeps the activation decision if the archive is lost, even after changing only settings", async () => {
    await seed();
    migrateMemoryUser(root, 1);
    await open().setEnabled(1, false);
    const { archive, legacy } = memoryPaths(root, 1);
    renameSync(archive, legacy);
    assert.equal((await open().getOverview(1)).enabled, false);
    assert.equal(open().buildContextSync(1).recordCount, 0);
    assert.throws(() => rollbackMemoryUser(root, 1), /Unsafe/);
  });

  it("detects a corrupt archive and rejects a restored database from the other owner", async () => {
    await seed();
    migrateMemoryUser(root, 1);
    const { archive, database } = memoryPaths(root, 1);
    appendFileSync(path.join(archive, "MEMORY.md"), "unexpected change");
    assert.throws(() => rollbackMemoryUser(root, 1), /Incomplete memory import/);
    assert.equal((await open().getOverview(1)).records[0].id, signing.id);
    migrateMemoryUser(root, 2);
    const other = memoryPaths(root, 2);
    renameSync(other.database, other.database + ".saved");
    renameSync(database, other.database);
    await assert.rejects(open().getOverview(2), /owner mismatch/);
    assert.throws(() => migrateMemoryUser(root, 2), /owner mismatch/);
  });
});
