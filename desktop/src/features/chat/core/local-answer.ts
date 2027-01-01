// Live display only. Do not put these deltas in ChatMessage, its metadata,
// the public event reducer or the history sent with a future request.
const drafts = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

export function updateLocalAnswer(runId: string, delta: string | null) {
  if (delta === null) drafts.delete(runId);
  else drafts.set(runId, (drafts.get(runId) ?? "") + delta);
  listeners.get(runId)?.forEach(notify => notify());
}

export function subscribeLocalAnswer(runId: string, render: (text: string) => void) {
  const subscribers = listeners.get(runId) ?? new Set();
  const notify = () => render(drafts.get(runId) ?? "");
  listeners.set(runId, subscribers);
  subscribers.add(notify);
  notify();
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) listeners.delete(runId);
  };
}
