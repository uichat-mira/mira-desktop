import { useEffect, useState, useRef } from "react";
import type { TrajectoryRun } from "@ui-chat-mira/core/trajectory";
import { observe } from "./api";

// Commit signals invalidate the native cursor reader, not individual rows. Limit live
// refreshes to two per second so observation does not compete with fast tools.
const LIVE_REFRESH_MS = 500;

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

export function useTrajectoryObservation(run: Pick<TrajectoryRun,"threadId"|"runId"|"assistantMessageId"|"status">, attempt: number) {
  // Host uses the same normal closure for history and a Run whose native
  // driver has not finished admission. Only the Run lifecycle distinguishes
  // those cases; a ready frame alone does not prove an observer is attached.
  const active = ["queued", "running", "waiting_approval", "waiting_user"].includes(run.status);
  const [state, setState] = useState({ attempt, ready: false, revision: 0, disconnected: false });
  const { threadId, runId, assistantMessageId } = run;
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retries = 0;
    const update = (disconnected = false) => {
      if (!controller.signal.aborted) setState(previous => ({ attempt, ready: true, revision: previous.revision + 1, disconnected }));
    };
    const flush = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
    const reconnect = () => {
      if (controller.signal.aborted) return;
      flush();
      update(true);
      if (retries < 3) retryTimer = setTimeout(connect, 1000 * 2 ** retries++);
    };
    const connect = () => {
      void observe({ threadId, runId, assistantMessageId }, controller.signal, event => {
        if (controller.signal.aborted) return;
        if (event.kind === "changed") {
          retries = 0;
          if (timer === undefined) timer = setTimeout(() => { timer = undefined; update(); }, LIVE_REFRESH_MS);
        } else if (event.kind === "ready") {
          flush();
          update();
        }
      }).then(() => {
        if (controller.signal.aborted) return;
        // A normal EOF on an active Run is not a terminal execution fact.
        // Refresh and retry the observation, never the execution.
        if (active) reconnect();
        else { flush(); update(); }
      }, reconnect);
    };
    connect();
    return () => {
      controller.abort();
      flush();
      if (retryTimer !== undefined) clearTimeout(retryTimer);
    };
  }, [threadId, runId, assistantMessageId, attempt, active]);
  return state.attempt === attempt ? state : { ...state, ready: false, disconnected: false };
}
