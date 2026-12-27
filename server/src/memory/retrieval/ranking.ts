import { sha256Hex, tokenize } from "@ui-chat-mira/vector";
import type { Entry, Evidence } from "./corpus";

const TERM_CACHE_SIZE = 2048;
const MATCH_LIMIT = 8;
const ignoreTerm = /^(之前|以前|当时|曾经|什么|多少|怎么|我们|记得|我的|the|and|for|was|is|what|did)$/;
const overviewQuestion =
  /^(?:你|你都)?(?:还)?记得(?:我)?(?:哪些|什么)(?:事|内容)?[？?]?$|^what do you remember(?: about me)?\??$/iu;

export type Candidate = { evidence: Evidence; key: string; score: number };

const documents = {
  recall: new Map<string, Set<string>>(),
  subset: new Map<string, Set<string>>(),
};

export function sourceKey(namespace: string, stamp: string | undefined, text: string) {
  return sha256Hex(JSON.stringify([namespace, stamp, text]));
}

export function discardTerms() {
  documents.recall.clear();
  documents.subset.clear();
}

export function rankByTerms(query: string, namespace: string, entries: Entry[], purpose: keyof typeof documents = "recall"): Candidate[] {
  const terms = tokenize(query).filter(term => !ignoreTerm.test(term));
  const overview = overviewQuestion.test(query);
  // Keep the leading window through a full scan. Evicting while iterating
  // would cause every term set to miss on the next 2,049-row query.
  const recent = new Map<string, Set<string>>();
  const candidates = entries.map(({ evidence, stamp }) => {
    const key = sourceKey(namespace, stamp, evidence.text);
    const tokens = documents[purpose].get(key) ?? new Set(tokenize(evidence.text));
    if (recent.size < TERM_CACHE_SIZE) recent.set(key, tokens);
    const exact =
      (overview && evidence.period === "current") || evidence.text.toLowerCase().includes(query);
    const overlap = terms.filter(term => tokens.has(term)).length;
    return { evidence, key, score: exact ? 2 : overlap / Math.max(1, terms.length) };
  });
  documents[purpose] = recent;
  return candidates;
}

export function selectMatches(candidates: Candidate[]) {
  const ranked = candidates.filter(row => row.score > 0).sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const matches: Evidence[] = [];
  for (const { evidence } of ranked) {
    const key = JSON.stringify([evidence.id, evidence.version]);
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push(evidence);
    if (matches.length === MATCH_LIMIT) break;
  }
  return matches;
}
