import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "vitest";
import { FileMemoryRepository, renderMemoryBlock } from "./file-memory.repository.js";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger.js";
import { readLegacyMemorySnapshot } from "./legacy-memory-snapshot.js";
import type { ConversationMemorySource, MemoryRecord } from "./types.js";

const source: ConversationMemorySource = {
  type: "conversation",
  threadId: "thread",
  userMessageId: "user",
  assistantMessageId: "assistant",
};
const initial: MemoryRecord = {
  id: "limit",
  kind: "constraint",
  content: "每分钟 23 次",
  sources: [source],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};
const corrected: MemoryRecord = {
  ...initial,
  content: "每分钟 31 次",
  updatedAt: "2026-01-02T00:00:00Z",
  sources: [source, { type: "manual", operationId: "revision" }],
};

describe("legacy memory snapshot", () => {
  let root: string;
  let dir: string;
  let doc: string;
  const meta = (name: string) => path.join(dir, ".meta", name);
  const snapshot = () => readLegacyMemorySnapshot(dir);

  beforeEach(() => {
    const base = path.resolve(import.meta.dirname, "../../../.test-artifact");
    mkdirSync(base, { recursive: true });
    root = mkdtempSync(path.join(base, "memory-legacy-"));
    dir = path.join(root, "users", "1");
    doc = path.join(dir, "MEMORY.md");
    mkdirSync(path.join(dir, ".meta"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("imports full documents with custom text, pre-discriminator and missing sources", () => {
    const rows = Array.from({ length: 44 }, (_, i) =>
      renderMemoryBlock({
        ...initial,
        id: String(i),
        content: "备注 " + i,
      }),
    );
    rows[0] = rows[0].replace('"type":"conversation",', "");
    rows[1] = rows[1].replace('"sources":' + JSON.stringify(initial.sources) + ",", "");
    const document = "\uFEFF" + "手写段落".repeat(30000) + "\r\n" + rows.join("\n") + "\n尾注";
    writeFileSync(doc, document);
    const result = snapshot();
    assert.equal(result.document, document);
    assert.equal(result.history.length, 44);
    assert.deepEqual(result.history[0].record?.sources, [source]);
    assert.deepEqual(result.history[1].record?.sources, []);
    assert.deepEqual(result.processed, [source]);
    assert.equal(result.enabled, true);
    assert.deepEqual(snapshot(), result);
    appendFileSync(doc, " ");
    assert.notEqual(snapshot().fingerprint, result.fingerprint);
  });

  it("isolates accounts and reconstructs V1 evidence once, even after a repeated journal", async () => {
    const repo = new FileMemoryRepository(root);
    await repo.updateSettings(1, { enabled: false });
    await repo.apply(1, [{ operation: "create", record: initial, reason: "create" }]);
    await repo.apply(1, [
      { operation: "replace", record: corrected, targetId: initial.id, reason: "edit" },
    ]);
    const other = { ...source, userMessageId: "later" };
    await new FileMemoryTurnLedger(root).mark(1, other);
    const result = snapshot();
    assert.equal(result.enabled, false);
    assert.deepEqual(result.processed, [source, other]);
    assert.deepEqual(
      result.history.map((v) => v.record?.sources),
      [[source], [corrected.sources[1]]],
    );
    const empty = readLegacyMemorySnapshot(path.join(root, "users", "2"));
    assert.deepEqual([empty.enabled, empty.history, empty.processed], [true, [], []]);
    appendFileSync(meta("journal.jsonl"), readFileSync(meta("journal.jsonl")));
    assert.deepEqual(snapshot().history, result.history);
    writeFileSync(doc, renderMemoryBlock(initial));
    assert.throws(snapshot, /MEMORY.md vs journal/);
  });

  it.each(["journal.jsonl", "tombstones.jsonl"])(
    "honors deletion with only %s surviving",
    async (surviving) => {
      const repo = new FileMemoryRepository(root);
      await repo.apply(1, [{ operation: "create", record: initial, reason: "create" }]);
      await repo.apply(1, [{ operation: "delete", targetId: initial.id, reason: "delete" }]);
      rmSync(meta(surviving === "journal.jsonl" ? "tombstones.jsonl" : "journal.jsonl"));
      writeFileSync(doc, renderMemoryBlock(initial));
      const result = snapshot();
      assert.equal(result.history.at(-1)?.record, null);
      assert.deepEqual(result.processed, [source]);
      assert.equal(result.document, renderMemoryBlock(initial));
    },
  );

  it("blocks deleted evidence under another ID but accepts new explicit evidence", async () => {
    const repo = new FileMemoryRepository(root);
    await repo.apply(1, [{ operation: "create", record: initial, reason: "create" }]);
    await repo.apply(1, [{ operation: "delete", targetId: initial.id, reason: "delete" }]);
    const replay = {
      ...initial,
      id: "replayed",
      sources: [{ ...source, assistantMessageId: "retry" }],
    };
    writeFileSync(doc, renderMemoryBlock(replay));
    assert.throws(snapshot, /replayed evidence/);
    writeFileSync(
      doc,
      renderMemoryBlock({
        ...replay,
        sources: [{ ...source, userMessageId: "new" }],
      }),
    );
    assert.equal(snapshot().history.at(-1)?.record?.id, "replayed");
  });

  it.each(["journal.jsonl", "tombstones.jsonl", "processed-turns.jsonl", "settings.json"])(
    "refuses damaged %s without exposing private contents or altering files",
    (name) => {
      const raw = '{"private":"old conversation"';
      writeFileSync(meta(name), raw);
      assert.throws(
        snapshot,
        (error: Error) => error.message.includes(name) && !error.message.includes("private"),
      );
      assert.equal(readFileSync(meta(name), "utf8"), raw);
    },
  );

  it("distinguishes free text from incomplete and duplicate blocks", () => {
    writeFileSync(doc, "手写，非记忆正文。\n");
    assert.deepEqual(snapshot().history, []);
    appendFileSync(doc, "<!-- mira:memory");
    assert.throws(snapshot, /MEMORY.md/);
    writeFileSync(doc, renderMemoryBlock(initial).repeat(2));
    assert.throws(snapshot, /duplicate ID/);
  });

  it("rejects invalid turn keys and old evidence outside the user directory", () => {
    writeFileSync(meta("processed-turns.jsonl"), JSON.stringify({ source, key: "different" }));
    assert.throws(snapshot, /processed-turns/);
    rmSync(meta("processed-turns.jsonl"));
    writeFileSync(doc, Buffer.from([0xff]));
    assert.throws(snapshot, /utf-8/i);
    rmSync(doc);
    symlinkSync(root, doc, "junction");
    assert.throws(snapshot, /MEMORY.md/);
  });
});
