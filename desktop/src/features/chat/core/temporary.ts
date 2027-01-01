import type { ChatRuntime } from "@/shared/uchat/core";

// The return address is per authenticated runtime, never part of a prompt,
// persisted thread, browser route or account recovery record.
const origins = new WeakMap<ChatRuntime, string | null>();

export async function startTemporaryChat(runtime: ChatRuntime) {
  const original = runtime.getState().activeThreadId;
  if (original && runtime.getThread(original)?.metadata?.temporary) return;
  if (runtime.isThreadBusy(null)) return;
  origins.set(runtime, original);
  await runtime.ensureThread(null, { metadata: { temporary: true } });
}

export function exitTemporaryChat(runtime: ChatRuntime) {
  const id = runtime.getState().activeThreadId;
  if (!id || !runtime.getThread(id)?.metadata?.temporary) return;
  const previous = origins.get(runtime);
  if (previous && runtime.getThread(previous)) return runtime.selectThread(previous);
  runtime.enterWelcomeState();
}

// Switching directly to another conversation also ends the temporary session.
// A late event remains scoped to its own thread until the driver has settled.
export function observeTemporaryChats(runtime: ChatRuntime) {
  const retiring = new Set<string>();
  return runtime.store.subscribe((state, previous) => {
    const id = previous.activeThreadId;
    if (
      id &&
      id !== state.activeThreadId &&
      previous.threads.some((t) => t.id === id && t.metadata?.temporary)
    ) {
      origins.delete(runtime);
      retiring.add(id);
      runtime.cancelSend(id);
    }
    for (const old of retiring) {
      if (runtime.isThreadBusy(old)) continue;
      retiring.delete(old);
      if (!runtime.getThread(old)) continue;
      void runtime.archiveThread(old).catch((error) => {
        // The immutable host marker still excludes this thread from lists.
        console.warn("Could not archive temporary thread", error);
      });
    }
  });
}
