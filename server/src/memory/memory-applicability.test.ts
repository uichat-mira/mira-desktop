import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { rankMemoryApplicability, selectApplicableMemories } from "./memory-applicability.js";
import type { MemoryRecord } from "./types.js";

function rule(content: string, kind: MemoryRecord["kind"] = "preference"): MemoryRecord {
  return {
    id: content,
    kind,
    content,
    sources: [{ type: "manual", operationId: "setup" }],
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
}

describe("Turn-specific memory selection", () => {
  it("promotes complementary requirements above repeated boilerplate and keeps tie order", () => {
    const notes = Array.from({ length: 65 }, (_, i) => rule("帮我整理发票时用格式 " + i));
    const first = rule("复盘先列风险", "constraint");
    const second = rule("我喜欢复盘附上时间线");
    const rows = [...notes, first, second];
    const result = selectApplicableMemories(rows, "帮我整理复盘");
    assert.deepEqual(result, [first, second, ...notes]);
    assert.deepEqual(rows, [...notes, first, second]);
    assert.deepEqual(selectApplicableMemories(rows, "  "), rows);
  });

  it("breaks ties in favor of explicit preferences without erasing learned complements", () => {
    const explicit = rule("周报先给结论");
    const learned: MemoryRecord = { ...rule("周报附上原始数据链接"), learned: true };
    const rows = [learned, explicit];
    assert.deepEqual(selectApplicableMemories(rows, "写周报"), [explicit, learned]);
    assert.deepEqual(selectApplicableMemories(rows, "周报不附链接"), [explicit]);
    assert.equal(rankMemoryApplicability(rows, "这次周报不用链接")[0].reason, "override");
    assert.deepEqual(selectApplicableMemories(rows, "周报不要忘记附上链接"), [explicit, learned]);
    assert.deepEqual(selectApplicableMemories(rows, "周报不要省略链接"), [explicit, learned]);
    assert.deepEqual(selectApplicableMemories(rows, "写周报"), [explicit, learned]);
  });

  it("does not negate a prohibition, rewrite compound rules, or act on a quotation", () => {
    const rows = [
      rule("清单要列预算，并附图片"),
      rule("生产数据不得发给客户", "constraint"),
      rule("备注不要带图片"),
      rule("采购单附图片"),
    ];
    const selected = selectApplicableMemories(rows, "这次采购单不要图片");
    assert.deepEqual(new Set(selected), new Set(rows.slice(0, 3)));
    assert.equal(selectApplicableMemories(rows, "请翻译「这次不要图片」").length, rows.length);
    assert.equal(selectApplicableMemories(rows, "请特别标注图片").length, rows.length);
  });

  it("keeps general prohibitions regardless of client or internal nouns", () => {
    const rows = [
      rule("客户密码不得入库", "constraint"),
      rule("禁止把客户资料发送到外部", "constraint"),
      rule("客户端使用大字体"),
    ];
    assert.deepEqual(selectApplicableMemories(rows, "写封通知"), rows);
  });

  const inside = rule("内部演示用深色");
  const outside = rule("客户演示用浅色");
  const general = rule("交付前检查拼写", "constraint");
  const fact = rule("客户名称是月光", "fact");
  const deck = [inside, outside, general, fact];

  it.each([
    ["准备内部演示", [inside, general, fact]],
    ["准备演示给客户看", [outside, general, fact]],
    ["准备演示", [general, fact]],
    ["内部和客户演示", [general, fact]],
    ["内部工具", [general, fact]],
    ["帮我看看客户服务的内部草稿", [general, fact]],
  ] as const)("only uses a clear audience for %s", (question, expected) => {
    assert.deepEqual(new Set(selectApplicableMemories(deck, question)), new Set(expected));
  });

  it("does not infer project identifiers or schedules from ordinary nouns", () => {
    const rows = [rule("Keep the project report brief"), rule("工作日志应当精简")];
    assert.deepEqual(selectApplicableMemories(rows, "整理文档"), rows);
    const privateRule = rule("Project #m7 requires a changelog");
    assert.deepEqual(selectApplicableMemories([privateRule], "project #m77"), []);
    assert.deepEqual(selectApplicableMemories([privateRule], "project #M7"), [privateRule]);
  });

  it("requires every explicit qualifier and does not guess the project or day", () => {
    const weekday = rule("项目 A 工作日部署需审批", "constraint");
    const weekend = rule("项目 A 周末部署需值班", "constraint");
    const next = rule("项目 AB 工作日部署前先备份");
    const generic = rule("所有项目都应该写变更记录");
    const rules = [weekday, weekend, next, generic];
    assert.deepEqual(selectApplicableMemories(rules, "工作日部署项目 AB"), [next, generic]);
    assert.deepEqual(selectApplicableMemories(rules, "周末部署项目 a"), [weekend, generic]);
    assert.deepEqual(selectApplicableMemories(rules, "部署项目 A"), [generic]);
    assert.deepEqual(selectApplicableMemories(rules, "工作日部署"), [generic]);
  });
});
