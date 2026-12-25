import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OFFICE_SCOPES } from "./cli";
import {
  approvalSummary, discover, matchDoc, matchRecord, matchWrite, officeId, officeLink, officeMethod,
  officePrefix, operations, parseBaseRef, parseDocRef, requestFor, resultFor, toolScopes, tools,
  valueMatches, type Operation,
} from "./operations";
import { parseFrontmatter, validateSkillSummary } from "@/skills/standard-manifest";

const who = { appId: "cli_aaaaaaaaaaaaaaaa", openId: "ou_owner1", domain: "feishu" as const, scopes: new Set<string>(OFFICE_SCOPES) };
const BASE = "BaseToken123456";
const TABLE = "tblAbcdef12";
const REC = "recAbcdef123";

describe("feishu-office input boundaries", () => {
  it("accepts bare tokens and canonical https feishu/lark URLs, rejecting wiki Base, userinfo, port and foreign hosts", () => {
    expect(parseBaseRef(BASE)).toBe(BASE);
    expect(parseBaseRef("https://abc.feishu.cn/base/BaseToken123456?table=tblAbcdef12")).toBe(BASE);
    expect(parseBaseRef("https://open.larksuite.com/base/BaseToken123456/")).toBe(BASE);
    expect(parseDocRef("https://abc.larkoffice.com/docx/DocToken123/")).toEqual({ token: "DocToken123", docKind: "docx" });
    expect(parseDocRef("https://abc.feishu.cn/wiki/WikiToken123")).toEqual({ token: "WikiToken123", docKind: "wiki" });
    expect(parseDocRef("DocToken123")).toEqual({ token: "DocToken123", docKind: "docx" });

    for (const bad of [
      "short", "https://abc.feishu.cn/wiki/WikiToken123", "http://abc.feishu.cn/base/BaseToken123456",
      "https://user:pw@abc.feishu.cn/base/BaseToken123456", "https://abc.feishu.cn:8443/base/BaseToken123456",
      "https://evilfeishu.cn/base/BaseToken123456", "https://feishu.cn.evil.test/base/BaseToken123456",
      "https://abc.feishu.cn/base/BaseToken123456/extra", "https://abc.feishu.cn/app/BaseToken123456",
    ]) {
      expect(() => parseBaseRef(bad)).toThrowError("invalid");
      expect(() => requestFor("feishu_base_tables", { base: bad })).toThrowError("invalid");
    }
    for (const bad of [
      "https://abc.feishu.cn/sheets/ShtToken123", "https://abc.feishu.cn/page/PgToken123",
      "https://abc.feishu.cn/docx/abc", "http://abc.feishu.cn/docx/DocToken123", "https://evil.cn/wiki/WikiToken123",
    ]) {
      expect(() => parseDocRef(bad)).toThrowError("invalid");
      expect(() => requestFor("feishu_doc_get", { doc: bad })).toThrowError("invalid");
    }
  });

  it("builds strict typed bodies for all seven tools and rejects extra keys and malformed ids", () => {
    expect(requestFor("feishu_base_tables", { base: BASE })).toEqual({ baseToken: BASE, offset: 0, limit: 50 });
    expect(requestFor("feishu_base_fields", { base: BASE, tableId: TABLE, limit: 300 }))
      .toEqual({ baseToken: BASE, tableId: TABLE, offset: 0, limit: 300 });
    expect(requestFor("feishu_base_record_get", { base: BASE, tableId: TABLE, recordId: REC, fieldIds: ["fldA"] }))
      .toEqual({ baseToken: BASE, tableId: TABLE, recordId: REC, fieldIds: ["fldA"] });
    expect(requestFor("feishu_doc_get", { doc: "https://a.feishu.cn/wiki/WikiToken123" }))
      .toEqual({ docToken: "WikiToken123", docKind: "wiki", detail: "simple" });

    for (const [tool, args] of [
      ["feishu_base_tables", { base: BASE, extra: 1 }],
      ["feishu_base_tables", { base: BASE, limit: 301 }],
      ["feishu_base_tables", { base: BASE, offset: -1 }],
      ["feishu_base_fields", { base: BASE, tableId: "tbl" }],
      ["feishu_base_fields", { base: BASE, tableId: TABLE, limit: 0 }],
      ["feishu_base_record_get", { base: BASE, tableId: TABLE, recordId: "rec" }],
      ["feishu_base_record_get", { base: BASE, tableId: TABLE, recordId: REC, fieldIds: ["Name"] }],
      ["feishu_base_record_get", { base: BASE, tableId: TABLE, recordId: REC, fieldIds: Array(51).fill("fldA") }],
      ["feishu_doc_get", { doc: BASE, detail: "full" }],
    ] as Array<[Operation, Record<string, unknown>]>) {
      expect(() => requestFor(tool, args)).toThrowError("invalid");
    }
    // schema tool descriptors are strict too
    for (const op of operations) {
      expect(tools[op].inputSchema.additionalProperties).toBe(false);
    }
    expect(officePrefix).toBe("mcp:" + officeId + ":tool:");
    expect(Object.values(officeMethod)).toHaveLength(7);
  });

  it("enforces filter tuple union, sort and field bounds before any CLI invocation", () => {
    const baseArgs = { base: BASE, tableId: TABLE };
    const okFilter = {
      logic: "and",
      conditions: [
        ["fldText", "==", "x"], ["fldNum", ">", 1], ["fldDate", "==", "ExactDate(2026-08-07)"],
        ["fldMulti", "intersects", ["a", "b"]], ["fldUser", "disjoint", [{ id: "ou_1" }]],
        ["fldEmpty", "empty"], ["fldFull", "non_empty"],
      ],
    };
    const q = requestFor("feishu_base_records_query", {
      ...baseArgs, filter: okFilter, sort: [{ field: "fldNum", desc: true }], fieldIds: ["fldText"], limit: 100,
    });
    expect(q.filterJson).toBe(JSON.stringify(okFilter));
    expect(JSON.parse(String(q.filterJson))).toEqual(okFilter);
    expect(q.offset).toBe(0);

    const badFilters: unknown[] = [
      { conditions: [["fldA", "empty", "x"]] },
      { conditions: [["fldA", "non_empty", 1]] },
      { conditions: [["fldA", "=="]] },
      { conditions: [["fldA", "~", "x"]] },
      { conditions: [["fldA", "in", "x"]] },
      { conditions: [["fldA", "contains", "x"]] },
      { conditions: [["fldA", ">=", "ExactDate(2026-01-01)", "extra"]] },
      { conditions: [], logic: "and" },
      { conditions: Array.from({ length: 21 }, () => ["fldA", "==", "x"]) },
      { conditions: [["--flag", "==", "x"]] },
      { conditions: [["-x", "==", "x"]] },
      { conditions: [["@file", "==", "x"]] },
      { conditions: [["fldA\n", "==", "x"]] },
      { conditions: [["fldA", "==", "a\x00b"]] },
      { conditions: [["fldA", "==", "x".repeat(501)]] },
      { conditions: [["fldA", "==", []]] },
      { conditions: [["fldA", "==", Array(51).fill("x")]] },
      { conditions: [["fldA", "==", { id: "bad id!" }]] },
      { conditions: [["fldA", "==", { id: "ou_1", extra: true }]] },
      { conditions: [["fldA", "==", true]], logic: "xor" },
    ];
    for (const filter of badFilters) {
      expect(() => requestFor("feishu_base_records_query", { ...baseArgs, filter })).toThrowError("invalid");
    }
    // Oversized filter JSON (>8192 chars even with valid individual strings)
    const bigFilter = { logic: "or", conditions: Array.from({ length: 20 }, (_, i) => ["fld" + i, "==", "y".repeat(450)]) };
    expect(JSON.stringify(bigFilter).length).toBeGreaterThan(8192);
    expect(() => requestFor("feishu_base_records_query", { ...baseArgs, filter: bigFilter })).toThrowError("invalid");
    // Direct NaN/Infinity (JS callers bypassing JSON) are rejected by finite()
    expect(() => requestFor("feishu_base_records_query", { ...baseArgs, filter: { conditions: [["fldN", "==", Number.NaN]] } })).toThrowError("invalid");
    expect(() => requestFor("feishu_base_records_query", { ...baseArgs, filter: { conditions: [["fldN", ">", Number.POSITIVE_INFINITY]] } })).toThrowError("invalid");

    expect(() => requestFor("feishu_base_records_query", {
      ...baseArgs, sort: Array.from({ length: 11 }, (_, i) => ({ field: "fld" + i })),
    })).toThrowError("invalid");
    expect(() => requestFor("feishu_base_records_query", {
      ...baseArgs, sort: [{ field: "fld" + "x".repeat(2000) }],
    })).toThrowError("invalid"); // fieldRef max 128; also sortJson > 2048
    expect(() => requestFor("feishu_base_records_query", {
      ...baseArgs, sort: [{ field: "f".repeat(129) }],
    })).toThrowError("invalid");
    // 10 entries of max-length (128) field names fit inside sortJson cap and are valid
    const maxSort = Array.from({ length: 10 }, () => ({ field: "z".repeat(128), desc: true }));
    expect(requestFor("feishu_base_records_query", { ...baseArgs, sort: maxSort }).sortJson).toBe(JSON.stringify(maxSort));
  });

  it("enforces fields write bounds, canonical sorted keys and doc command/media rules", () => {
    const baseArgs = { base: BASE, tableId: TABLE, recordId: REC };
    const sorted = requestFor("feishu_base_record_update", {
      ...baseArgs, fields: { fldZ: "z", fldA: 1 },
    });
    expect(Object.keys(sorted.fields as Record<string, unknown>)).toEqual(["fldA", "fldZ"]);

    const badFields: unknown[] = [
      {}, { Name: "not field id" }, { "--bad": "x" }, { "fldA\x00": "x" },
      { fldA: "x".repeat(8001) }, { fldA: "nul\x00l" }, { fldA: { lng: 1 } }, { fldA: { lng: 1, lat: 2, z: 3 } },
      { fldA: Number.NaN }, { fldA: Number.NEGATIVE_INFINITY },
      { fldA: Array(51).fill("x") },
      Object.fromEntries(Array.from({ length: 31 }, (_, i) => ["fld" + String(i).padStart(3, "0"), "v"])),
      { fldA: "x".repeat(16000) },
    ];
    for (const fields of badFields) {
      expect(() => requestFor("feishu_base_record_update", { ...baseArgs, fields })).toThrowError("invalid");
    }

    expect(requestFor("feishu_doc_update", { doc: BASE, command: "str_replace", revisionId: 1, pattern: "old" }))
      .toEqual({ docToken: BASE, docKind: "docx", command: "str_replace", revisionId: 1, pattern: "old", content: "" });
    expect(requestFor("feishu_doc_update", {
      doc: BASE, command: "block_insert_after", revisionId: 2, content: "hi", blockId: "blk123",
    })).toEqual({ docToken: BASE, docKind: "docx", command: "block_insert_after", revisionId: 2, content: "hi", blockId: "blk123" });
    expect(requestFor("feishu_doc_update", { doc: BASE, command: "append", revisionId: 2, content: "hi" }))
      .not.toHaveProperty("blockId");

    const badDocs: Record<string, unknown>[] = [
      { doc: BASE, command: "str_replace", revisionId: 1 }, // missing pattern
      { doc: BASE, command: "str_replace", revisionId: 1, pattern: "" },
      { doc: BASE, command: "str_replace", revisionId: 0, pattern: "a", content: "b" },
      { doc: BASE, command: "str_replace", revisionId: -1, pattern: "a", content: "b" },
      { doc: BASE, command: "str_replace", revisionId: 1.5, pattern: "a", content: "b" },
      { doc: BASE, command: "str_replace", revisionId: 1, pattern: "a", content: "b", blockId: "blk1" },
      { doc: BASE, command: "append", revisionId: 1, content: "" },
      { doc: BASE, command: "append", revisionId: 1 },
      { doc: BASE, command: "append", revisionId: 1, content: "x", pattern: "p" },
      { doc: BASE, command: "append", revisionId: 1, content: "x", blockId: "blk1" },
      { doc: BASE, command: "block_insert_after", revisionId: 1, content: "x" },
      { doc: BASE, command: "block_replace", revisionId: 1, content: "x" },
      { doc: BASE, command: "block_replace", revisionId: 1, content: "x", blockId: "-1" },
      { doc: BASE, command: "overwrite", revisionId: 1, content: "x" },
      { doc: BASE, command: "block_delete", revisionId: 1, blockId: "blk1" },
      { doc: BASE, command: "append", revisionId: 1, content: "x", extra: true },
      ...["<img src=x>", "<IMG src=x>", "<source path=x>", "<Source>", "<whiteboard>", "<WHITEBOARD token=x>",
        "<html5-block>", "<HTML5-BLOCK>", "![alt](https://a/b.png)", "a\r\nb", "a\x07b", "a\x7fb", "x".repeat(20001),
      ].map(content => ({ doc: BASE, command: "append", revisionId: 1, content })),
      { doc: BASE, command: "str_replace", revisionId: 1, pattern: "ok", content: "<IMG" },
      { doc: BASE, command: "str_replace", revisionId: 1, pattern: "<source" },
    ];
    for (const bad of badDocs) {
      expect(() => requestFor("feishu_doc_update", bad)).toThrowError("invalid");
    }
  });

  it("builds links per brand and kind", () => {
    expect(officeLink(who, "base", BASE, TABLE)).toBe(`https://www.feishu.cn/base/${BASE}?table=${TABLE}`);
    expect(officeLink({ domain: "lark" }, "base", BASE)).toBe(`https://www.larksuite.com/base/${BASE}`);
    expect(officeLink(who, "docx", "DocToken123")).toBe("https://www.feishu.cn/docx/DocToken123");
    expect(officeLink({ domain: "lark" }, "wiki", "WikiToken123")).toBe("https://www.larksuite.com/wiki/WikiToken123");
  });
});

