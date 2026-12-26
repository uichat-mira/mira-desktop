import { useCallback, useEffect, useRef } from "react";

// Readers own error presentation and must ignore results after their signal is aborted.
// A manual refresh supersedes the current read and resets the polling interval.
export function useVisiblePolling(
  read: (signal: AbortSignal) => Promise<void>,
  intervalMs: number | null,
  immediate = true,
) {
  const refresh = useRef<(() => Promise<void>) | undefined>(undefined);

  useEffect(() => {
    if (intervalMs === null) return;
    let request: AbortController | undefined;
    let timer: number | undefined;

    const stop = () => {
      window.clearTimeout(timer);
      request?.abort();
    };
    const run = async () => {
      stop();
      if (document.hidden) return;
      const current = new AbortController();
      request = current;
      try {
        await read(current.signal);
      } finally {
        if (!current.signal.aborted) {
          request = undefined;
          timer = window.setTimeout(run, intervalMs);
        }
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) stop();
      else void run();
    };

    refresh.current = run;
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (immediate) void run();
    else if (!document.hidden) timer = window.setTimeout(run, intervalMs);
    return () => {
      refresh.current = undefined;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stop();
    };
  }, [read, intervalMs, immediate]);

  return useCallback(async () => { await refresh.current?.(); }, []);
}
