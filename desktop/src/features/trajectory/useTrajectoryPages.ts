import { useEffect, useRef, useState } from "react";
import type { TrajectoryBinding, TrajectoryPage, TrajectoryRow } from "@ui-chat-mira/core/trajectory";
import { readPage } from "./api";

type Window = { after: number | undefined; page: TrajectoryPage; through?: number };
type Snapshot = { rows: TrajectoryRow[]; page?: TrajectoryPage; loading: boolean; failed: boolean; hasEarlier: boolean; firstItemIndex: number };
const initial = (start?: number): Snapshot => ({ rows: [], loading: true, failed: false, hasEarlier: (start ?? 0) > 0, firstItemIndex: (start ?? 0) + 1 });
type Action = "refresh" | "next" | "earlier";

/** One serial cursor reader per conversation. The visible list is a projection,
 * not an execution ledger. Native creation order and cursor gaps are retained. */
export function useTrajectoryPages(
  run: TrajectoryBinding, conversationId: number, start: number | undefined,
  ready: boolean, revision: number, active: boolean,
) {
  const [snapshot, setSnapshot] = useState(() => initial(start));
  const request = useRef<(action: Action) => void>(() => {});
  const activeRef = useRef(active);
  activeRef.current = active;
  const { threadId, runId, assistantMessageId } = run;
  useEffect(() => {
    const controller = new AbortController();
    const binding = { ...run };
    let windows: Window[] = [];
    let earlier = (start ?? 0) > 0;
    let firstItemIndex = (start ?? 0) + 1;
    let busy = false;
    let failed = false;
    let pendingRefresh = false;
    let pendingNext: number | undefined;
    let inFlightNext: number | undefined;
    let pendingEarlier = false;
    let readingEarlier = false;
    const rowsFor = (items: Window[]) => {
      const unique = new Map<string, TrajectoryRow>();
      items.forEach(({page}) => page.rows.forEach(row => unique.set(row.id, row)));
      return [...unique.values()].sort((a,b) => a.order - b.order);
    };
    const publish = (loading: boolean) => {
      if (!controller.signal.aborted) setSnapshot({
        rows: rowsFor(windows), page: windows.at(-1)?.page, loading, failed, hasEarlier: earlier, firstItemIndex,
      });
    };
    const fetchWindow = async (after: number | undefined, through?: number): Promise<Window> => {
      const page = await readPage(binding, conversationId, after, controller.signal);
      if (controller.signal.aborted) throw new Error("Trajectory reader closed");
      return { after, through, page: through === undefined ? page : { ...page, rows: page.rows.filter(row => row.order <= through) } };
    };
    // Filtered native bookkeeping pages can contain no visible row.
    const append = async (after: number | undefined) => {
      let cursor = after;
      do {
        const window = await fetchWindow(cursor);
        windows.push(window);
        cursor = window.page.nextAfter;
        if (window.page.rows.length) break;
      } while (cursor !== undefined);
    };
    const drain = async () => {
      if (busy || controller.signal.aborted) return;
      busy = true;
      failed = false;
      publish(true);
      try {
        if (!windows.length) {
          pendingRefresh = false;
          await append(start);
        } else if (pendingRefresh) {
          pendingRefresh = false;
          // Previously loaded native windows may contain a task that has since
          // settled. Refresh them, without discarding the user's scroll anchor.
          const refreshed: Window[] = [];
          for (const [index, window] of windows.entries()) {
            // Committed model/receipt entries and ended native tasks are
            // stable. While live, revisit unsettled windows and the tail.
            const unsettled = window.page.rows.some(row =>
              (row.kind === "generation" || row.kind === "tool" || row.kind === "child") && row.endedAt === undefined);
            refreshed.push(!activeRef.current || index === windows.length - 1 || unsettled
              ? await fetchWindow(window.after, window.through) : window);
          }
          windows = refreshed;
          if (!rowsFor(windows).length && windows.at(-1)?.page.nextAfter !== undefined)
            await append(windows.at(-1)!.page.nextAfter);
        } else if (pendingEarlier && earlier) {
          pendingEarlier = false;
          readingEarlier = true;
          const prefix: Window[] = [];
          let cursor: number | undefined;
          do {
            const window = await fetchWindow(cursor, start);
            // The target window was opened with its exact native ID. Bridge
            // the prefix without inserting the overlapping rows a second time.
            prefix.push(window);
            cursor = window.page.nextAfter;
          } while (cursor !== undefined && cursor < start!);
          const oldFirst = rowsFor(windows)[0]?.id;
          const merged = [...prefix, ...windows];
          const inserted = rowsFor(merged).findIndex(row => row.id === oldFirst);
          if (inserted > 0) firstItemIndex -= inserted;
          windows = merged;
          earlier = false;
          readingEarlier = false;
        } else if (pendingNext !== undefined) {
          const cursor = windows.at(-1)?.page.nextAfter;
          pendingNext = undefined;
          if (cursor !== undefined) {
            inFlightNext = cursor;
            try { await append(cursor); }
            finally { inFlightNext = undefined; }
          }
        }
      } catch {
        if (!controller.signal.aborted) {
          failed = true;
          readingEarlier = false;
          pendingRefresh = pendingEarlier = false;
          pendingNext = undefined;
        }
      } finally {
        busy = false;
        publish(false);
        if (!failed && (pendingRefresh || pendingNext !== undefined || (pendingEarlier && earlier))) void drain();
      }
    };
    request.current = action => {
      if (controller.signal.aborted) return;
      if (action === "refresh") pendingRefresh = true;
      if (action === "next") {
        const cursor = windows.at(-1)?.page.nextAfter;
        if (cursor !== undefined && cursor !== inFlightNext) pendingNext = cursor;
      }
      if (action === "earlier" && earlier && !readingEarlier) pendingEarlier = true;
      if (!busy && (pendingRefresh || pendingNext !== undefined || pendingEarlier)) void drain();
    };
    return () => { controller.abort(); request.current = () => {}; };
  }, [threadId, runId, assistantMessageId, conversationId, start]);
  useEffect(() => { if (ready) request.current("refresh"); }, [ready, revision, threadId, runId, assistantMessageId, conversationId, start]); // coalesce invalidation with the active read
  return { ...snapshot, next: () => request.current("next"), earlier: () => request.current("earlier") };
}
