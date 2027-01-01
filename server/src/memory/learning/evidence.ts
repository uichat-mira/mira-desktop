import { authorizeConsolidation, type ConsolidationBatch } from "../consolidation/authority";
import type { MemoryProjectionState } from "../types";
import { memoryService } from "../runtime";
import { preferenceParticipants } from "../preference-participants";
import { evidenceSupport, readObservation } from "./source";

// Rehydrate only the references collected under this grant. A run id alone
// is not proof of current ownership, original text, or continued eligibility.
export function collectObservations(batch: ConsolidationBatch) {
  const { owner } = authorizeConsolidation(batch.owner, batch);
  const view = memoryService.projectionState(owner);
  const sources = resolveSources(batch, view);
  return { sources, support: evidenceSupport(sources) };
}

// The caller has verified that the batch still owns this projection.
export function resolveSources(
  { owner, epoch }: ConsolidationBatch, view: MemoryProjectionState, ids?: string[],
) {
  const participants = preferenceParticipants(owner);
  return memoryService.observations(owner, epoch, ids).flatMap(ref => {
    const live = readObservation(ref.runId, epoch, ref.binding, owner, view, participants);
    if (!live || live.threadId !== ref.threadId || live.userMessageId !== ref.userMessageId ||
        live.assistantMessageId !== ref.assistantMessageId || live.revision !== ref.revision ||
        live.occurredAt !== ref.occurredAt || live.fragment.start !== ref.start || live.fragment.end !== ref.end)
      return [];
    return [{ ...ref, text: live.text }];
  });
}
