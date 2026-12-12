import { useEffect, useState, useRef } from "react";
import type { TrajectoryBinding } from "@ui-chat-mira/core/trajectory";
import { observe } from "./api";

type ReadState<T> = { data?: T; loading: boolean; failed: boolean };

/** One in-flight read per view. Revisions coalesce; changing identity aborts
 * immediately and cannot paint a stale response, even if transport ignores abort. */
export function useRead<T>(key: string, revision: string | number, load: (signal: AbortSignal) => Promise<T>, enabled = true): ReadState<T> {
  const [state, setState] = useState<ReadState<T> & { key: string }>({ key, loading: enabled, failed: false });
  const latest = useRef({ key, revision, load });
  latest.current = { key, revision, load };
  const request = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let busy = false;
    let completedRevision: string | number | undefined;
    const refresh = async () => {
      if (busy || controller.signal.aborted || latest.current.key !== key || completedRevision === latest.current.revision) return;
      busy = true;
      const requestedRevision = latest.current.revision;
      setState(previous => ({ key, data: previous.key === key ? previous.data : undefined, loading: true, failed: false }));
      try {
        const data = await latest.current.load(controller.signal);
        if (!controller.signal.aborted) setState({ key, data, loading: false, failed: false });
      } catch {
        if (!controller.signal.aborted) setState({ key, loading: false, failed: true });
      } finally {
        busy = false;
        completedRevision = requestedRevision;
        if (!controller.signal.aborted && completedRevision !== latest.current.revision) void refresh();
      }
    };
    request.current = () => void refresh();
    void refresh();
    return () => { controller.abort(); request.current = null; };
  }, [key, enabled]);
  useEffect(() => { request.current?.(); }, [revision]);
  return enabled && state.key === key ? state : { loading: enabled, failed: false };
}

export function useTrajectoryObservation(binding: TrajectoryBinding, attempt: number) {
  const [state, setState] = useState({ attempt, ready: false, revision: 0, disconnected: false });
  const { threadId, runId, assistantMessageId } = binding;
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const update = (disconnected = false) => {
      if (!controller.signal.aborted) setState(previous => ({ attempt, ready: true, revision: previous.revision + 1, disconnected }));
    };
    const flush = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
    const connect = () => {
      void observe({ threadId, runId, assistantMessageId }, controller.signal, event => {
        if (controller.signal.aborted) return;
        if (event.kind === "changed") {
          if (timer === undefined) timer = setTimeout(() => { timer = undefined; update(); }, 200);
        } else { flush(); update(); }
      }).catch(() => {
        if (controller.signal.aborted) return;
        flush();
        update(true);
        // Bounded retries only for an unexpected disconnect, not a normal
        // history closure. Never keep a hidden surface connected.
        if (retries < 3) retryTimer = setTimeout(connect, 1000 * 2 ** retries++);
      });
    };
    connect();
    return () => {
      controller.abort();
      flush();
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [threadId, runId, assistantMessageId, attempt]);
  return state.attempt === attempt ? state : { ...state, ready: false, disconnected: false };
}
