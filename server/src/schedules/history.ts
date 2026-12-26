import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { activeTrajectorySource } from "@/agent/durable-runtime/chat-transport";
import { listDurableApprovals } from "@/agent/durable-runtime/approval-gate";
import { safeCall } from "@/agent/durable-runtime/public-events";
import { getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { badRequest, notFound } from "@/utils/route-errors";
import { scheduleRunStatus } from "./delivery";
import type { ScheduleSource } from "./authority";

export type Row = {
  id: string;
  planId: string;
  version: number;
  title: string | null;
  reminder: string | null;
  scheduledAt: number | null;
  fromAt: number | null;
  recordedAt: number;
  decision: string;
  threadId: string | null;
  runId: string | null;
  status: string;
  event: string | null;
  receipt: string | null;
};

type HistoryRow = Row & {
  seq: number;
  nextAt: number | null;
  createdAt: string | null;
  assistantId: string | null;
  hasThread: number;
  hasMessage: number;
  origin: string | null;
  purpose: string | null;
  path: string | null;
  terminal: string | null;
};

// Never substitute today's definition for an older version. Admitted Runs
// carry their own source. Other historical rows can lack a recoverable source.
const fields = `, o.rowid AS seq, p.next_at AS nextAt, r.created_at AS createdAt,
    r.assistant_message_id AS assistantId, r.terminal_reason AS terminal,
    t.id IS NOT NULL AS hasThread,
    CASE WHEN json_valid(m.metadata) THEN json_extract(m.metadata,'$.agent.runtime')='durable'
      AND json_extract(m.metadata,'$.agent.runId')=r.id ELSE 0 END AS hasMessage,
    CASE WHEN json_valid(r.runtime_input_json) THEN
      CASE WHEN json_type(r.runtime_input_json,'$.scheduleSource')='object'
        THEN json_extract(r.runtime_input_json,'$.scheduleSource') END END AS origin,
    CASE WHEN o.version=p.version THEN json_extract(p.definition,'$.purpose') END AS purpose,
    CASE WHEN o.version=p.version THEN json_extract(p.definition,'$.workspace.relativePath') END AS path`;

const joins = `JOIN schedule_plans p ON p.id=o.plan_id AND p.owner=o.owner
    LEFT JOIN threads t ON t.id=r.thread_id AND t.user_id=r.user_id AND t.status<>'deleted'
    LEFT JOIN messages m ON m.id=r.assistant_message_id AND m.thread_id=t.id AND m.role='assistant'`;

export const select = (overview = false, full = false) => `SELECT o.id, o.plan_id AS planId,o.version,o.title,
    ${overview ? "NULL" : "o.reminder"} AS reminder,
    o.scheduled_at AS scheduledAt,o.from_at AS fromAt,o.recorded_at AS recordedAt,
    o.decision,o.thread_id AS threadId,o.run_id AS runId,
    CASE WHEN o.run_id IS NULL THEN o.decision ELSE COALESCE(${scheduleRunStatus},'blocked') END AS status,
    d.event, d.status AS receipt ${full ? fields : ""}
    FROM ${overview ? "picked CROSS JOIN schedule_occurrences o ON o.rowid=picked.id" : "schedule_occurrences o"}
    LEFT JOIN agent_runs r ON r.id=o.run_id
      AND r.user_id=o.owner AND r.thread_id=o.thread_id
    ${full ? joins : ""}
    LEFT JOIN schedule_deliveries d ON d.rowid=(
      SELECT rowid FROM schedule_deliveries WHERE occurrence_id=o.id ORDER BY rowid DESC LIMIT 1)
    WHERE o.owner=?`;

// Explicitly project public fields. Never spread the private source, approval
// input, original message contents, credentials or internal failure strings.
export function result(row: Row) {
  const { id, planId, version, scheduledAt, fromAt, recordedAt, decision, threadId, runId, status,
    event, receipt, title, reminder } = row;
  return {
    id, planId, version, scheduledAt, fromAt, recordedAt, decision, threadId, runId, status,
    ...(title && { title }),
    ...(reminder && { reminder }),
    ...(event && receipt && { delivery: { event, status: receipt } }),
  };
}

const unavailable = "原定时任务的运行记录不可用。";

type Execution = ReturnType<typeof result> & { reason?: string; approvalId?: string; toolCallId?: string };

// Read only the Host's live driver. Never start or resume a native submission.
export async function resolveExecution(owner: number, row: Row): Promise<Execution> {
  const item = result(row);
  if (!item.runId) return item;
  const run = agentRunRepository.get(item.runId);
  const source = run?.runtimeInput?.scheduleSource;
  if (!run || run.threadId !== item.threadId || run.userId !== owner ||
      source?.owner !== owner || source.planId !== item.planId || source.version !== item.version)
    return { ...item, status: "blocked", reason: unavailable };
  const live = activeTrajectorySource(run);
  if (run.status === "running" && live === undefined)
    return { ...item, status: "needs_recovery", reason: "原运行已中断，请从原线程核对并恢复。" };
  // A parked approval keeps the app Run running. Take both public IDs
  // from the same authenticated native record, without refreshing chat.
  if (live && run.status === "running") {
    const binding = { userId: owner, runId: run.id, threadId: run.threadId };
    const approvals = await listDurableApprovals(live.harness, binding, ROOT_CONVERSATION_ID);
    if (approvals.length === 1) {
      const { identity } = approvals[0];
      return { ...item, status: "waiting_approval", approvalId: identity.approvalId, toolCallId: safeCall(identity.nativeCallId) };
    }
  }
  return item;
}

const reasons: Record<string, string> = {
  source_unread: "本次运行未能读取监测文件，保留变化等待下次检查。",
  source_invalid: "来源或授权已失效，请重新选择并确认。",
  source_failed: "暂时无法读取监测来源，稍后会再次检查。",
  failed: "本次执行失败，请查看原运行。",
  blocked: "原运行受阻，请核对后再继续。",
  expired: "已超过补跑时限，本次未执行。",
  overlap: "上一期仍在进行，本次未重复执行。",
  confirm: "一次性任务错过原定时间，未自动补跑。",
};

async function projectHistory(owner: number, row: HistoryRow) {
  const origin = row.origin ? JSON.parse(row.origin) as ScheduleSource : null;
  const bound = !!origin && origin.owner === owner && origin.planId === row.planId && origin.version === row.version
    && (row.scheduledAt === null || origin.at === row.scheduledAt);
  const threadAvailable = bound && !!row.hasThread;
  const messageAvailable = threadAvailable && !!row.hasMessage;
  const item: Execution = bound && ["running", "waiting_approval"].includes(row.status)
    ? await resolveExecution(owner, row)
    : result(row);
  const status = row.runId && !bound ? "blocked" : item.status;
  const purpose = bound ? origin.purpose : row.purpose;
  const relativePath = bound ? origin.file?.relativePath : row.path;
  const started = bound && row.createdAt ? Date.parse(row.createdAt) : NaN;
  const reason = row.runId && !bound ? unavailable
    : row.runId && !threadAvailable ? "原线程已删除或不可用。"
    : row.runId && !messageAvailable ? "原结果消息已删除或不可用。"
    : row.terminal === "durable_not_admitted" ? "原生运行未受理该请求，已停止自动重试。"
    : item.reason ?? reasons[status];
  return {
    ...item, status, ...(reason && { reason }),
    startedAt: Number.isFinite(started) ? started : null,
    cutoffAt: bound ? origin.at : (row.scheduledAt ?? row.fromAt),
    nextAt: row.nextAt,
    source: purpose ? { purpose, ...(relativePath && { relativePath }) } : null,
    assistantMessageId: bound ? row.assistantId : null,
    approvalId: messageAvailable ? item.approvalId ?? null : null,
    toolCallId: messageAvailable ? item.toolCallId ?? null : null,
    threadAvailable, messageAvailable,
    artifactStatus: status === "completed" ? (messageAvailable ? "available" : "missing") : "none",
  };
}

export async function readScheduleExecution(owner: number, planId: string, occurrenceId: string) {
  const row = getSqlite().prepare(select(false, true) + " AND o.plan_id=? AND o.id=?")
    .get(owner, planId, occurrenceId) as HistoryRow | undefined;
  if (!row) throw notFound("Schedule occurrence not found");
  const item = await projectHistory(owner, row);
  let reportedUsageTokens: number | null = null;
  if (item.threadId && item.runId && item.messageAvailable) {
    const { trajectoryPage } = await import("@/agent/durable-runtime/trajectory-service");
    try {
      const page = await trajectoryPage({ userId: owner, threadId: item.threadId, runId: item.runId }, ROOT_CONVERSATION_ID, 1);
      reportedUsageTokens = page.reportedUsageTokens;
    } catch (error) {
      const failure = error as { statusCode?: number; code?: string };
      if (failure.code !== "TRAJECTORY_UNAVAILABLE" && failure.statusCode !== 404) throw error;
    }
  }
  // No price ledger is attached to a local schedule. Zero is not a quote.
  return { ...item, reportedUsageTokens, cost: null };
}

type Query = { limit: number; cursor?: string; filter: "all" | "pending" | "failed" };
type Anchor = { recorded_at: number; rowid: number };

function anchor(owner: number, plan: string, query: Query) {
  if (!query.cursor) return;
  const value = Buffer.from(query.cursor, "base64url").toString("utf8");
  const prefix = query.filter + ":";
  if (!value.startsWith(prefix) || Buffer.from(value).toString("base64url") !== query.cursor)
    throw badRequest("Invalid schedule history cursor");
  const row = getSqlite().prepare("SELECT recorded_at,rowid FROM schedule_occurrences WHERE owner=? AND plan_id=? AND id=?")
    .get(owner, plan, value.slice(prefix.length)) as Anchor | undefined;
  if (!row) throw badRequest("Invalid schedule history cursor");
  return row;
}

const conditions = {
  all: "1",
  pending: `((o.decision='confirm' AND p.state='active' AND p.version=o.version AND p.next_at IS NULL)
    OR r.status IN ('running','waiting_user','waiting_approval'))`,
  failed: `(o.decision IN ('source_invalid','source_failed','failed','expired')
    OR (o.run_id IS NOT NULL AND (r.id IS NULL OR ${scheduleRunStatus} IN ('failed','blocked','source_unread'))))`,
};

// Stable keyset pagination also handles many triggers committed in the same
// millisecond. The cursor contains only an occurrence ID, scoped on every read.
export async function listScheduleHistory(owner: number, planId: string, query: Query) {
  const db = getSqlite();
  if (!db.prepare("SELECT 1 FROM schedule_plans WHERE owner=? AND id=?").get(owner, planId))
    throw notFound("Schedule not found");
  let before = anchor(owner, planId, query);
  const results: Awaited<ReturnType<typeof projectHistory>>[] = [];
  const size = query.limit + 1;
  while (results.length < size) {
    const bound = before ? " AND (o.recorded_at,o.rowid)<(?,?)" : "";
    const rows = db.prepare(select(false, true) + ` AND o.plan_id=? AND ${conditions[query.filter]}${bound}
      ORDER BY o.recorded_at DESC,o.rowid DESC LIMIT ?`)
      .all(owner, planId, ...(before ? [before.recorded_at, before.rowid] : []), size) as HistoryRow[];
    for (const item of await Promise.all(rows.map(row => projectHistory(owner, row)))) {
      // A running app row is only a candidate until its live approval or
      // interrupted driver has been resolved. Never treat active work as pending.
      if (query.filter !== "pending" || ["waiting_approval", "waiting_user", "needs_recovery", "confirm"].includes(item.status))
        results.push(item);
    }
    if (rows.length < size) break;
    const tail = rows[rows.length - 1];
    before = { recorded_at: tail.recordedAt, rowid: tail.seq };
  }
  const nextCursor = results.length > query.limit
    ? Buffer.from(query.filter + ":" + results[query.limit - 1].id).toString("base64url")
    : null;
  return { results: results.slice(0, query.limit), nextCursor };
}
