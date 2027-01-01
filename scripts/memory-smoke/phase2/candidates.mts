// Run from server/ with node --import tsx. No application login or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LocalInference } from "../../../server/src/embeddings/local/inference.ts";
import { builtInProvider } from "../../../server/src/embeddings/local/provider.ts";
import { findCandidates } from "../../../server/src/memory/consolidation/candidates.ts";
import type { Evidence } from "../../../server/src/memory/retrieval/corpus.ts";
import { discardVectors } from "../../../server/src/memory/retrieval/private-vectors.ts";
import { rankByTerms, selectMatches } from "../../../server/src/memory/retrieval/ranking.ts";
import { addVectorScores } from "../../../server/src/memory/retrieval/vector-search.ts";
import { relationCases, type RelationCase } from "./cases.ts";

const encoder = builtInProvider(new LocalInference(1000));
const owner = 801;
const date = "2026-12-01";
const batch = (epoch: string) => ({ owner, epoch, revision: "settings", proof: "fixture" });
const fact = ({ id, text }: { id: string; text: string }): Evidence => ({
  id, text, date, version: 1, source: { type: "manual" }, period: "current",
});
const message = (id: string, text: string): Evidence => ({
  id, text, date, version: id, source: { type: "conversation", threadId: "fixture", userMessageId: id },
  period: "message",
});

async function cold(size: number) {
  assert(size === 2049 || size === 4096);
  const query = message("travel", "以后我出差时首选高速铁路");
  const record = (i: number) => fact({
    id: String(i), text: i === 129 ? "我喜欢旅行优先乘高铁" : "项目 Q" + i + " 的装箱清单封面用橙色",
  });
  const entries = Array.from({ length: size }, (_, i) => record(i + 1));
  const pool = new Set([query, ...entries]);
  const validate = (items: Evidence[]) => {
    assert(items[0] === query && items.every(item => pool.has(item)));
  };
  const search = () => findCandidates({ query, entries, batch: batch("cold"), encoder, validate });
  const start = performance.now();
  let covered = 0;
  for (;;) {
    const page = await search();
    const rank = page.groups.flat().findIndex(item => item.id === "129") + 1;
    assert.equal(page.total, size);
    assert.equal(page.encoded, Math.min(size, covered + 128));
    assert.equal(page.compared.length, page.encoded);
    assert.equal(page.pending, size - page.encoded);
    if (!covered) {
      assert.equal(rank, 0);
      assert.equal(page.defer, "coverage");
    } else {
      assert(rank > 0 && rank <= 3, "Missed 129 after the first batch");
    }
    covered = page.encoded;
    console.log(JSON.stringify({ size, covered, rank, stop: page.reason, sent: encoder.stats.textsSent }));
    if (page.reason === "complete") break;
    assert.equal(page.reason, "batch-limit");
    assert.equal(page.defer, "coverage");
    assert(covered < size);
  }
  assert.equal(encoder.stats.textsSent, size + 1); // one query, no repeated document
  const extra = record(size + 1);
  entries.push(extra);
  pool.add(extra);
  const warm = await search();
  assert.equal(warm.reason, "complete");
  assert.equal(warm.encoded, size + 1);
  assert.equal(encoder.stats.textsSent, size + 2);
  assert.equal((await search()).reason, "complete");
  assert.equal(encoder.stats.textsSent, size + 2);
  console.log(JSON.stringify({ size, elapsedMs: Math.round(performance.now() - start), ...encoder.stats }));
}

type Probe = Pick<RelationCase, "id" | "history" | "message" | "targets" | "relation">;
type Archived = {
  history: string[];
  result: { msg: string; prev: string | null; gold: RelationCase["relation"] | "skip" }[];
};

// Optional earlier synthetic study, never load a runtime store or a model reply.
function archived(file: string): Probe[] {
  const data: Archived = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(data.history.length, 48);
  const history = data.history.map((text, i) => ({ id: String(i), text }));
  return data.result.flatMap(({ msg, prev, gold }, i) => gold === "skip" ? [] : [{
    id: "archive-" + (i + 1), message: msg, history, relation: gold,
    targets: prev ? [history.find(entry => entry.text === prev)!.id] : [],
  }]);
}

