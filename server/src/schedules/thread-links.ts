import type { FastifyRequest } from "fastify";
import { getSqlite } from "@/db";
import { localScheduleUser } from "./local-owner";

// Attach only the Host's original admission, never caller-provided metadata.
// This is one indexed lookup over the visible IDs, independent of history size.
export function linkScheduleThreads<T extends { id: string }>(request: FastifyRequest, threads: T[]) {
  if (!threads.length) return threads;
  const owner = localScheduleUser(request);
  if (owner === undefined) return threads;
  const db = getSqlite();
  // Thread-only hosts do not initialize the desktop scheduling store.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schedule_occurrences'").get())
    return threads;
  const pairs = db.prepare(`SELECT o.thread_id, o.plan_id FROM json_each(?) ids
    CROSS JOIN schedule_occurrences o ON o.thread_id=ids.value
    WHERE o.owner=? AND o.run_id IS NOT NULL AND o.decision='admitted'`)
    .all(JSON.stringify(threads.map(thread => thread.id)), owner) as { thread_id: string; plan_id: string }[];
  const plans = new Map(pairs.map(row => [row.thread_id, row.plan_id]));
  return threads.map(thread => {
    const schedulePlanId = plans.get(thread.id);
    return schedulePlanId ? { ...thread, schedulePlanId } : thread;
  });
}
