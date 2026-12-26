import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import { FileMemoryRepository } from "./file-memory.repository.js";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger.js";
import { effectiveMemories, selectMemoryContext } from "./memory-selection.js";
import { validateMemoryPatchProposals } from "./memory-policy.js";
import { MemoryService } from "./memory.service.js";
import type { MemoryConversationChange, MemoryRecord, MemoryReference } from "./types.js";
import { VersionedMemoryRepository } from "./versioned-memory.repository.js";

const dir = fileURLToPath(new URL("../../../.test-artifact/mem-757/", import.meta.url));
let root: string;
beforeEach(() => {
  mkdirSync(dir, { recursive: true });
  root = mkdtempSync(dir + "selection-");
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});
const open = (
  repository: VersionedMemoryRepository | FileMemoryRepository = new VersionedMemoryRepository(
    root,
  ),
) =>
  new MemoryService(
    repository,
    {
      async propose() {
        throw new Error("Selection must not call a model");
      },
    },
    new FileMemoryTurnLedger(root),
  );
const turn = (operationId: string) => ({
  type: "conversation" as const,
  threadId: "lamp",
  userMessageId: "user-" + operationId,
  assistantMessageId: "answer-" + operationId,
  revision: 1,
});
function record(
  service: MemoryService,
  operationId: string,
  changes: MemoryConversationChange[],
) {
  return service.recordConversation(
    1,
    service.admitConversation(1, turn(operationId)),
    changes,
  );
}
const ref = ({ id, version }: MemoryReference) => ({ id, version });
const create = (
  operationId: string,
  content: string,
  support?: MemoryReference[][],
): MemoryConversationChange => ({
  action: "create",
  operationId,
  kind: "fact",
  content,
  ...(support && { support }),
});
const forget = (target: MemoryReference) => ({
  action: "forget" as const,
  operationId: "forget-" + target.id,
  id: target.id,
  expectedVersion: target.version,
});
const texts = (rows: MemoryRecord[]) => rows.map((r) => r.content).sort();