const methods = ["hybrid", "semantic", "supplemented"] as const;
async function measure(split: string, item: Probe) {
  const entries = item.history.map(fact);
  const query = message(item.id, item.message);
  const validate = (items: Evidence[]) => assert(items.every(row => row === query || entries.includes(row)));
  const lexicalQuery = query.text.trim().toLowerCase();
  const start = performance.now();
  const before = encoder.stats.textsSent;
  const mixed = rankByTerms(lexicalQuery, split, entries.map(evidence => ({ evidence, stamp: evidence.id })));
  const words = mixed.map(row => row.score);
  assert(await addVectorScores(mixed, { query: lexicalQuery, namespace: split, userId: owner, validate, encoder }));
  const hybrid = selectMatches(mixed);
  const semantic = selectMatches(mixed.map((row, i) => ({ ...row, score: row.score - words[i] })));
  const sharedMs = performance.now() - start;
  const sharedTexts = encoder.stats.textsSent - before;
  const next = performance.now();
  const result = await findCandidates({ query, entries, batch: batch(split), encoder, validate });
  const supplementedMs = performance.now() - next;
  const supplementedTexts = encoder.stats.textsSent - before - sharedTexts;
  assert.equal(result.reason, "complete");
  assert.equal(result.encoded, entries.length);
  const supplemented = result.groups.flat();
  const ids = (list: Evidence[]) => list.map(entry => entry.id);
  const ranked = { hybrid: ids(hybrid), semantic: ids(semantic), supplemented: ids(supplemented) };
  return { item, ranked, sharedMs, supplementedMs, sharedTexts, supplementedTexts, defer: result.defer };
}

async function compare(split: string, probes: readonly Probe[]) {
  discardVectors(owner);
  const rows: Awaited<ReturnType<typeof measure>>[] = [];
  for (const item of probes) rows.push(await measure(split, item));
  const expected = probes[0].history.length + probes.length;
  const shared = rows.reduce((total, row) => total + row.sharedTexts, 0);
  const supplemented = rows.reduce((total, row) => total + row.supplementedTexts, 0);
  assert.equal(shared, expected);
  assert.equal(supplemented, expected);
  const targeted = rows.filter(({ item }) => item.targets.length);
  const multi = targeted.filter(({ item }) => item.targets.length > 1);
  const novel = rows.filter(({ item }) => item.relation === "new");
  const scores = methods.map(method => {
    function covered({ item, ranked }: typeof rows[number], k: number) {
      return item.targets.every(id => ranked[method].slice(0, k).includes(id));
    }
    return {
      method,
      covered: [1, 3, 5, 8].map(k => targeted.filter(row => covered(row, k)).length),
      multi: multi.filter(row => covered(row, 8)).length,
      wrongFirst: targeted.filter(row => !row.item.targets.includes(row.ranked[method][0])).length,
      hitsOnNew: novel.filter(row => row.ranked[method].length).length,
      noiseAt8: novel.reduce((sum, row) => sum + row.ranked[method].slice(0, 8).length, 0),
      noiseAll: novel.reduce((sum, row) => sum + row.ranked[method].length, 0),
      misses: targeted.filter(row => !covered(row, 8)).map(({ item, defer }) => [item.id, defer]),
    };
  });
  console.log(JSON.stringify({
    split, probes: probes.length, targeted: targeted.length, multi: multi.length, novel: novel.length, scores,
    shared, supplemented, sharedMs: Math.round(rows.reduce((sum, row) => sum + row.sharedMs, 0)),
    supplementedMs: Math.round(rows.reduce((sum, row) => sum + row.supplementedMs, 0)),
  }));
  for (const { item, ranked, defer } of rows) console.log(JSON.stringify({ id: item.id, ranked, defer }));
}

try {
  if (process.argv[2] === "--cold") await cold(Number(process.argv[3]));
  else {
    for (const split of ["dev", "blind"] as const) {
      await compare(split, relationCases.filter(item => item.split === split && item.admit));
    }
    if (process.argv[2] === "--archive") await compare("archive", archived(process.argv[3]));
  }
} finally {
  discardVectors(owner);
}
