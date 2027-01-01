import { useCallback, useEffect, useRef, useState } from "react";
import { get } from "@/shared/lib/request";
import type { ScheduleTarget } from "@/shared/platform/desktopRuntime";
import type { Purpose, ScheduleResult } from "./api";

export type RunRecord = ScheduleResult & {
  fromAt?: number;
  startedAt?: number | null;
  cutoffAt?: number | null;
  nextAt?: number | null;
  source?: { purpose: Purpose; relativePath?: string } | null;
  assistantMessageId?: string | null;
  approvalId?: string | null;
  toolCallId?: string | null;
  threadAvailable?: boolean;
  messageAvailable?: boolean;
  artifactStatus?: "available" | "missing" | "none";
  reportedUsageTokens?: number | null;
  cost?: number | null;
};
export type Filter = "all" | "pending" | "failed";
type Page = { results: RunRecord[]; nextCursor?: string | null };
const path = (planId: string) => "/schedules/" + encodeURIComponent(planId) + "/occurrences";

export async function readOccurrence(target: ScheduleTarget, signal: AbortSignal) {
  const item = await get<RunRecord>(path(target.planId) + "/" + encodeURIComponent(target.occurrenceId), {
    signal,
  });
  if (item.planId !== target.planId || item.id !== target.occurrenceId)
    throw Error("Mismatched schedule result");
  return item;
}

async function load(
  planId: string | undefined,
  target: ScheduleTarget | undefined,
  filter: Filter,
  signal: AbortSignal,
  cursor?: string,
  limit = 30,
): Promise<Page> {
  if (target) return { results: [await readOccurrence(target, signal)] };
  if (!planId) return get<Page>("/schedules/results", { signal });
  const page = await get<Page>(path(planId), { signal, params: { filter, limit, cursor } });
  if (page.results.some((item) => item.planId !== planId)) throw Error("Mismatched schedule history");
  return page;
}

// A page is owned by the visible list. Changing the filter, plan, notification
// target or account disposes the owner, including any in-flight page request.
export function useScheduleHistory(
  planId: string | undefined,
  target: ScheduleTarget | undefined,
  filter: Filter,
  limit = 30,
) {
  const [page, setPage] = useState<Page>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const request = useCallback(
    (cursor?: string) => {
      if (active.current) return;
      const controller = new AbortController();
      active.current = controller;
      setFailed(false);
      setBusy(true);
      void load(planId, target, filter, controller.signal, cursor, limit)
        .then(
          (next) => {
            if (controller.signal.aborted) return;
            setPage((previous) =>
              cursor && previous ? { ...next, results: [...previous.results, ...next.results] } : next,
            );
          },
          () => {
            if (!controller.signal.aborted) setFailed(true);
          },
        )
        .finally(() => {
          if (active.current === controller) {
            active.current = null;
            setBusy(false);
          }
        });
    },
    [planId, target, filter, limit],
  );
  useEffect(() => {
    request();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [request]);
  return { page, failed, busy, more: () => request(page?.nextCursor ?? undefined) };
}
