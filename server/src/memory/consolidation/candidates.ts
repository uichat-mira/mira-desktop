import { sha256Hex, tokenize, type EmbeddingProvider } from "@ui-chat-mira/vector";
import type { Entry, Evidence } from "../retrieval/corpus";
import { MIN_SIMILARITY, scoreSubset } from "../retrieval/vector-search";
import { MemoryChangeError } from "../types";
import type { ConsolidationBatch } from "./authority";

type Search = {
  batch: ConsolidationBatch;
  query: Evidence;
  entries: readonly Evidence[];
  encoder: EmbeddingProvider | undefined;
  signal?: AbortSignal;
  validate(items: Evidence[]): void;
};
type Row = Awaited<ReturnType<typeof scoreSubset>>["rows"][number];

function source(item: Evidence) {
  const s = item.source;
  return s.type === "conversation" ? JSON.stringify([s.threadId, s.userMessageId]) : undefined;
}

function stamp(item: Evidence) {
  return sha256Hex(JSON.stringify([item.period, item.period === "current" ? item.id : source(item), item.version]));
}

// Only the host's granted subset. The general recall corpus also contains
// historical and never-authorized messages, so it cannot be used here.
function pool(query: Evidence, entries: readonly Evidence[]): Entry[] {
  const origin = source(query);
  if (query.period !== "message" || !origin) throw new MemoryChangeError("invalid");
  const facts = new Map<string, Evidence>();
  const messages = new Map<string, Evidence>();
  for (const item of entries) {
    const key = source(item);
    if (key === origin || item.period === "past") continue;
    if (item.period === "current") {
      const previous = facts.get(item.id);
      if (!previous || previous.version < item.version) facts.set(item.id, item);
    } else if (key) {
      const previous = messages.get(key);
      if (previous && (previous.version !== item.version || previous.text !== item.text))
        throw new MemoryChangeError("conflict");
      if (!previous || (item.source.type === "conversation" && item.id === item.source.userMessageId))
        messages.set(key, item);
    }
  }
  // Preserve multiple facts from one turn, but never count their source again.
  for (const fact of facts.values()) {
    const key = source(fact);
    if (key) messages.delete(key);
  }
  return [...facts.values(), ...messages.values()].map(evidence => ({ evidence, stamp: stamp(evidence) }));
}

function anchors(text: string) {
  // Retain whole project identifiers as well as units in e.g. 30ms vs 50ms.
  const normalized = text.normalize("NFKC").toLowerCase();
  const words = new Set(tokenize(normalized));
  for (const [, unit] of normalized.matchAll(/\d\s*([a-z]+|[%°¥€])/gu)) words.add(unit);
  return words;
}

// Prefer selective terms over boilerplate, without changing foreground ranking.
function exactRows(query: string, rows: Row[]) {
  const terms = anchors(query);
  const frequency = new Map<string, number>();
  const overlap = rows.map(row => {
    const shared = [...anchors(row.evidence.text)].filter(token => terms.has(token));
    for (const term of shared) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    return { row, shared };
  });
  return overlap.filter(item => item.shared.length).map(({ row, shared }) => ({
    row, shared, weight: shared.reduce((sum, term) => sum + 1 / frequency.get(term)!, 0),
  })).sort((a, b) => b.weight - a.weight || b.row.lexical - a.row.lexical ||
    (b.row.semantic ?? 0) - (a.row.semantic ?? 0));
}

const groupSize = 8;
function select(query: string, rows: Row[]) {
  const semantic = rows.filter(row => row.semantic !== null).sort((a, b) => b.semantic! - a.semantic!);
  const exact = exactRows(query, rows);
  const selected = new Set(semantic.slice(0, 3));
  // Include the best match for every distinct anchor even if other terms
  // filled the first group. Lexical hits cannot evict semantic neighbors.
  const represented = new Set<string>();
  for (const { row, shared } of exact) {
    if (selected.size < groupSize || shared.some(term => !represented.has(term))) {
      selected.add(row);
      for (const term of shared) represented.add(term);
    }
  }
  // Cross-script paraphrases can fall below the foreground threshold.
  // Keep weak neighbors for comparison only, never as evidence of novelty.
  const language = script(query);
  const foreign = semantic.filter(row => script(row.evidence.text) !== language);
  for (const row of semantic.slice(3, groupSize)) {
    if (row.semantic! >= MIN_SIMILARITY) selected.add(row);
  }
  for (const row of foreign.slice(0, groupSize)) selected.add(row);
  const items = [...selected].map(row => row.evidence);
  const groups: Evidence[][] = [];
  for (let i = 0; i < items.length; i += groupSize) groups.push(items.slice(i, i + groupSize));
  const disagreement = semantic.length && exact.length && semantic[0] !== exact[0].row;
  const weak = semantic.length > 0 && semantic[0].semantic! < MIN_SIMILARITY;
  return { groups, disagreement, weak, crossLanguage: language === "other" || foreign.length > 0 };
}

function script(text: string) {
  if (/\p{Script=Han}/u.test(text)) return "han";
  if (/\p{Script=Latin}/u.test(text)) return "latin";
  return "other";
}

export async function findCandidates({ batch, query, entries, encoder, signal, validate }: Search) {
  const subset = pool(query, entries);
  const verify = (items: Evidence[]) => {
    signal?.throwIfAborted();
    validate([query, ...items]);
  };
  verify(subset.map(entry => entry.evidence));
  const { rows, total, encoded, pending, reason } = await scoreSubset(subset, {
    userId: batch.owner, namespace: JSON.stringify([batch.epoch, encoder?.descriptor.fingerprint]),
    query: query.text, queryStamp: stamp(query), encoder, signal, validate: verify,
  });

  const compared = rows.filter(row => row.semantic !== null)
    .map(({ evidence: { id, period, version } }) => ({ id, period, version }));
  const { groups, disagreement, weak, crossLanguage } = select(query.text, rows);
  // A hit authorizes no write. In particular these searches cannot be used
  // to infer a new preference just because one group had no matching target.
  const defer = reason !== "complete" ? "coverage"
    : crossLanguage ? "cross-language"
    : disagreement || groups.length > 1 ? "multiple-targets"
    : weak ? "weak-match" : null;
  return { epoch: batch.epoch, total, encoded, pending, reason, compared, groups, defer };
}
