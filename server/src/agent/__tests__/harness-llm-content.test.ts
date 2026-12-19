import assert from "node:assert/strict";
import { test } from "vitest";
import {
  getHarnessLlmContentImages,
  getHarnessLlmContentText,
  projectHarnessContentForLlm,
  projectHarnessResultForLlm,
} from "@/harness/llm-content";
test("explicit text content remains plain model-facing text", () => {
  const content = projectHarnessContentForLlm([
    { type: "text", text: "line one\nline two" },
  ]);
  const text = getHarnessLlmContentText(content);

  assert.match(text, /line one\nline two/);
  assert.doesNotMatch(text, /\[\s*"line one/);
});

test("Harness preserves image blocks without serializing base64 into text", () => {
  const content = projectHarnessContentForLlm([
    { type: "text", text: "Read image file: pixel.png" },
    {
      type: "image",
      data: "BASE64_IMAGE_DATA",
      mimeType: "image/png",
      filename: "pixel.png",
    },
  ]);

  assert.match(getHarnessLlmContentText(content), /Read image file: pixel\.png/);
  assert.doesNotMatch(getHarnessLlmContentText(content), /BASE64_IMAGE_DATA/);
  assert.deepEqual(getHarnessLlmContentImages(content), [
    {
      type: "image",
      data: "BASE64_IMAGE_DATA",
      mimeType: "image/png",
      filename: "pixel.png",
    },
  ]);
});

test("read_list keeps all returned entries instead of the first five", () => {
  const result = {
    type: "list",
    path: ".",
    entries: Array.from({ length: 10 }, (_, index) => ({
      name: `file-${index + 1}.md`,
      type: "file",
    })),
  };

  const content = projectHarnessResultForLlm(result);
  const text = getHarnessLlmContentText(content);

  assert.match(text, /file-1\.md/);
  assert.match(text, /file-10\.md/);
  assert.equal(content?.truncated, false);
});

test("the real mail_query shape preserves all twenty messages with fair item budgets", () => {
  const result = {
    sync: {
      requested: "none",
      performed: false,
      status: "skipped",
      syncedCount: 0,
      lastSyncedAt: null,
      error: null,
    },
    items: Array.from({ length: 20 }, (_, index) => ({
      id: `mail-${index + 1}`,
      subject: `Subject ${index + 1}`,
      from: { name: `Sender ${index + 1}`, address: `sender-${index + 1}@example.com` },
      previewText: `${`Long preview ${index + 1} `.repeat(200)}END-${index + 1}`,
      receivedAt: `2026-07-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
      isRead: false,
      isFlagged: index === 19,
      hasAttachments: false,
      attachments: [],
    })),
    total: 111,
    nextCursor: "next-page",
  };

  const content = projectHarnessResultForLlm(result);
  const text = getHarnessLlmContentText(content);

  assert.equal(content?.collectionPath, "items");
  assert.equal(content?.collectionItemCount, 20);
  assert.match(text, /Subject 1/);
  assert.match(text, /Subject 20/);
  assert.match(text, /sender-20@example\.com/);
  assert.match(text, /\[20\/20\]/);
});

test("read_extract and read_slice content survives without result-type special cases", () => {
  const extractText = getHarnessLlmContentText(
    projectHarnessResultForLlm({
      type: "extract",
      path: "report.pdf",
      slice: { text: "Extracted final paragraph", startLine: 1, endLine: 8 },
    }),
  );
  const sliceText = getHarnessLlmContentText(
    projectHarnessResultForLlm({
      type: "slice",
      slice: { text: "Requested source window", startLine: 20, endLine: 30 },
    }),
  );

  assert.match(extractText, /Extracted final paragraph/);
  assert.match(sliceText, /Requested source window/);
});

test("unknown future Harness tools still receive a faithful bounded projection", () => {
  const text = getHarnessLlmContentText(
    projectHarnessResultForLlm({
      type: "future_tool_result",
      records: [
        { id: "alpha", value: "first" },
        { id: "omega", value: "last" },
      ],
    }),
  );

  assert.match(text, /future_tool_result/);
  assert.match(text, /omega/);
  assert.match(text, /last/);
});

test("oversized terminal output is visibly bounded rather than silently previewed", () => {
  const content = projectHarnessResultForLlm(
    {
      command: "pnpm test",
      stdout: `BEGIN-${"x".repeat(30_000)}-END`,
      stderr: "",
      exitCode: 0,
      timedOut: false,
    },
    4_000,
  );
  const text = getHarnessLlmContentText(content);

  assert.equal(content?.truncated, true);
  assert.match(text, /Harness result truncated by LLM budget/);
  assert.match(text, /originalCharCount=/);
});


test("optional fields do not replace real structured outcomes with projection errors", () => {
  for (const result of [
    { ok: false, page: { url: "https://example.invalid", title: "", snapshotHash: undefined }, artifacts: [], assertion: undefined, error: { code: "navigation_blocked", message: "Original failure", retryable: false } },
    { ok: true, page: { title: "Observed page" }, observation: { visibleText: undefined, snapshot: "Actual snapshot" } },
  ]) {
    const content = projectHarnessResultForLlm(result);
    const text = getHarnessLlmContentText(content);
    assert.doesNotMatch(text, /serialization failed/);
    assert.match(text, result.ok ? /Actual snapshot/ : /Original failure/);
    assert.equal(content?.truncated, false);
  }
});

test("collection items with omitted fields, nulls, and undefined positions remain distinguishable", () => {
  const content = projectHarnessResultForLlm({ items: [ { id: "first", optional: undefined }, undefined, null, { id: "last", count: 0, ok: false } ], next: undefined });
  const text = getHarnessLlmContentText(content);
  assert.doesNotMatch(text, /serialization failed/);
  assert.match(text, /first/);
  assert.match(text, /last/);
  assert.match(text, /\[undefined\]/);
  assert.match(text, /null/);
  assert.match(text, /"count": 0/);
  assert.match(text, /"ok": false/);
  assert.equal(content?.truncated, false);
});

test("undefined root is absent; null and empty collections are real values", () => {
  assert.equal(projectHarnessResultForLlm(undefined), undefined);
  for (const value of [null, false, 0, "", [], {}]) {
    const content = projectHarnessResultForLlm(value);
    assert.ok(content);
    assert.equal(content.truncated, false);
    assert.doesNotMatch(getHarnessLlmContentText(content), /serialization failed/);
  }
});


test("complete tool results are the data itself, not a reporting envelope", () => {
  const value = { path: ".", entries: [{ name: "a.txt" }, { name: "b.txt" }], nextCursor: null };
  const content = projectHarnessResultForLlm(value);
  const text = getHarnessLlmContentText(content);
  assert.deepEqual(JSON.parse(text), value);
  assert.equal(content?.truncated, false);
  assert.equal(content?.includedCharCount, text.length);
  assert.equal(content?.originalCharCount, text.length);
  assert.equal(getHarnessLlmContentText(projectHarnessContentForLlm([{type:"text",text:"Plain tool response"}])), "Plain tool response");
});

test("truncated output retains actionable clipping notice, not normal-result counters", () => {
  const content = projectHarnessResultForLlm({ stdout: "a".repeat(30000), exitCode: 1 }, 4000);
  const text = getHarnessLlmContentText(content);
  assert.equal(content?.truncated, true);
  assert.match(text, /truncated/);
  assert.ok(text.length <= 4000);
  assert.doesNotMatch(text, /includedCharCount=|omittedObjectKeys=|omittedArrayItems=/);
});


test("a single explicit JSON block is not wrapped in an array", () => {
  const data = {exitCode:0, output:"one stream", continuationId:"owned-page", nextOutputOffset:10};
  const text = getHarnessLlmContentText(projectHarnessContentForLlm([{type:"json",json:data}]));
  assert.deepEqual(JSON.parse(text), data);
});


test("JSON-looking text remains text, including the exact original whitespace", () => {
  const value = '  {"result":[1,2]}\n';
  assert.equal(getHarnessLlmContentText(projectHarnessContentForLlm([{type:"text",text:value}])),value);
  assert.deepEqual(JSON.parse(getHarnessLlmContentText(projectHarnessResultForLlm({stdout:value}))),{stdout:value});
});

const bigCollection = (prefix: string, length: number) =>
  Array.from({ length }, (_, index) => ({
    id: `${prefix}-${index}`,
    text: "q".repeat(160),
  }));

test("primary array selection stays with the largest shallow collection and root arrays", () => {
  const nested = projectHarnessResultForLlm({
    small: bigCollection("small", 2),
    envelope: { rows: bigCollection("row", 220) },
    tail: "done",
  });
  assert.equal(nested?.collectionPath, "envelope.rows");
  assert.equal(nested?.collectionItemCount, 220);

  const root = projectHarnessResultForLlm(bigCollection("root", 220));
  assert.equal(root?.collectionPath, "root");
  assert.equal(root?.collectionItemCount, 220);

  const tied = projectHarnessResultForLlm({
    first: bigCollection("first", 220),
    second: bigCollection("second", 220),
  });
  assert.equal(tied?.collectionPath, "first");
});

test("short results do not search collections a second time", () => {
  let enumerations = 0;
  const result = new Proxy({ items: [{ id: 1 }, { id: 2 }], nextCursor: "next" }, {
    ownKeys(target) {
      enumerations++;
      return Reflect.ownKeys(target);
    },
  });
  const content = projectHarnessResultForLlm(result);
  assert.equal(enumerations, 1);
  assert.equal(content?.truncated, false);
  assert.match(getHarnessLlmContentText(content), /"nextCursor": "next"/);
});

test("shared arrays first visited below the collection search depth retain shallow pagination", () => {
  const items = Array.from({ length: 80 }, (_, id) => ({ id, text: "x".repeat(1000) }));
  let deep: unknown = items;
  for (let i = 0; i < 7; i++) deep = { nested: deep };
  const content = projectHarnessResultForLlm({ deep, items, total: 100, nextCursor: "page-two" });
  assert.equal(content?.collectionPath, "items");
  assert.equal(content?.collectionItemCount, 80);
  assert.match(getHarnessLlmContentText(content), /"nextCursor": "page-two"/);
  assert.ok(getHarnessLlmContentText(content).length <= 24_000);
});
