import { getSqlite } from "@/db";
import type { Plan } from "@/db/repositories/schedule.repository";
import { boundedPreview } from "@/services/workspace-files.service";
import { assertScheduleAdmission, prepareScheduleSource, fileDigest, type ScheduleSource } from "./authority";

export type Observation = {
  source: ScheduleSource;
  workspaceRoot: string;
  digest: string;
};

// Admission order, not the order of callbacks, orders successful versions.
// A read alone is not success. The original bound Run must also have completed.
export function monitorCursor(owner: number, planId: string) {
  return getSqlite()
    .prepare(
      `SELECT o.fingerprint FROM schedule_occurrences o
    JOIN schedule_plans p ON p.owner=o.owner AND p.id=o.plan_id AND p.scope_revision=o.source_revision
    LEFT JOIN agent_runs r ON r.user_id=o.owner AND r.thread_id=o.thread_id AND r.id=o.run_id
    WHERE o.owner=? AND o.plan_id=? AND o.fingerprint IS NOT NULL
      AND (o.decision='baseline' OR (r.status='completed' AND o.source_read=1))
    ORDER BY o.rowid DESC LIMIT 1`,
    )
    .pluck()
    .get(owner, planId) as string | undefined;
}

// Bounded local comparison only. The scheduled model still has to request
// the original read tool and pass its live disclosure and approval checks.
export async function inspectMonitor(
  plan: Plan,
  at: number,
): Promise<Observation | "source_invalid" | "source_failed"> {
  try {
    const { source, workspaceRoot, target } = await prepareScheduleSource(plan, at);
    if (!target || !workspaceRoot) return "source_invalid";
    const preview = await boundedPreview(target);
    if (preview.kind !== "text") return "source_failed";
    assertScheduleAdmission(source, workspaceRoot);
    return { source, workspaceRoot, digest: fileDigest(preview.text) };
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    return status === 403 || status === 404 || status === 400 ? "source_invalid" : "source_failed";
  }
}
