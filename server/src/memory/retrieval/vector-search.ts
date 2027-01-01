import { setImmediate } from "node:timers/promises";
import type { EmbeddingProvider } from "@ui-chat-mira/vector";
import { MemoryChangeError } from "../types";
import type { Entry, Evidence } from "./corpus";
import { privateVectors } from "./private-vectors";
import { rankByTerms, sourceKey, type Candidate } from "./ranking";

const MAX_NEW_FRAGMENTS = 128;
const BATCH_SIZE = 16;
const SEARCH_TIMEOUT_MS = 5_000;
export const MIN_SIMILARITY = 0.52;

type Search = {
  userId: number;
  namespace: string;
  query: string;
  encoder: EmbeddingProvider;
  signal?: AbortSignal;
  validate: (items: Evidence[]) => void;
};

type SubsetSearch = Omit<Search, "encoder"> & {
  encoder: EmbeddingProvider | undefined;
  queryStamp?: string;
};
type Row = { evidence: Evidence; key: string; semantic: number | null };
type Stop = "complete" | "batch-limit" | "timeout" | "error" | "unavailable";

// Both providers return normalized vectors. Personal recall applies its own
// threshold below; a missing comparison is distinct from a weak similarity.
function similarity(query: Float32Array, vector: Float32Array) {
  let sum = 0;
  for (let j = 0; j < query.length; j++) sum += query[j] * vector[j];
  return sum;
}

async function compare(rows: Row[], search: SubsetSearch, purpose: "recall" | "subset"): Promise<Stop> {
  const { encoder, userId, namespace, query } = search;
  if (!encoder) return "unavailable";
  if (!rows.length) return "complete";
  const deadline = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const signal = search.signal ? AbortSignal.any([deadline, search.signal]) : deadline;
  const validate = (items: Evidence[]) => {
    signal.throwIfAborted();
    search.validate(items);
  };
  // Only inference failures can turn into a partial result. Never disguise
  // a failed authority or source check as a missing vector.
  const failed = Symbol();
  const encode = async (texts: string[], items: Evidence[]) => {
    validate(items);
    try {
      return await encoder.embed(texts, signal);
    } catch (error) {
      if (error instanceof MemoryChangeError) throw error;
      throw failed;
    }
  };
  try {
    const cache = privateVectors(userId, namespace, purpose);
    const [needle] = purpose === "subset"
      ? await cache.fill([sourceKey(namespace, search.queryStamp, query)], () => encode([query], []), () => validate([]))
      : await encode([query], []);
    validate([]);
    if (purpose === "recall") cache.prune(rows);

    const pending: Row[] = [];
    let limited = false;
    for (const row of rows) {
      const vector = cache.get(row.key);
      if (vector) row.semantic = similarity(needle, vector);
      else if (pending.length < MAX_NEW_FRAGMENTS) pending.push(row);
      else limited = true;
    }

    // One provider request per batch. Give foreground work an opportunity
    // to run before the next background send, even with a fast local model.
    const size = Math.min(encoder.maxBatchSize ?? BATCH_SIZE, BATCH_SIZE);
    for (let i = 0; i < pending.length; i += size) {
      if (purpose === "subset") await setImmediate();
      const batch = pending.slice(i, i + size);
      const evidence = batch.map(row => row.evidence);
      const vectors = await cache.fill(
        batch.map(row => row.key),
        missing => encode(missing.map(j => evidence[j].text), evidence),
        () => validate(evidence),
      );
      // This caller may have waited for another query to fill the same batch.
      validate(evidence);
      batch.forEach((row, j) => { row.semantic = similarity(needle, vectors[j]); });
    }
    return limited ? "batch-limit" : "complete";
  } catch (error) {
    search.signal?.throwIfAborted();
    if (error === deadline.reason && deadline.aborted) return "timeout";
    if (error === failed) return deadline.aborted ? "timeout" : "error";
    throw error;
  }
}

export async function addVectorScores(candidates: Candidate[], search: Search) {
  const rows: Row[] = candidates.map(({ key, evidence }) => ({ key, evidence, semantic: null }));
  await compare(rows, search, "recall");
  let used = false;
  rows.forEach(({ semantic }, i) => {
    if (semantic === null) return;
    used = true;
    if (semantic >= MIN_SIMILARITY) candidates[i].score += semantic;
  });
  return used;
}

// Caller supplies only eligible entries and verifies the query itself on
// every validate call. A subset is never an authoritative list for pruning.
export async function scoreSubset(entries: Entry[], search: SubsetSearch) {
  search.signal?.throwIfAborted();
  search.validate([]);
  const terms = rankByTerms(search.query.trim().toLowerCase(), search.namespace, entries, "subset");
  const rows = terms.map(({ key, evidence, score }) => ({
    key, evidence, lexical: score, semantic: null as number | null,
  }));
  const reason = await compare(rows, search, "subset");
  search.signal?.throwIfAborted();
  search.validate(rows.map(row => row.evidence));
  const total = rows.length;
  const encoded = rows.reduce((n, row) => n + Number(row.semantic !== null), 0);
  return { rows, total, encoded, pending: total - encoded, reason };
}
