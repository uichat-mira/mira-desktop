import type { ChatRuntime } from "@/shared/uchat/core";
import { getThreads, type Thread } from "@/shared/api/thread";

const READ_INTERVAL_MS = 1000;
const OBSERVATION_WINDOW_MS = 30_000;
const SUMMARY_REQUEST_TIMEOUT_MS = 5000;
const isUntitled = (title: string) => !title.trim() || title.trim() === "新对话";

/** Observe only metadata for newly sent first turns. Never reconcile streaming
 * message parts, or keep a background poll for existing conversations. */
export function observeFirstTurnTitles(
  runtime: Pick<ChatRuntime, "getThread" | "store" | "hasLocalRun">,
  load: (signal: AbortSignal) => Promise<Pick<Thread, "id" | "title">[]> = (signal: AbortSignal) => getThreads(undefined, { signal, timeout: SUMMARY_REQUEST_TIMEOUT_MS }),
) {
  const pending = new Map<string, { messageId: string; deadline: number }>();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  const isCurrent = (id: string, messageId: string) => {
    const thread = runtime.getThread(id);
    return thread && isUntitled(thread.title) &&
      thread.messages.find(message => message.role === "user")?.id === messageId;
  };
  const prune = () => {
    for (const [id, item] of pending) {
      if (Date.now() >= item.deadline || !isCurrent(id, item.messageId)) pending.delete(id);
    }
  };
  const schedule = () => {
    if (controller.signal.aborted || busy || timer !== undefined || !pending.size) return;
    timer = setTimeout(() => {
      timer = undefined;
      void read();
    }, READ_INTERVAL_MS);
  };
  const read = async () => {
    prune();
    if (controller.signal.aborted || !pending.size) return;
    busy = true;
    try {
      const summaries = await load(controller.signal);
      if (controller.signal.aborted) return;
      // A slow response may arrive after the observation window expires.
      prune();
      for (const summary of summaries) {
        const item = pending.get(summary.id);
        if (!item || isUntitled(summary.title) || !isCurrent(summary.id, item.messageId)) continue;
        const current = runtime.getThread(summary.id)!;
        pending.delete(summary.id);
        runtime.store.getState().upsertThread({ ...current, title: summary.title });
      }
    } catch {
      // A metadata read failure is not a chat failure. The bounded reader
      // can try again, and ordinary history refresh remains authoritative.
    } finally {
      busy = false;
      prune();
      schedule();
    }
  };
  const unsubscribe = runtime.store.subscribe((state, previous) => {
    if (state.threads === previous.threads) return;
    prune();
    // A stream delta replaces a thread in place. Only look up another index
    // when the sidebar was reordered, and never admit a loaded history page.
    let previousById: Map<string, (typeof state.threads)[number]> | undefined;
    for (let index = 0; index < state.threads.length; index++) {
      const thread = state.threads[index];
      const atIndex = previous.threads[index];
      if (atIndex === thread || thread.metadata?.temporary || thread.history?.olderCount || !isUntitled(thread.title) || pending.has(thread.id)) continue;
      if (atIndex?.id !== thread.id && !previousById) {
        previousById = new Map(previous.threads.map(item => [item.id, item]));
      }
      const prior = previousById ? previousById.get(thread.id) : atIndex;
      // Streaming updates replace assistant parts, not the first-turn
      // admission. Do not rescan history on every delta.
      if (prior === thread || prior?.messages.length === thread.messages.length) continue;
      if (!runtime.hasLocalRun(thread.id) || prior?.messages.some(message => message.role === "user")) continue;
      const first = thread.messages.find(message => message.role === "user");
      if (first) pending.set(thread.id, { messageId: first.id, deadline: Date.now() + OBSERVATION_WINDOW_MS });
    }
    if (!pending.size && timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    schedule();
  });
  return () => {
    unsubscribe();
    controller.abort();
    if (timer !== undefined) clearTimeout(timer);
    pending.clear();
  };
}
