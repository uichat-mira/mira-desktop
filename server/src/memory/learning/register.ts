import { memoryService } from "../runtime";
import { validObservationTicket, type ObservationTicket } from "./admission";
import { readObservation } from "./source";

// Resolve after joining the same queue as settings changes and fact writes.
// A failed transaction propagates, leaving the Run marker for recovery.
export async function registerObservation(owner: number, runId: string, ticket: ObservationTicket) {
  await memoryService.registerObservation(owner, () => {
    if (!validObservationTicket(owner, ticket)) return;
    const { epoch, binding, timeZone } = ticket;
    const source = readObservation(runId, epoch, binding, owner);
    if (!source) return;
    const { userMessageId, threadId, assistantMessageId, revision, fragment, occurredAt } = source;
    return {
      runId, userMessageId, threadId, assistantMessageId, epoch, binding,
      revision, start: fragment.start, end: fragment.end, occurredAt, timeZone,
    };
  });
}
