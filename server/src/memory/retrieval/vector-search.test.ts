import { CloudflareEmbeddingProvider } from "@ui-chat-mira/vector/cloud";
import { afterEach, expect, it, vi } from "vitest";
import type { Entry } from "./corpus";
import { discardVectors } from "./private-vectors";
import { discardTerms, rankByTerms } from "./ranking";
import { addVectorScores, scoreSubset } from "./vector-search";

const query = "客户演示的底色";
const target = "对外投影首选深色背景";
const entry = (i: number, text = i === 129 ? target : "归档编号" + i): Entry => ({
  stamp: "version-" + i,
  evidence: { id: String(i), version: 1, text, date: "2026-12-01", period: "current", source: { type: "manual" } },
});
const pool = (n: number) => Array.from({ length: n }, (_, i) => entry(i + 1));

// Exercise the actual provider's payload, batching and response validation.
// No network or credentials from an application profile.
function fixture(onSend?: (texts: string[]) => void) {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const texts = JSON.parse(String(init.body)).text as string[];
    sent.push(...texts);
    onSend?.(texts);
    const data = texts.map(t => t === target || t === query ? [1, 0] : [0, 1]);
    return Response.json({ success: true, result: { data } });
  });
  const encoder = new CloudflareEmbeddingProvider({ accountId: "a".repeat(32), apiToken: "fixture-only", dimensions: 2 });
  const search = { userId: 801, namespace: "grant-a", encoder, query, queryStamp: "question", validate() {} };
  return { sent, search };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  discardVectors();
  discardTerms();
});

it.each([2049, 4096])("accounts for every cold and appended source at %i, including row 129", async n => {
  const { sent, search } = fixture();
  const entries = pool(n);
  let result = await scoreSubset(entries, search);
  expect(result).toMatchObject({ total: n, encoded: 128, pending: n - 128, reason: "batch-limit" });
  expect(result.rows[0].semantic).toBe(0);
  expect(result.rows[128].semantic).toBeNull();
  const rounds = Math.ceil(n / 128);
  for (let i = 2; i <= rounds; i++) {
    result = await scoreSubset(entries, search);
    expect(result.encoded).toBe(Math.min(i * 128, n));
    expect(result.rows[128].semantic).toBe(1);
  }
  expect(result).toMatchObject({ reason: "complete", pending: 0 });
  expect(sent).toHaveLength(n + 1);
  expect(new Set(sent).size).toBe(n + 1);
  const appended = entry(n + 1);
  const warm = await scoreSubset([appended, ...entries], search);
  expect(warm.pending).toBe(0);
  expect(sent.slice(n + 1)).toEqual([appended.evidence.text]);
  if (process.env.MIRA_PHASE2_TRACE === "1")
    console.log("subset", { n, rounds, calls: search.encoder.stats.providerRequests, sent: sent.length, repeated: sent.length - new Set(sent).size });
}, 30_000);

it("keeps the full index warm across subset scans and separates grants and owners", async () => {
  const { sent, search } = fixture();
  const full = [entry(0, query), ...pool(5)];
  const foreground = async () => {
    const rows = rankByTerms("今日", search.namespace, full);
    expect(await addVectorScores(rows, { ...search, query: "今日" })).toBe(true);
  };
  const subset = [full[1], full[3]];
  for (const grant of ["grant-a", "grant-b"]) {
    for (let i = 0; i < 65; i++) {
      await foreground();
      await scoreSubset(subset, { ...search, namespace: grant, queryStamp: full[0].stamp });
    }
  }
  for (const row of full) {
    const expected = subset.includes(row) || row === full[0] ? 2 : 1;
    expect(sent.filter(t => t === row.evidence.text)).toHaveLength(expected);
  }
  const before = sent.length;
  await scoreSubset(subset, { ...search, userId: 802 });
  expect(sent.slice(before)).toEqual([query, ...subset.map(row => row.evidence.text)]);
});

it("shares simultaneous refills, yields between batches and reuses a source as a query", async () => {
  const entries = pool(24);
  let foreground: Promise<boolean> | undefined;
  const { sent, search } = fixture(texts => {
    if (texts[0] !== entries[0].evidence.text) return;
    setImmediate(() => {
      const rows = rankByTerms("前台", "other", [entry(80)]);
      foreground = addVectorScores(rows, { ...search, query: "前台", namespace: "other" });
    });
  });
  const both = await Promise.all([scoreSubset(entries, search), scoreSubset(entries, search)]);
  expect(both.map(x => x.encoded)).toEqual([24, 24]);
  expect(await foreground).toBe(true);
  expect(sent.indexOf("前台")).toBeLessThan(sent.indexOf(entries[10].evidence.text));
  expect(new Set(sent).size).toBe(sent.length);
  const next = entries.shift()!;
  const before = sent.length;
  await scoreSubset(entries, { ...search, query: next.evidence.text, queryStamp: next.stamp });
  expect(sent.length).toBe(before);
});

it("checks authority before sending and refuses a late reply before caching it", async () => {
  const entries = pool(25);
  let valid = false;
  const { sent, search } = fixture(texts => {
    if (texts.includes(entries[0].evidence.text)) valid = false;
  });
  const gate = { ...search, validate() { if (!valid) throw Error("grant changed"); } };
  await expect(scoreSubset(entries, gate)).rejects.toThrow("grant changed");
  expect(sent).toEqual([]);
  valid = true;
  await expect(scoreSubset(entries, gate)).rejects.toThrow("grant changed");
  expect(sent).toHaveLength(11);
  // The whole interrupted batch must be missing, including the first row.
  const again = await scoreSubset(entries, search);
  expect(again.reason).toBe("complete");
  expect(sent.slice(11)).toEqual(entries.map(row => row.evidence.text));
  await expect(scoreSubset(entries, gate)).rejects.toThrow("grant changed");
});

it("reports partial coverage on a provider failure, timeout or absence", async () => {
  const entries = pool(23);
  const deadline = new AbortController();
  let stop: "error" | "timeout" = "error";
  const { sent, search } = fixture(texts => {
    if (texts.includes(entries[10].evidence.text)) {
      if (stop === "error") throw Error("offline");
      deadline.abort();
    }
  });
  const offline = await scoreSubset(entries, { ...search, encoder: undefined });
  expect(offline).toMatchObject({ reason: "unavailable", encoded: 0, pending: 23 });
  expect(sent).toHaveLength(0);
  const partial = await scoreSubset(entries, search);
  expect(partial).toMatchObject({ reason: "error", encoded: 10, pending: 13 });
  expect(partial.rows[10].semantic).toBeNull();
  stop = "timeout";
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  expect(await scoreSubset(entries, search)).toMatchObject({ reason: "timeout", encoded: 10, pending: 13 });
  // Only the failed second request can be retried. The query and first ten stay warm.
  expect(sent).toEqual([query, ...entries.slice(0, 20).map(row => row.evidence.text),
    ...entries.slice(10, 20).map(row => row.evidence.text)]);
});
