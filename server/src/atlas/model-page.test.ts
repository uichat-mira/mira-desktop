import { expect, it } from "vitest";
import { estimateTextTokens } from "pi-ai-durable/utils/estimate";
import { toolPageBudget } from "@/tools/core/model-page";
import { atlasModelPage } from "./model-page";

it("keeps complete ranked entries and a versioned read for each omitted search hit", () => {
  const results = Array.from({ length: 20 }, (_, i) => ({
    documentId: "doc-" + i, chunkId: "chunk-" + i, documentVersion: 3, startOffset: 0, endOffset: 600,
    text: "字".repeat(600), score: 20 - i,
  }));
  const raw = JSON.stringify({ tool: "atlas_search", ok: true, results });
  const text = toolPageBudget.run({ tokens: 1600 }, () => atlasModelPage(raw));
  expect(estimateTextTokens(text)).toBeLessThanOrEqual(1600);
  const page = JSON.parse(text);
  expect(page.truncated).toBe(true);
  expect(page.results.length).toBeGreaterThan(0);
  expect(page.results).toEqual(results.slice(0, page.results.length));
  expect(page.continuations).toEqual(results.slice(page.results.length).map(hit => ({
    tool: "atlas_read", arguments: { document_id: hit.documentId, document_version: 3, chunk_id: hit.chunkId },
  })));
  expect(() => toolPageBudget.run({ tokens: 0 }, () => atlasModelPage(raw))).toThrow(/source references/);
});

it("does not lose a surrogate pair already split at the source boundary", () => {
  const raw = JSON.stringify({
    tool: "atlas_read", ok: true, document: { id: "source", contentVersion: 4 },
    range: { startOffset: 20, endOffset: 22 }, content: "a\ud83d", chunk: null, truncated: true, maxChars: 2,
  });
  const page = JSON.parse(atlasModelPage(raw));
  expect(page.content).toBe("a");
  expect(page.continuation.arguments).toMatchObject({ document_version: 4, start_offset: 21 });
});

it("continues inside a long, escape-heavy chunk by absolute UTF-16 position", () => {
  const content = ("😀" + '"\\').repeat(3000);
  const raw = JSON.stringify({
    tool: "atlas_read", ok: true, document: { id: "source", contentVersion: 8 },
    range: { startOffset: 10, endOffset: content.length + 10 },
    content: null, chunk: { id: "chunk", text: content, endOffset: content.length + 10 },
    maxChars: content.length,
  });
  const page = JSON.parse(toolPageBudget.run({ tokens: 512 }, () => atlasModelPage(raw)));
  const next = 10 + page.chunk.text.length;
  expect(page.range).toEqual({ startOffset: 10, endOffset: next });
  expect(page.continuation.arguments).toEqual({
    document_id: "source", document_version: 8, start_offset: next, max_chars: content.length + 10 - next,
  });
  expect(page.chunk.text).toEqual(content.slice(0, next - 10));
});
