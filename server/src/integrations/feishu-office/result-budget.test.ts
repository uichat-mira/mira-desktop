import { describe, expect, it } from "vitest";
import { boundOfficeResult, OFFICE_RESULT_TEXT_LIMIT } from "./result-budget";

describe("boundOfficeResult", () => {
  it("leaves results under the host string budget untouched", () => {
    const value = { documentId: "d", revisionId: 2, content: "hi", truncated: false, link: "https://x" };
    expect(boundOfficeResult(value)).toBe(value);
  });

  it("returns a compact valid JSON summary for a large document while preserving link and status", () => {
    const value = { documentId: "d", revisionId: 2, content: "长".repeat(25_000), truncated: false, link: "https://x" };
    const bounded = boundOfficeResult(value) as typeof value;
    const text = JSON.stringify(bounded);
    expect(text.length).toBeLessThanOrEqual(OFFICE_RESULT_TEXT_LIMIT);
    expect(JSON.parse(text)).toEqual(bounded);
    expect(bounded.truncated).toBe(true);
    expect(bounded.link).toBe("https://x");
    expect(bounded.revisionId).toBe(2);
    expect(bounded.documentId).toBe("d");
  });

  it("keeps a large bot envelope valid and preserves data and truncation", () => {
    const value = { identity: "bot", method: "calendar.calendars.list", data: { records: "字".repeat(24_000), link: "https://y" } };
    const bounded = boundOfficeResult(value) as typeof value;
    const text = JSON.stringify(bounded);
    expect(text.length).toBeLessThanOrEqual(OFFICE_RESULT_TEXT_LIMIT);
    const parsed = JSON.parse(text) as { identity: string; data: { truncated: boolean; link: string } };
    expect(parsed.identity).toBe("bot");
    expect(parsed.data.truncated).toBe(true);
    expect(parsed.data.link).toBe("https://y");
  });

  it("bounds a result made of many short fields instead of exceeding the budget", () => {
    const records = Array.from({ length: 2000 }, (_, i) => ({ id: "rec" + i, name: "n" + i, status: "s" + i, owner: "o" + i }));
    const value = { tableId: "tblA", records, link: "https://z", hasMore: true, nextOffset: 2000 };
    const bounded = boundOfficeResult(value) as typeof value & { records: unknown };
    const text = JSON.stringify(bounded);
    expect(text.length).toBeLessThanOrEqual(OFFICE_RESULT_TEXT_LIMIT);
    expect(JSON.parse(text)).toEqual(bounded);
    expect(bounded.link).toBe("https://z");
    expect(bounded.hasMore).toBe(true);
    expect(bounded.nextOffset).toBe(2000);
    expect(bounded.truncated).toBe(true);
    expect(bounded.records).toMatchObject({ omitted: true, count: 2000 });
  });

  it("keeps link and short control fields even when many top-level fields exceed the budget", () => {
    const value: Record<string, unknown> = { link: "https://k" };
    for (let i = 0; i < 3000; i++) value["field" + i] = "v" + i;
    const bounded = boundOfficeResult(value) as Record<string, unknown>;
    const text = JSON.stringify(bounded);
    expect(text.length).toBeLessThanOrEqual(OFFICE_RESULT_TEXT_LIMIT);
    expect(JSON.parse(text)).toEqual(bounded);
    expect(bounded.truncated).toBe(true);
    expect(bounded.link).toBe("https://k");
  });
});

it("returns non-object values unchanged instead of throwing", () => {
  const long = "x".repeat(OFFICE_RESULT_TEXT_LIMIT + 100);
  expect(boundOfficeResult(long)).toBe(long);
  const list = Array.from({ length: 5000 }, () => "v".repeat(10));
  expect(boundOfficeResult(list)).toBe(list);
});

it("keeps data.link through the minimal summary branch", () => {
  const data: Record<string, unknown> = { link: "https://y" };
  for (let i = 0; i < 1500; i++) data["k" + i] = "v".repeat(20);
  const bounded = boundOfficeResult({ identity: "bot", method: "m", data }) as Record<string, unknown>;
  const text = JSON.stringify(bounded);
  expect(text.length).toBeLessThanOrEqual(OFFICE_RESULT_TEXT_LIMIT);
  expect(JSON.parse(text)).toEqual(bounded);
  expect(bounded.truncated).toBe(true);
  expect(bounded.link).toBe("https://y");
});