describe("feishu-office result projection and read-back matching", () => {
  it("projects tables/fields with pagination fallback and canonical links without leaking extra envelope fields", () => {
    const tables = resultFor("feishu_base_tables", {
      tables: [{ table_id: TABLE, name: "表一", app_token: "LEAK", extra: "PRIVATE" }], total: 5,
    }, { baseToken: BASE, offset: 2, limit: 1 }, who) as Record<string, unknown>;
    expect(tables).toEqual({
      tables: [{ tableId: TABLE, name: "表一" }], total: 5, offset: 2, hasMore: true, nextOffset: 3,
      link: `https://www.feishu.cn/base/${BASE}`,
    });
    const fields = resultFor("feishu_base_fields", {
      fields: [{ field_id: "fld1", field_name: "标题", type: "text" }], total: 1, has_more: false,
    }, { baseToken: BASE, tableId: TABLE, offset: 0, limit: 50 }, who);
    expect(fields).toMatchObject({
      fields: [{ fieldId: "fld1", name: "标题", type: "text" }], hasMore: false,
      link: `https://www.feishu.cn/base/${BASE}?table=${TABLE}`,
    });
    expect("nextOffset" in fields).toBe(false);
  });

  it("projects inline matrices keyed by field_id (never record_id name), caps cells/columns and truncates oversized rows", () => {
    const raw = {
      fields: ["record_id", ...Array.from({ length: 60 }, (_, i) => "列" + i)],
      field_id_list: ["fldShadow", ...Array.from({ length: 60 }, (_, i) => "fld" + String(i).padStart(3, "0"))],
      record_id_list: [REC, "recSecond"],
      data: [
        ["real-id-should-not-use", ...Array.from({ length: 60 }, () => "值".repeat(2000))],
        ["x", ...Array.from({ length: 60 }, () => "值".repeat(2000))],
      ],
      total: 10,
      has_more: false,
    };
    const out = resultFor("feishu_base_records_query", raw, { baseToken: BASE, tableId: TABLE, offset: 0, limit: 20 }, who) as Record<string, any>;
    expect(out.columns).toHaveLength(50);
    expect(out.columns.map((c: { fieldId: string }) => c.fieldId)).not.toContain("fldShadow");
    // Keep the complete first row within budget.
    expect(out.records).toHaveLength(1);
    expect(Object.keys(out.records[0].values)).toHaveLength(50);
    expect(out.records[0].values.fld000.length).toBe(2000);
    expect(out.records[0].recordId).toBe(REC);
    expect(out.link).toBe(`https://www.feishu.cn/base/${BASE}?table=${TABLE}`);
    // The second row exceeds the response budget.
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(120_000);
    expect(out.truncated).toBe(true);
    expect(out.hasMore).toBe(true);
    expect(out.nextOffset).toBe(out.records.length);

    const small = resultFor("feishu_base_records_query", {
      fields: ["A"], field_id_list: ["fld1"], record_id_list: ["rec1"], data: [["ok"]], total: 4,
    }, { baseToken: BASE, tableId: TABLE, offset: 2, limit: 1 }, who) as Record<string, unknown>;
    expect(small).toMatchObject({ hasMore: true, nextOffset: 3, total: 4 }); // fallback from total when has_more missing

    const getMissing = resultFor("feishu_base_record_get", {
      fields: ["A"], field_id_list: ["fld1"], record_id_list: ["recOther"], data: [["v"]],
    }, { baseToken: BASE, tableId: TABLE, recordId: REC }, who) as Record<string, unknown>;
    expect(getMissing).toMatchObject({ recordId: REC, records: [], notFound: true });
  });

  it("projects docs with 60k cap, revision and wiki/docx link identity rules", () => {
    const docx = resultFor("feishu_doc_get", { document: { document_id: "RealDocId123", revision_id: 7, content: "x".repeat(60001) } },
      { docToken: "WikiOrInput", docKind: "docx" }, who) as Record<string, unknown>;
    expect(docx).toMatchObject({
      documentId: "RealDocId123", revisionId: 7, truncated: true,
      link: "https://www.feishu.cn/docx/RealDocId123",
    });
    expect(String(docx.content)).toHaveLength(60_000);
    const wiki = resultFor("feishu_doc_get", { document: { document_id: "RealDocId123", revision_id: 8, content: "hi" } },
      { docToken: "WikiToken123", docKind: "wiki" }, who);
    expect(wiki).toEqual({
      documentId: "RealDocId123", revisionId: 8, content: "hi", truncated: false,
      link: "https://www.feishu.cn/wiki/WikiToken123",
    });
  });

  it("matches Base values across select/user/location/text shapes and matches doc replacement/deletion", () => {
    expect(valueMatches("abc", "abc")).toBe(true);
    expect(valueMatches("abc", [{ text: "abc" }])).toBe(true);
    expect(valueMatches("abc", { text: "abc" })).toBe(true);
    expect(valueMatches("abc", [{ text: "a" }, { text: "bc" }])).toBe(true);
    expect(valueMatches("abc", ["abc"])).toBe(true);
    expect(valueMatches("abc", "abd")).toBe(false);
    expect(valueMatches(["Todo"], ["Todo"])).toBe(true);
    expect(valueMatches(["Todo"], "Todo")).toBe(true);
    expect(valueMatches(["A", "B"], ["B", "A"])).toBe(true);
    expect(valueMatches(["A"], ["A", "B"])).toBe(false);
    expect(valueMatches([{ id: "ou_1" }], [{ id: "ou_1", name: "张三" }])).toBe(true);
    expect(valueMatches([{ id: "ou_1" }], ["ou_1"])).toBe(true);
    expect(valueMatches([{ id: "ou_1" }], [{ id: "ou_2" }])).toBe(false);
    expect(valueMatches({ lng: 1.0000001, lat: 2 }, { lng: 1, lat: 2.0000001, full_address: "x" })).toBe(true);
    expect(valueMatches(10.0000001, 10)).toBe(true);
    expect(valueMatches(true, true)).toBe(true);
    expect(valueMatches(true, 1)).toBe(false);
    expect(valueMatches(null, "")).toBe(true);
    expect(valueMatches(null, [])).toBe(true);
    expect(valueMatches(null, null)).toBe(true);
    expect(valueMatches(null, "non-empty")).toBe(false);

    expect(matchRecord({ fldA: "x", fldB: 2 }, { fldA: "x", fldB: 2 })).toEqual({ matched: true, mismatchedFields: [] });
    expect(matchRecord(undefined, { fldA: "x" })).toEqual({ matched: false, mismatchedFields: ["fldA"] });
    const body = requestFor("feishu_base_record_update", { base: BASE, tableId: TABLE, recordId: REC, fields: { fldA: "new" } });
    expect(matchWrite("feishu_base_record_update", body, {
      fields: ["标题"], field_id_list: ["fldA"], record_id_list: [REC], data: [["new"]],
    })).toEqual({ verified: true });
    expect(matchWrite("feishu_base_record_update", body, {
      fields: ["标题"], field_id_list: ["fldA"], record_id_list: [REC], data: [["old"]],
    })).toEqual({ verified: false, mismatchedFields: ["fldA"] });

    expect(matchDoc({ content: "结果A" }, "前文 结果A 后文", "前文")).toBe(true);
    expect(matchDoc({ content: "缺失" }, "前文", "前文")).toBe(false);
    expect(matchDoc({ pattern: "待删文字", content: "" }, "在这里", "待删文字在这里")).toBe(true);
    expect(matchDoc({ pattern: "待删文字", content: "" }, "仍含待删文字", "待删文字在这里")).toBe(false);
    // No pre-write baseline: a phrase that already existed cannot verify this write.
    expect(matchDoc({ content: "结果A" }, "前文 结果A 后文")).toBe(false);

    // Confirmed false positives from the technical review.
    // append "OK" while OK already existed and other content grew.
    expect(matchDoc({ command: "append", content: "OK" }, "OK 内容 其他增长", "OK 内容")).toBe(false);
    // str_replace where the replacement text already existed and another edit removed the pattern.
    expect(matchDoc({ command: "str_replace", pattern: "old", content: "new" }, "只含 new", "old 和 new")).toBe(false);
    // Equal-length block_replace still confirms when the new text is genuinely new.
    expect(matchDoc({ command: "block_replace", content: "wxyz" }, "wxyz", "abcd")).toBe(true);
    // The official receipt confirms a write even when the text was already present.
    expect(matchDoc({ command: "append", content: "OK" }, "OK 内容 OK", "OK 内容",
      { result: "success", updated_blocks_count: 1 })).toBe(true);
    expect(matchDoc({ command: "append", content: "OK" }, "OK 内容 OK", "OK 内容",
      { result: "success", updated_blocks_count: 0 })).toBe(false);
  });

  it("produces short, URL-free approval summaries that never include field values, patterns or content", () => {
    const secretLike = "机密内容-SUPER-SECRET-https://abc.feishu.cn/base/abc";
    const updateArgs = requestFor("feishu_base_record_update", {
      base: BASE, tableId: TABLE, recordId: REC, fields: { fldA: secretLike },
    });
    const s1 = approvalSummary("feishu_base_record_update", { base: BASE, tableId: TABLE, recordId: REC, fields: { fldA: secretLike } })!;
    expect(s1).toContain("飞书更新既有记录字段");
    expect(s1).toContain(REC);
    expect(s1).not.toContain("SUPER-SECRET");
    expect(s1.length).toBeLessThanOrEqual(66);

    const s2 = approvalSummary("feishu_doc_update", {
      doc: BASE, command: "str_replace", revisionId: 3, pattern: "机密pattern", content: secretLike,
    })!;
    expect(s2).toContain("飞书修改文档（替换文本）");
    expect(s2).not.toContain("机密pattern");
    expect(s2).not.toContain(secretLike);
    expect(s2.length).toBeLessThanOrEqual(66);
    expect(updateArgs.fields).toBeDefined();

    expect(approvalSummary("not_a_tool", {})).toBeUndefined();
    expect(approvalSummary("feishu_doc_update", { doc: "bad url", command: "str_replace", revisionId: -1 })).toBeUndefined();
  });
});

