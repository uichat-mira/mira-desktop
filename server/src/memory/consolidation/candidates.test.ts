import { afterEach, expect, it } from "vitest";
import type { EmbeddingProvider } from "@ui-chat-mira/vector";
import type { Evidence } from "../retrieval/corpus";
import { discardVectors } from "../retrieval/private-vectors";
import { MemoryChangeError } from "../types";
import { findCandidates } from "./candidates";

const batch = { owner: 801, epoch: "active", revision: "settings", proof: "fixture" };
const fact = (id: string, text: string, version = 1): Evidence => ({
  id, text, version, period: "current", source: { type: "manual" }, date: "2026-12-01",
});
const message = (id: string, text: string): Evidence => ({
  ...fact(id, text), version: "rev-" + id, period: "message",
  source: { type: "conversation", threadId: "thread-" + id, userMessageId: id },
});
const query = message("question", "项目 C-24 中响应时长 400ms");
const args = { batch, query, validate() {} };

function fixture(scores: Record<string, number>) {
  const sent: string[] = [];
  const encoder: EmbeddingProvider = {
    descriptor: { id: "synthetic", model: "fixture", dimensions: 2, fingerprint: "fixture" },
    stats: { providerRequests: 0, textsSent: 0, cacheHits: 0 },
    async embed(texts) {
      sent.push(...texts);
      return texts.map(text => {
        const value = scores[text] ?? 0;
        return Float32Array.of(value, Math.sqrt(1 - value ** 2));
      });
    },
  };
  return { encoder, sent };
}

afterEach(() => discardVectors(batch.owner));

it("keeps semantic neighbors ahead of exact identifiers, object names and units across groups", async () => {
  const { encoder } = fixture({ [query.text]: 1, 性能: 0.95, 延迟: 0.86, 速度: 0.78 });
  const entries = [
    fact("id", "C-24 打开日志"), fact("unit", "等待时间 30ms"), message("object", "响应安排"),
    fact("a", "延迟"), fact("b", "速度"), fact("c", "性能"),
  ];
  const page = await findCandidates({ ...args, encoder, entries });
  expect(page.groups[0].slice(0, 3).map(item => item.id)).toEqual(["c", "a", "b"]);
  expect(page.groups.flat()).toEqual(expect.arrayContaining(entries));
  expect(page.defer).toBe("multiple-targets");
  expect(page).toMatchObject({ epoch: batch.epoch, reason: "complete", encoded: 6, total: 6, pending: 0 });
  expect(page.compared).toContainEqual({ id: "object", version: "rev-object", period: "message" });

  const distinct = Array.from({ length: 12 }, (_, i) => fact("term" + i, "项目 Q-" + i));
  const next = message("many", "项目 " + distinct.map(entry => entry.text).join(" "));
  const many = await findCandidates({ ...args, query: next, encoder, entries: distinct });
  expect(many.groups).toHaveLength(2);
  expect(many.groups.flat()).toHaveLength(12);
  expect(many.defer).toBe("multiple-targets");
});

it("compares new statements in either direction once and rejects stale or ambiguous sources", async () => {
  const a = message("a", "我希望以后周报附链接");
  const b = message("b", "我喜欢周报先给结论");
  const c = message("c", "旧消息");
  const current = { ...fact("current", "现行约定", 2), source: c.source };
  const entries = [
    a, { ...b, id: "copy1" }, b, { ...b, id: "copy2" }, current, current, fact("current", "旧版"),
    c, { ...fact("withdrawn", "已忘记"), period: "past" as const },
  ];
  const { sent, encoder } = fixture({ [a.text]: 1, [b.text]: 0.93 });
  const page = await findCandidates({ ...args, query: a, entries, encoder });
  expect(page.total).toBe(2);
  expect(page.groups.flat()).toContain(b);
  const reversed = await findCandidates({ ...args, query: b, entries, encoder });
  expect(reversed.groups.flat()).toContain(a);
  expect(sent).toEqual([a.text, current.text, b.text]);
  await expect(findCandidates({
    ...args, query: a, entries: [...entries, { ...b, version: "edited" }], encoder,
  })).rejects.toBeInstanceOf(MemoryChangeError);
  await expect(findCandidates({ ...args, query: current, entries, encoder })).rejects.toBeInstanceOf(MemoryChangeError);
  expect(sent).toHaveLength(3);
});

it("keeps weak scores for inspection without treating them as proof of a new preference", async () => {
  const { encoder } = fixture({ [query.text]: 1 });
  const entries = [fact("other", "我偏好吃米饭")];
  const page = await findCandidates({ ...args, entries, encoder });
  expect(page.defer).toBe("weak-match");
  const foreign = await findCandidates({ ...args, query: message("en", "I prefer rice"), entries, encoder });
  expect(foreign.groups.flat()).toEqual(entries);
  expect(foreign.defer).toBe("cross-language");
  const absent = await findCandidates({ ...args, entries, encoder: undefined });
  expect(absent).toMatchObject({ reason: "unavailable", encoded: 0, pending: 1, compared: [], defer: "coverage" });
  const broken = await findCandidates({
    ...args, query: message("new", "周报"), entries,
    encoder: { ...encoder, async embed() { throw Error("unavailable"); } },
  });
  expect(broken).toMatchObject({ reason: "error", encoded: 0, pending: 1, compared: [], defer: "coverage" });
});

it("checks all sources before the first send and rechecks the query when the result arrives", async () => {
  const entries = [fact("current", "响应时间")];
  const { sent, encoder } = fixture({});
  const deny = () => { throw new MemoryChangeError("conflict"); };
  await expect(findCandidates({
    ...args, entries, encoder, validate(items) { if (items.includes(entries[0])) deny(); },
  })).rejects.toBeInstanceOf(MemoryChangeError);
  expect(sent).toEqual([]);
  await expect(findCandidates({
    ...args, entries, encoder,
    validate(items) {
      expect(items).toContain(query);
      if (sent.includes(entries[0].text)) deny();
    },
  })).rejects.toBeInstanceOf(MemoryChangeError);
  expect(sent).toEqual([query.text, entries[0].text]);
});
