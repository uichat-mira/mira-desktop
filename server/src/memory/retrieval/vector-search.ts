import type { EmbeddingProvider } from "@ui-chat-mira/vector";
import { MemoryChangeError } from "../types";
import type { Evidence } from "./corpus";
import { privateVectors } from "./private-vectors";
import type { Candidate } from "./ranking";

const MAX_NEW_FRAGMENTS = 128;
const BATCH_SIZE = 16;
const SEARCH_TIMEOUT_MS = 5_000;
const MIN_SIMILARITY = 0.52;

type Search = {
  userId: number;
  namespace: string;
  query: string;
  encoder: EmbeddingProvider;
  signal?: AbortSignal;
  validate: (items: Evidence[]) => void;
};

// Both providers return normalized vectors. This threshold belongs to
// personal recall, not to the shared encoder or knowledge search.
function similarity(query: Float32Array, vector: Float32Array) {
  let sum = 0;
  for (let j = 0; j < query.length; j++) sum += query[j] * vector[j];
  return sum >= MIN_SIMILARITY ? sum : 0;
}

async function scoreBatch(
  batch: Candidate[],
  cache: ReturnType<typeof privateVectors>,
  search: Search,
  signal: AbortSignal,
  needle: Float32Array,
) {
  const evidence = batch.map(row => row.evidence);
  const validate = () => {
    signal.throwIfAborted();
    search.validate(evidence);
  };
  const vectors = await cache.fill(batch.map(row => row.key), async missing => {
    validate();
    const fresh = await search.encoder.embed(missing.map(j => evidence[j].text), signal);
    validate();
    return fresh;
  });
  // This caller may have waited for another query to finish the same batch.
  validate();
  batch.forEach((row, j) => { row.score += similarity(needle, vectors[j]); });
}

export async function addVectorScores(candidates: Candidate[], search: Search) {
  const { encoder, userId, namespace, query } = search;
  const deadline = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const signal = search.signal ? AbortSignal.any([deadline, search.signal]) : deadline;
  let usedVector = false;
  try {
    const [needle] = await encoder.embed([query], signal);
    search.validate([]);
    const cache = privateVectors(userId, namespace);
    cache.prune(candidates);

    const pending: Candidate[] = [];
    for (const row of candidates) {
      const vector = cache.get(row.key);
      if (vector) {
        row.score += similarity(needle, vector);
        usedVector = true;
      } else if (pending.length < MAX_NEW_FRAGMENTS) {
        pending.push(row);
      }
    }
    // Keep each batch within one provider request so every send is revalidated.
    const size = Math.min(encoder.maxBatchSize ?? BATCH_SIZE, BATCH_SIZE);
    for (let i = 0; i < pending.length; i += size) {
      await scoreBatch(pending.slice(i, i + size), cache, search, signal, needle);
      usedVector = true;
    }
  } catch (error) {
    search.signal?.throwIfAborted();
    if (error instanceof MemoryChangeError) throw error;
    // Unavailable or timed-out inference preserves literal and already scored hits.
  }
  return usedVector;
}