describe("feishu-office scope discovery, package and adapted Skills contract", () => {
  it("gates every tool on its exact scope set and never grants update from write-only scope", () => {
    expect(discover(new Set())).toEqual(new Set());
    expect([...discover(new Set(["base:record:update"]))]).toEqual([]);
    const onlyRead = discover(new Set(["base:record:read"]));
    expect(onlyRead.has("feishu_base_records_query")).toBe(true);
    expect(onlyRead.has("feishu_base_record_get")).toBe(true);
    expect(onlyRead.has("feishu_base_record_update")).toBe(false);
    expect(onlyRead.has("feishu_base_tables")).toBe(false);

    const docWriteOnly = discover(new Set(["docx:document:write_only"]));
    expect(docWriteOnly.size).toBe(0);
    const docBoth = discover(new Set(["docx:document:write_only", "docx:document:readonly"]));
    expect([...docBoth].sort()).toEqual(["feishu_doc_get", "feishu_doc_update"]);
    expect(toolScopes.feishu_base_record_update).toEqual(["base:record:update", "base:record:read"]);
    expect(OFFICE_SCOPES).toEqual([
      "base:table:read", "base:field:read", "base:record:read",
      "base:record:update", "docx:document:readonly", "docx:document:write_only",
    ]);
    for (const s of OFFICE_SCOPES) expect(s).not.toMatch(/domain|recommend/);
  });

  it("ships MIT-licensed adapted Skills with valid string-only metadata and per-skill requiredTool bindings", async () => {
    const { connectorPackages, indexConnectorSkills, connectorSkills } = await import("@/mcp/connector-packages");
    const { feishuOfficePackage } = await import("./package");
    expect(connectorPackages).toContain(feishuOfficePackage);
    expect(indexConnectorSkills(connectorPackages).get("lark-base")?.requiredTool).toBe("feishu_base_records_query");
    expect(indexConnectorSkills(connectorPackages).get("lark-doc")?.requiredTool).toBe("feishu_doc_get");
    expect(connectorSkills.get("lark-base")?.id).toBe("builtin~feishu-office");
    expect(connectorSkills.get("lark-doc")?.id).toBe("builtin~feishu-office");
    // Never collide with official CLI names that could shadow installed packages unexpectedly: directory names match skill names
    for (const skill of feishuOfficePackage.skills) {
      const raw = fs.readFileSync(skill.file, "utf8");
      const parsed = parseFrontmatter(raw);
      const summary = validateSkillSummary(parsed.frontmatter, skill.name);
      expect(summary.name).toBe(skill.name);
      expect(summary.description.length).toBeLessThan(1024);
      expect(parsed.frontmatter.license).toBe("MIT");
      for (const v of Object.values(parsed.frontmatter.metadata as Record<string, unknown>)) {
        expect(typeof v).toBe("string");
      }
      expect(parsed.frontmatter.metadata).toMatchObject({ cliVersion: ">=1.0.101 <2.0.0" });
      // Body must forbid shell/CLI bypass and secret handling, and describe typed host tools only
      expect(parsed.body).toContain("不要用 `bash`");
      expect(parsed.body).toContain("App Secret");
      expect(parsed.body).toContain("群聊");
      expect(parsed.body).toContain("访客");
      expect(parsed.body).not.toMatch(/```bash[\s\S]*?lark-cli/);
      expect(parsed.body).toContain("lark-cli");
    }
    const license = fs.readFileSync(path.join(feishuOfficePackage.directory, "LICENSE"), "utf8");
    expect(license).toContain("MIT License");
    expect(license).toContain("Lark Technologies Pte. Ltd.");
  });

  it("exposes official lark-cli Skills through the connector skill disclosure", async () => {
    const { connectorSkills } = await import("@/mcp/connector-packages");
    const { feishuOfficialSkillsPackage } = await import("./package");
    expect(connectorSkills.get("lark-sheets")?.id).toBe("builtin~feishu-official-skills");
    expect(connectorSkills.get("lark-drive")?.id).toBe("builtin~feishu-official-skills");
    expect(feishuOfficialSkillsPackage.requiredTools).toEqual([
      "mcp:builtin~feishu-office:tool:feishu_office_search",
      "mcp:builtin~feishu-bot:tool:feishu_bot_search",
    ]);
    expect(feishuOfficialSkillsPackage.skills.length).toBeGreaterThanOrEqual(20);
    const manifest = JSON.parse(fs.readFileSync(path.join(feishuOfficialSkillsPackage.directory, "manifest.json"), "utf8"));
    expect(manifest.cliVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(manifest.skills.map((s: { name: string }) => s.name).sort())
      .toEqual(feishuOfficialSkillsPackage.skills.map(s => s.name).sort());
    expect(manifest.totalFiles).toBe(manifest.skills.reduce((n: number, s: { files: number }) => n + s.files, 0));
    for (const skill of feishuOfficialSkillsPackage.skills) {
      const raw = fs.readFileSync(skill.file, "utf8");
      const parsed = parseFrontmatter(raw);
      const summary = validateSkillSummary(parsed.frontmatter, skill.name);
      expect(summary.name).toBe(skill.name);
      expect(summary.description.length).toBeLessThan(1024);
      expect(parsed.body.length).toBeGreaterThan(0);
    }
    // The official skill is disclosed only when a matching identity tool is eligible.
    const { discoverNativeSkills } = await import("@/agent/durable-runtime/skill");
    const bot = await discoverNativeSkills("", ["read", "mcp:builtin~feishu-bot:tool:feishu_bot_search"]);
    expect(bot.summaries.some(s => s.name === "lark-sheets")).toBe(true);
    const none = await discoverNativeSkills("", ["read"]);
    expect(none.summaries.some(s => s.name === "lark-sheets")).toBe(false);
  });
});

it("requires a complete, newer revision of the requested document even for deletions", () => {
  const body = { docToken: "abc123", revisionId: 4, command: "str_replace", pattern: "old", content: "" };
  const document = { document_id: "abc123", revision_id: 5, content: "new" };
  const before = { document: { document_id: "abc123", revision_id: 4, content: "oldnew" } };
  const check = (doc: unknown, beforeRaw: unknown = before) =>
    matchWrite("feishu_doc_update", body, { document: doc }, beforeRaw as Record<string, unknown>).verified;
  expect(check(undefined)).toBe(false);
  expect(check({ ...document, content: undefined })).toBe(false);
  expect(check({ ...document, revision_id: 4 })).toBe(false);
  expect(check({ ...document, document_id: "otherDoc" })).toBe(false);
  expect(check(document)).toBe(true);
  expect(check(document, null)).toBe(false);
});

it("distinguishes missing cells from cleared fields and advances past oversized records", () => {
  const body = { tableId: "tblA", recordId: "recA", baseToken: "basABC", fields: { fldA: null } };
  const raw = { fields: ["name"], field_id_list: ["fldA"], record_id_list: ["recA"], data: [[]] };
  expect(matchWrite("feishu_base_record_update", body, raw).verified).toBe(false);
  expect(matchWrite("feishu_base_record_update", body, { ...raw, data: [[null]] }).verified).toBe(true);
  const large = { ...raw, data: [[[Array(50).fill("x".repeat(2000)), Array(50).fill("x".repeat(2000))]]], has_more: true };
  expect(resultFor("feishu_base_records_query", large, body, who)).toMatchObject({ truncated: true, nextOffset: 1 });
  expect(resultFor("feishu_base_record_get", large, body, who)).toMatchObject({ truncated: true, notFound: false });
});