describe("Memory selection at the durable version boundary", () => {
  it("recomputes from the current rate, retires indirect plans and preserves the unrelated signature", async () => {
    const service = open();
    const [quota, sign] = await record(service, "rules", [
      create("quota", "澄灯每分钟 23 次"),
      create("sign", "每次发布都要签名"),
    ]);
    // The fixture supplies arithmetic. The service owns the inputs, publication
    // check and exclusions used on the next request.
    async function compute() {
      const current = open()
        .projectionState(1)
        .current.find((r) => r.id === quota.id);
      if (!current?.version) return undefined;
      const limit = Number(current.content.match(/每分钟 (\d+) 次/)?.[1]);
      const op = "two-" + current.version;
      const [result] = await record(open(), op, [
        create(op, "两分钟最多 " + limit * 2 + " 次", [
          [{ id: current.id, version: current.version }],
        ]),
      ]);
      return result;
    }
    const old = (await compute())!;
    const [plan] = await record(service, "plan", [
      create("plan", "旧排程按两分钟一批", [[ref(old), ref(sign)]]),
    ]);
    assert.match(open().buildContextSync(1).content, /两分钟最多 46 次/);
    const preview = await service.preview(1, { id: quota.id, expectedVersion: 1 });
    assert.deepEqual(new Set(preview.affected?.map((r) => r.id)), new Set([old.id, plan.id]));
    const corrected = await service.change(1, {
      action: "replace",
      operationId: "edit",
      id: quota.id,
      expectedVersion: 1,
      kind: "fact",
      content: "澄灯每分钟 31 次",
    });
    assert.deepEqual(
      texts(open().projectionState(1).current),
      ["每次发布都要签名", "澄灯每分钟 31 次"].sort(),
    );
    const state = open().projectionState(1);
    assert.deepEqual(texts(state.historical), ["澄灯每分钟 23 次"]);
    assert.deepEqual(state.historical[0].sources, [turn("rules")]);
    assert.deepEqual(
      texts(state.excluded),
      ["澄灯每分钟 23 次", "两分钟最多 46 次", "旧排程按两分钟一批"].sort(),
    );
    assert.doesNotMatch((await open().buildContext(1)).content, /23|46|旧排程/);
    await compute();
    assert.match(open().buildContextSync(1).content, /两分钟最多 62 次/);
    const deleted = await open().change(1, forget(corrected));
    assert.equal(await compute(), undefined);
    const after = open().projectionState(1);
    assert.deepEqual(after.historical, []);
    assert.deepEqual(texts(after.current), ["每次发布都要签名"]);
    assert.equal(after.excluded.length, 5);
    assert.deepEqual(
      (await open().getOverview(1)).records.map((r) => r.id),
      [sign.id],
    );
    assert.doesNotMatch(open().buildContextSync(1).content, /23|31|46|62|旧排程/);
    await service.change(1, {
      action: "undo",
      receiptId: deleted.receiptId,
      operationId: "restore",
    });
    assert.match(open().buildContextSync(1).content, /31/);
    assert.doesNotMatch(open().buildContextSync(1).content, /46|62/);
    await compute();
    assert.match(open().buildContextSync(1).content, /62/);
  });

  it("keeps a conclusion with an independent sufficient group until its final support expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const s = open();
    const [a, b, c] = await record(s, "bases", [
      create("a", "本地配额生效"),
      create("b", "预留额度生效"),
      {
        action: "create",
        operationId: "c",
        content: "临时通行证生效",
        kind: "fact",
        expiresAt: "2026-01-08T00:00:00Z",
      },
    ]);
    const [either, both] = await record(s, "multi", [
      create("either", "一条通行途径可用", [[ref(a), ref(b)], [ref(c)]]),
      create("both", "主备额度都生效", [[ref(a), ref(b)]]),
    ]);
    const [indirect] = await record(s, "child", [
      create("child", "任一路径可通行", [[ref(either)]]),
    ]);
    const blocked = await s.preview(1, { id: a.id, expectedVersion: 1 });
    assert.deepEqual(blocked.affected, [ref(both)]);
    await s.change(1, forget(a));
    assert.deepEqual(
      new Set(
        open()
          .projectionState(1)
          .current.map((r) => r.id),
      ),
      new Set([b.id, c.id, either.id, indirect.id]),
    );
    assert.deepEqual(
      open()
        .projectionState(1)
        .current.find((r) => r.id === either.id)?.support,
      [[ref(c)]],
    );
    const [ephemeral] = await record(s, "temporary", [
      create("temporary", "短期票据有效", [[ref(c)]]),
    ]);
    const removed = await s.change(1, forget(ephemeral));
    vi.setSystemTime(new Date("2026-01-08T00:00:00Z"));
    await assert.rejects(
      open().change(1, {
        action: "undo",
        operationId: "too-late",
        receiptId: removed.receiptId,
      }),
      { code: "conflict" },
    );
    assert.deepEqual(texts(open().projectionState(1).current), ["预留额度生效"]);
    assert.deepEqual(open().projectionState(1).historical, []);
    assert.equal(open().buildContextSync(1).recordCount, 1);
    await assert.rejects(record(s, "late", [create("late", "到期后不得写入", [[ref(c)]])]), {
      code: "conflict",
    });
  });

  it("rejects expired or stale claims at commit and does not let inferences override explicit preferences", async () => {
    const s = open();
    const [pref, base] = await record(s, "base", [
      { action: "create", kind: "preference", operationId: "pref", content: "周报先给结论" },
      create("before", "最早的要求"),
    ]);
    const delayed = s.admitConversation(1, turn("stale"));
    const late = [create("stale", "过期的结论", [[ref(base)]])];
    await open().change(1, {
      action: "replace",
      id: base.id,
      expectedVersion: 1,
      operationId: "update",
      kind: "fact",
      content: "更正后的要求",
    });
    await assert.rejects(s.recordConversation(1, delayed, late), { code: "conflict" });
    await assert.rejects(record(s, "late", late), { code: "conflict" });
    await assert.rejects(
      record(s, "wrong", [
        {
          action: "replace",
          operationId: "wrong",
          kind: "fact",
          content: "删除明确偏好",
          id: pref.id,
          expectedVersion: 1,
          support: [[{ id: base.id, version: 2 }]],
        },
      ]),
      { code: "invalid" },
    );
    await assert.rejects(
      record(s, "batch", [create("tentative", "本批次不应生效", [[ref(pref)]]), forget(pref)]),
      { code: "conflict" },
    );
    assert.deepEqual(
      texts(open().projectionState(1).current),
      ["周报先给结论", "更正后的要求"].sort(),
    );
    const automatic = validateMemoryPatchProposals({
      automatic: true,
      source: turn("summary"),
      existing: open().projectionState(1).current,
      proposals: [
        {
          operation: "replace",
          targetId: pref.id,
          kind: "preference",
          content: "周报最后给结论",
          confidence: 1,
          reason: "模型猜测",
        },
      ],
    });
    assert.deepEqual(automatic, []);
  });

  it("reserves a bounded seat for older explicit requirements and keeps selection stable on restart", async () => {
    const s = open();
    await record(s, "long", [
      { action: "create", kind: "preference", operationId: "weekly", content: "周报先说结论" },
    ]);
    await record(
      s,
      "noise",
      Array.from({ length: 64 }, (_, i) => create("note-" + i, "无关记录 " + i)),
    );
    const context = s.buildContextSync(1);
    assert.equal(context.recordCount, 40);
    assert.match(context.content, /^.*周报先说结论/);
    assert.deepEqual(await open().buildContext(1), context);
    const sameTime = s
      .projectionState(1)
      .current.map((r) => ({ ...r, updatedAt: "2026-01-01T00:00:00Z" }));
    const fixed = selectMemoryContext(sameTime, null);
    assert.deepEqual(selectMemoryContext([...sameTime].reverse(), null), fixed);
    const large = sameTime.map((r) => ({ ...r, content: r.content + "X".repeat(450) }));
    const packed = selectMemoryContext(large, null);
    assert.ok(packed.content.length <= 6000);
    assert.match(packed.content, /周报先说结论/);
    assert.ok(packed.recordCount < 40);
    const old = { ...sameTime[0], content: "历史偏好样例", updatedAt: "2025-03-11" };
    for (const candidates of [sameTime, large]) {
      const history = selectMemoryContext(candidates, null, [old]);
      assert.ok(history.recordCount <= 40 && history.content.length <= 6000);
      assert.match(history.content, /周报先说结论/);
      assert.match(history.content, /历史约定.*2025-03-11.*历史偏好样例/);
    }
  });

  it("treats unsupported cycles as invalid and propagates independent support", () => {
    const base: MemoryRecord = {
      id: "base",
      kind: "fact",
      content: "直接的依据",
      updatedAt: "2026-01-01",
      createdAt: "2026-01-01",
      version: 1,
      sources: [],
    };
    const a = { ...base, id: "a", support: [[{ id: "b", version: 1 }]] };
    const b = { ...base, id: "b", support: [[{ id: "a", version: 1 }]] };
    assert.deepEqual(effectiveMemories([a, b, base]), [base]);
    const alt = { ...b, support: [...b.support, [{ id: base.id, version: 1 }]] };
    assert.deepEqual(effectiveMemories([a, alt, base]), [a, alt, base]);
  });

  it("invalidates cached V1 sources and rotates access on disable and re-enable", async () => {
    const legacy = new FileMemoryRepository(root);
    const s = open(legacy);
    const [item] = (await s.createManual(1, { kind: "preference", content: "按周一早上执行" }))
      .records;
    const stamp = s.accessState(1).access;
    assert.equal(s.projectionState(1).current.length, 1);
    await s.updateManual(1, item.id, { kind: "preference", content: "按周二晚上执行" });
    assert.deepEqual(texts(s.projectionState(1).historical), ["按周一早上执行"]);
    await s.deleteManual(1, item.id);
    assert.deepEqual(
      texts(s.projectionState(1).excluded),
      ["按周一早上执行", "按周二晚上执行"].sort(),
    );
    assert.deepEqual(s.projectionState(1).historical, []);
    await s.setEnabled(1, false);
    assert.equal(s.projectionState(1).excluded.length, 0);
    await s.setEnabled(1, true);
    assert.notEqual(open(legacy).accessState(1).access, stamp);
    assert.equal(open(legacy).accessState(1).access, s.projectionState(1).access);
    appendFileSync(path.join(legacy.userDir(1), "MEMORY.md"), ".".repeat(270000));
    assert.throws(() => s.projectionState(1), { code: "unavailable" });
    assert.throws(() => s.buildContextSync(1), { code: "unavailable" });
  });
});
