import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it } from "vitest";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger.js";
import { MemoryService } from "./memory.service.js";
import { withMemoryDatabase } from "./memory-versions.js";
import { VersionedMemoryRepository } from "./versioned-memory.repository.js";

const dir = fileURLToPath(new URL("../../../.test-artifact/mem-755-756/", import.meta.url));
let root: string;
beforeEach(() => {
  mkdirSync(dir, { recursive: true });
  root = mkdtempSync(dir + "revisions-");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const open = () =>
  new MemoryService(
    new VersionedMemoryRepository(root),
    {
      async propose() {
        throw new Error("No background model call expected");
      },
    },
    new FileMemoryTurnLedger(root),
  );
const source = {
  type: "conversation",
  threadId: "thread:lamp",
  userMessageId: "turn-1",
  assistantMessageId: "reply-1",
  revision: 3,
} as const;
const limit = {
  action: "create",
  operationId: "quota",
  kind: "constraint",
  content: "澄灯每分钟 23 次",
} as const;
const signing = { ...limit, operationId: "signing", content: "澄灯每次都要签名" };
const conflict = { code: "conflict" };

describe("Versioned memory", () => {
  it("separates facts from one source and rejects replay even with new wording or a regenerated reply", async () => {
    const service = open();
    const receipts = await service.recordConversation(1, open().admitConversation(1, source), [
      limit,
      signing,
    ]);
    const [quota, sign] = receipts;
    assert.notEqual(quota.id, sign.id);
    assert.deepEqual(
      await open().recordConversation(1, open().admitConversation(1, source), [limit, signing]),
      receipts,
    );
    const update = await service.change(1, {
      action: "replace",
      operationId: "correction",
      id: quota.id,
      expectedVersion: 1,
      kind: "constraint",
      content: "澄灯每分钟 31 次",
    });
    assert.equal(update.version, 2);
    const target = { id: quota.id, expectedVersion: 2 };
    const preview = await service.preview(1, target);
    assert.deepEqual(preview, { id: quota.id, version: 2, versions: [1, 2], sourceCount: 2 });
    const { records } = new VersionedMemoryRepository(root).snapshot(1);
    assert.deepEqual(records.find((r) => r.id === sign.id)?.sources, [source]);
    assert.deepEqual(records.find((r) => r.id === quota.id)?.sources, [
      { type: "manual", operationId: "correction" },
    ]);
    assert.doesNotMatch(service.buildContextSync(1).content, /23/);
    assert.match(service.buildContextSync(1).content, /31/);
    const forgotten = await open().change(1, {
      ...target,
      action: "forget",
      operationId: "forget",
    });
    assert.equal(forgotten.active, false);
    const restoredService = open();
    assert.deepEqual(
      (await restoredService.getOverview(1)).records.map((r) => r.id),
      [sign.id],
    );
    assert.match(restoredService.buildContextSync(1).content, /签名/);
    assert.doesNotMatch(restoredService.buildContextSync(1).content, /23|31/);
    await assert.rejects(
      restoredService.recordConversation(
        1,
        restoredService.admitConversation(1, {
          ...source,
          assistantMessageId: "retry",
          revision: 4,
        }),
        [{ ...limit, operationId: "replay", content: "每分钟限二十三次" }],
      ),
      conflict,
    );
    const [fresh] = await restoredService.recordConversation(
      1,
      restoredService.admitConversation(1, { ...source, userMessageId: "turn-2" }),
      [{ ...limit, operationId: "new" }],
    );
    assert.notEqual(fresh.id, quota.id);
    assert.equal((await restoredService.getOverview(1)).records.length, 2);
  });

  it("serializes contradictory edits, scopes undo to one owner and never reuses a revision", async () => {
    const service = open();
    const { id } = await service.change(1, limit);
    const edit = {
      action: "replace",
      id,
      expectedVersion: 1,
      operationId: "first",
      kind: "fact",
      content: "更新为 31 次",
    } as const;
    const [first, second] = await Promise.allSettled([
      service.change(1, edit),
      service.change(1, { ...edit, operationId: "second", content: "更新为 12 次" }),
    ]);
    assert.equal(first.status, "fulfilled");
    assert.equal(second.status, "rejected");
    assert.equal(second.reason.code, "conflict");
    const other = await open().change(1, signing);
    const revert = {
      action: "undo",
      receiptId: first.value.receiptId,
      operationId: "undo",
    } as const;
    await assert.rejects(service.change(2, revert), { code: "missing" });
    const result = await open().change(1, revert);
    assert.equal(result.version, 3);
    assert.deepEqual(await service.change(1, revert), result);
    await assert.rejects(service.change(1, { ...revert, operationId: "again" }), conflict);
    await assert.rejects(service.change(1, { ...edit, operationId: "old-form" }), conflict);
    const removed = await service.change(1, {
      ...revert,
      receiptId: other.receiptId,
      operationId: "undo-other",
    });
    assert.equal(removed.active, false);
    assert.equal((await service.getOverview(1)).records[0]?.content, limit.content);
    await assert.rejects(
      service.change(1, { ...limit, content: "同一个操作不同内容" }),
      conflict,
    );
  });

  it("aborts an entire turn and source admission when SQLite fails during receipt persistence", async () => {
    const service = open();
    withMemoryDatabase(root, 1, (db) =>
      db.exec(`
      CREATE TRIGGER interrupt_receipt BEFORE INSERT ON operations
      WHEN NEW.operationId = 'signing' BEGIN SELECT RAISE(ABORT, 'injected fault'); END;
    `),
    );
    await assert.rejects(
      service.recordConversation(1, open().admitConversation(1, source), [limit, signing]),
      /injected fault/,
    );
    assert.equal((await open().getOverview(1)).records.length, 0);
    withMemoryDatabase(root, 1, (db) => {
      for (const table of ["operations", "processed", "revisions"]) {
        assert.deepEqual(db.prepare("SELECT * FROM " + table).all(), []);
      }
      db.exec("DROP TRIGGER interrupt_receipt");
    });
    const receipts = await open().recordConversation(1, open().admitConversation(1, source), [
      limit,
      signing,
    ]);
    assert.equal(receipts.length, 2);
    assert.deepEqual(
      await open().recordConversation(1, open().admitConversation(1, source), [limit, signing]),
      receipts,
    );
  });

  it("does not accept an old source or an unversioned update while disabled and preserves manual edits", async () => {
    const service = open();
    const before = service.admitConversation(1, source);
    await service.setEnabled(1, false);
    await assert.rejects(service.recordConversation(1, before, [limit]), {
      code: "unavailable",
    });
    const { id } = await service.change(1, signing);
    await assert.rejects(service.deleteManual(1, id), { code: "unavailable" });
    assert.equal(open().buildContextSync(1).recordCount, 0);
    const settings = await open().getOverview(1);
    assert.equal(settings.enabled, false);
    assert.equal(settings.autoRemember, false);
    assert.equal(settings.records.length, 1);
  });

  it("rejects a first delivery queued before a correction, forgetting or a settings cycle", async () => {
    const service = open();
    const { id } = await service.change(1, limit);
    const delayed = service.admitConversation(1, source);
    const foreign = await service.change(2, limit);
    await assert.rejects(
      service.recordConversation(2, delayed, [
        {
          action: "forget",
          id: foreign.id,
          operationId: "wrong-user",
          expectedVersion: 1,
        },
      ]),
      conflict,
    );
    await service.change(1, {
      ...limit,
      action: "replace",
      id,
      expectedVersion: 1,
      operationId: "new-limit",
      content: "澄灯每分钟 31 次",
    });
    const replay = [{ ...limit, operationId: "older-claim", content: "每分钟二十三次" }];
    await assert.rejects(open().recordConversation(1, delayed, replay), conflict);
    const beforeForget = service.admitConversation(1, source);
    await service.change(1, { action: "forget", id, expectedVersion: 2, operationId: "stop" });
    await assert.rejects(open().recordConversation(1, beforeForget, replay), conflict);
    const beforeDisable = service.admitConversation(1, source);
    await service.setEnabled(1, false);
    await service.setEnabled(1, true);
    await assert.rejects(open().recordConversation(1, beforeDisable, replay), conflict);
    assert.equal((await open().getOverview(1)).records.length, 0);
  });
});
