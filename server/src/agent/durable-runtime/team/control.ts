import type { TeamControl, TeamReport } from "@ui-chat-mira/core";
import { badRequest, createRouteError } from "@/utils/route-errors";
import type { TeamWork } from "./store";

export function isRunning(report: TeamReport) {
  return (
    report.phase === "queued" ||
    report.phase === "running" ||
    report.phase === "summarizing"
  );
}

export function staleTeam() {
  return createRouteError({
    statusCode: 409,
    code: "TEAM_CHANGED",
    message: "团队状态已更新，请查看当前任务。",
  });
}

// Called under the report transaction. A new revision fences all in-flight
// work before the host asks Pi / the CLI to abort the previous attempt.
export function transition(work: TeamWork, action: TeamControl) {
  const { report } = work;
  const revision = report.revision ?? 0;
  if (revision !== action.revision) throw staleTeam();
  if (action.action === "stop") {
    if (!isRunning(report)) throw staleTeam();
    for (const m of report.members) {
      if (m.state !== "running" && m.state !== "queued") continue;
      if (m.state === "running" && m.executor === "opencode")
        m.issue = "unconfirmed";
      m.state = "stopped";
      m.endedAt = Date.now();
    }
    report.phase = "stopped";
    report.revision = revision + 1;
    return;
  }
  if (action.action === "resume") {
    if (report.phase !== "stopped") throw staleTeam();
    for (const m of report.members) {
      if (m.state !== "stopped") continue;
      if (m.issue === "unconfirmed") {
        m.state = "failed";
        continue;
      }
      m.state = "queued";
      delete m.startedAt;
      delete m.endedAt;
    }
  } else if (action.action === "reply") {
    if (report.phase !== "needs_input" && report.phase !== "partial")
      throw staleTeam();
    const m = report.members.find((row) => row.id === action.memberId);
    if (!m || m.state !== "needs_input" || m.executor === "opencode")
      throw staleTeam();
    const text = action.text?.trim();
    if (!text || text.length > 4000)
      throw badRequest("请补充 1 至 4000 个字符。");
    m.state = "queued";
    m.followUp = text;
    delete m.text;
    delete m.startedAt;
    delete m.endedAt;
  } else if (action.action !== "retry" || !report.retryable) {
    throw staleTeam();
  }
  if (report.body && report.deliveredAfter) {
    (report.history ??= []).push({
      revision,
      body: report.body,
      phase: report.phase,
      deliveredAfter: report.deliveredAfter,
    });
  }
  delete report.body;
  delete report.retryable;
  delete report.deliveredAfter;
  report.phase = "queued";
  report.revision = revision + 1;
  work.resumedAt = Date.now();
}
