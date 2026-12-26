import { getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { activeTrajectorySource, readDurableChatRun } from "@/agent/durable-runtime/chat-transport";
import { notFound } from "@/utils/route-errors";

// Read the bound Run, never the newest turn of its thread. Observing an
// interrupted driver must not acquire the native lock or resubmit the chat.
export async function readScheduleExecution(owner: number, planId: string, occurrenceId: string) {
  const item = getSqlite()
    .prepare(
      `SELECT id,version,scheduled_at AS scheduledAt,from_at AS fromAt,
    recorded_at AS recordedAt,decision,thread_id AS threadId,run_id AS runId
    FROM schedule_occurrences WHERE owner=? AND plan_id=? AND id=?`,
    )
    .get(owner, planId, occurrenceId) as
    | {
        id: string;
        version: number;
        scheduledAt: number | null;
        fromAt: number;
        recordedAt: number;
        decision: string;
        threadId: string | null;
        runId: string | null;
      }
    | undefined;
  if (!item) throw notFound("Schedule occurrence not found");
  if (!item.runId) return { ...item, status: item.decision };
  const run = agentRunRepository.get(item.runId);
  const source = run?.runtimeInput?.scheduleSource;
  if (
    !run ||
    run.threadId !== item.threadId ||
    run.userId !== owner ||
    source?.planId !== planId ||
    source.version !== item.version
  )
    return { ...item, status: "blocked", reason: "原定时任务的运行记录不可用。" };
  if (run.status === "running" && activeTrajectorySource(run) === undefined)
    return { ...item, status: "needs_recovery", reason: "原运行已中断，请从原线程核对并恢复。" };
  const current = await readDurableChatRun(run, owner);
  if (current.terminalReason === "durable_not_admitted")
    return { ...item, status: current.status, reason: "原生运行未受理该请求，已停止自动重试。" };
  return { ...item, status: current.status };
}
