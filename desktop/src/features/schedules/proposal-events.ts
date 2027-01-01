// A public activity is a locator only. The server resolves the actual proposal.
export type ProposalTarget = { threadId: string; runId: string; taskId: number; callId: string };
type Listener = (target: ProposalTarget) => void;
const listeners = new Set<Listener>();
export function openScheduleProposal(target: ProposalTarget) {
  for (const listener of listeners) listener(target);
}
export function onScheduleProposal(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
