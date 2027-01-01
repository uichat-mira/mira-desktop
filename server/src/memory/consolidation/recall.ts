import { locate } from "../chat-action";
import { resolveSources } from "../learning/evidence";
import { recordEntries, type Evidence } from "../retrieval/corpus";
import { memoryEncoder } from "../retrieval/model";
import { memoryService } from "../runtime";
import { MemoryChangeError } from "../types";
import { authorizeConsolidation, type ConsolidationBatch } from "./authority";
import { findCandidates } from "./candidates";

function conflict(): never {
  throw new MemoryChangeError("conflict");
}

// Host-only boundary. Supply a registered id, never caller-provided text,
// a provider or a list of candidate messages.
export async function recallForObservation(batch: ConsolidationBatch, id: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  authorizeConsolidation(batch.owner, batch);
  const view = memoryService.projectionState(batch.owner);
  const sources = resolveSources(batch, view);
  const messages: Evidence[] = sources.map(row => ({
    id: row.userMessageId,
    version: row.revision,
    date: new Date(row.occurredAt).toISOString(),
    text: row.text,
    period: "message",
    source: { type: "conversation", threadId: row.threadId, userMessageId: row.userMessageId },
  }));
  const query = messages.find(item => item.id === id);
  if (!query) conflict();
  const facts = recordEntries(batch.owner, view, false).map(entry => entry.evidence);
  const records = new Map(view.current.map(record => [record.id, record]));
  const expiry = view.current.reduce((next, row) =>
    row.expiresAt ? Math.min(next, Date.parse(row.expiresAt)) : next, Infinity);

  // The batch proof covers every fact revision and new observation. Source
  // messages can still disappear independently. Recheck the actual outbound
  // subset before each send, then the complete comparison before delivery.
  return findCandidates({
    batch, query, entries: [...facts, ...messages], encoder: memoryEncoder(batch.owner), signal,
    validate(items) {
      authorizeConsolidation(batch.owner, batch);
      if (Date.now() >= expiry) conflict();
      const ids: string[] = [];
      for (const item of items) {
        if (item.period === "message") {
          ids.push(item.id);
        } else if (item.source.type === "conversation") {
          const live = locate({ userId: batch.owner }, records.get(item.id)!);
          if (live?.type !== "conversation" || live.threadId !== item.source.threadId ||
              live.userMessageId !== item.source.userMessageId) conflict();
        }
      }
      if (resolveSources(batch, view, ids).length !== ids.length) conflict();
    },
  });
}
