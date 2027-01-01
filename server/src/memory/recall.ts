import { collectSources, verifyEvidence, type Query } from "./retrieval/corpus";
import { memoryEncoder } from "./retrieval/model";
import { discardVectors } from "./retrieval/private-vectors";
import { discardTerms, rankByTerms, selectMatches } from "./retrieval/ranking";
import { addVectorScores } from "./retrieval/vector-search";

export { verifyEvidence, type Evidence } from "./retrieval/corpus";

export function discardMemoryIndex() {
  discardTerms();
  discardVectors();
}

export async function recall(input: Query) {
  const { userId } = input.scope;
  const { entries, access, grant, revision } = collectSources(input);
  const encoder = memoryEncoder(userId);
  const namespace = [userId, access, grant, encoder?.descriptor.fingerprint].join("/");
  const query = input.query.trim().toLowerCase();
  const candidates = rankByTerms(query, namespace, entries);
  const usedVector = encoder && candidates.length > 0
    ? await addVectorScores(candidates, {
        userId, namespace, query, encoder, signal: input.signal,
        validate: items => verifyEvidence(input, revision, items),
      })
    : false;

  const matches = selectMatches(candidates);
  verifyEvidence(input, revision, matches);
  // Pi releases the tool signal before dispatching the next generation.
  const check = () => verifyEvidence({ ...input, signal: undefined }, revision, matches);
  return { matches, revision, usedVector, check };
}
