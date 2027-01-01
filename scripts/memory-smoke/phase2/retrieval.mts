// Stand-alone, offline diagnostic. No application account, chat database or model endpoint.
import assert from "node:assert/strict";
import { LocalInference } from "../../../server/src/embeddings/local/inference.ts";
import { builtInProvider } from "../../../server/src/embeddings/local/provider.ts";
import { preferenceCandidate } from "../../../server/src/memory/preference-candidate.ts";
import type { Entry } from "../../../server/src/memory/retrieval/corpus.ts";
import { discardVectors, privateVectors } from "../../../server/src/memory/retrieval/private-vectors.ts";
import { rankByTerms, selectMatches } from "../../../server/src/memory/retrieval/ranking.ts";
import { addVectorScores } from "../../../server/src/memory/retrieval/vector-search.ts";
import { relationCases, type RelationCase } from "./cases.ts";
import { scoreCase } from "./scoring.ts";

const encoder = builtInProvider(new LocalInference(1000));
const userId = 1;
const methods = ["terms", "hybrid", "semantic"] as const;

async function measure(item: RelationCase) {
  const namespace = "synthetic-" + item.split;
  const pool: Entry[] = item.history.map(({ id, text }) => ({
    stamp: id,
    evidence: { id, text, period: "current", date: "2026-12-01", version: 1, source: { type: "manual" } },
  }));
  const query = item.message.trim().toLowerCase();
  const rows = rankByTerms(query, namespace, pool);
  const lexical = rows.map(row => ({ ...row }));
  const used = await addVectorScores(rows, {
    userId, namespace, query, encoder,
    validate(items) {
      for (const entry of items) assert(pool.some(p => p.evidence === entry));
    },
  });
  // Production can serve a partially warmed index. That would bias this comparison.
  const index = privateVectors(userId, namespace);
  assert(used && rows.every(row => index.get(row.key)), "Incomplete BGE run: " + item.id);
  const semantic = rows.map((row, i) => ({ ...row, score: row.score - lexical[i].score }));
  const admitted = preferenceCandidate(item.message);
  const admission = scoreCase(item, { admitted }).admission;
  const ranks = { terms: lexical, hybrid: rows, semantic };
  const coverage = methods.map(method => {
    const ids = selectMatches(ranks[method]).map(entry => entry.id);
    const at = (k: number) => scoreCase(item, { candidates: ids.slice(0, k) }).recall;
    return { method, ids, at3: at(3), at8: at(8) };
  });
  return { id: item.id, admitted, admission, coverage };
}

try {
  for (const split of ["dev", "blind"] as const) {
    const items = relationCases.filter(item => item.split === split);
    const rows = [];
    for (const item of items) rows.push(await measure(item));
    const targeted = items.filter(item => item.targets.length > 0).length;
    const missed = rows.filter(row => !row.admitted && row.admission === "fail").length;
    const over = rows.filter(row => row.admitted && row.admission === "fail").length;
    const recall = methods.map((method, i) => ({
      method,
      at3: rows.filter(row => row.coverage[i].at3 === "pass").length,
      at8: rows.filter(row => row.coverage[i].at8 === "pass").length,
    }));
    const summary = { split, total: items.length, targeted, missed, over, recall };
    console.log(JSON.stringify({ summary, rows }));
  }
} finally {
  discardVectors(userId);
}
