import type { TeamControl } from "@ui-chat-mira/core";
import path from "node:path";
import { getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadRepository } from "@/db/repositories/thread.repository";
import { readRoleGrant } from "@/db/role-lifecycle";
import { currentScheduleSession } from "@/schedules/session";
import { resolveAppDataStorageRoot } from "@/utils/app-data-storage-root";
import { resolveDurableMainModel } from "../configured-model";
import { executeTeam } from "./execution";
import {
  controlTeam,
  pendingTeams,
  pendingWork,
  saveProgress,
  type TeamWork,
} from "./store";

const active = new Map<
  string,
  { revision: number; controller: AbortController }
>();
const queues = new Map<number, Promise<void>>();

function owner(work: TeamWork) {
  const { report, userId } = work;
  const run = agentRunRepository.get(report.id);
  const original = run?.runtimeInput;
  if (
    !original?.desktopOrigin ||
    run?.userId !== userId ||
    run.threadId !== report.threadId ||
    run.assistantMessageId !== report.origin ||
    original.memoryScope?.temporary ||
    original.scheduleSource ||
    original.channelAccess ||
    original.nativeModelProvider !== work.model.provider
  )
    return;
  const thread = threadRepository.findById(report.threadId, userId);
  if (!thread || thread.temporary || thread.status !== "active") return;
  const role = original.roleBinding;
  if (
    role &&
    (!role.grant || readRoleGrant(userId, role.roleId) !== role.grant)
  )
    return;
  if (original.localScheduleAuthor) {
    try {
      if (
        currentScheduleSession(getSqlite(), userId) !==
        original.localScheduleAuthor.sessionId
      )
        return;
    } catch {
      return;
    }
  }
  return original;
}

async function runTeam(
  id: string,
  user: number,
  revision: number,
  controller: AbortController,
) {
  const work = pendingWork(id, user);
  if (
    !work ||
    (work.report.revision ?? 0) !== revision ||
    controller.signal.aborted
  )
    return;
  const { report } = work;
  const current = () => {
    const pending = pendingWork(id, user);
    return (
      !!pending && (pending.report.revision ?? 0) === revision && !!owner(work)
    );
  };
  const deadline = (work.resumedAt ?? report.createdAt) + 15 * 60_000;
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(0, deadline - Date.now()),
  );
  timer.unref();
  try {
    const origin = owner(work);
    if (!origin || Date.now() >= deadline) throw Error("Team expired");
    const { models, model } = resolveDurableMainModel(
      user,
      false,
      origin.params,
    );
    if (
      model.provider !== work.model.provider ||
      model.modelId !== work.model.modelId
    )
      throw Error("Team model changed");
    await executeTeam({
      storageRoot: path.join(resolveAppDataStorageRoot(), "durable-teams"),
      models,
      model,
      work,
      current,
      signal: controller.signal,
      progress: () => {
        if (!saveProgress(work)) controller.abort();
      },
    });
    if (!current()) throw Error("Team expired");
  } catch {
    if ((pendingWork(id, user)?.report.revision ?? 0) !== revision) return;
    const retryable = report.phase === "summarizing";
    for (const member of report.members)
      if (!member.endedAt) {
        member.state = "failed";
        member.endedAt = Date.now();
        member.issue =
          member.executor === "opencode" && member.startedAt
            ? "unconfirmed"
            : "expired";
      }
    const results = report.members.filter((m) => m.text);
    report.phase = results.length ? "partial" : "failed";
    if (retryable && results.length) report.retryable = true;
    report.body = results.length
      ? results.map((m) => m.goal + "\n" + m.text).join("\n\n")
      : "这次后台任务没有拿到可交付的结果。请核对原会话和模型是否仍可用。";
  } finally {
    clearTimeout(timer);
  }
  saveProgress(work);
}

// Seal the cohort at Pi's afterTools boundary. No foreground lease, stream,
// or browser authority is needed to wait for the native submissions.
export function startTeam(id: string, user: number) {
  const work = pendingWork(id, user);
  if (!work) return;
  const revision = work.report.revision ?? 0;
  if (active.get(id)?.revision === revision) return;
  const controller = new AbortController();
  if (work.report.phase === "queued") {
    work.report.phase = "running";
    if (!saveProgress(work)) return;
  }
  const prior = queues.get(user) ?? Promise.resolve();
  const running = prior
    .then(() => runTeam(id, user, revision, controller))
    .catch(() => {
      console.warn("Team delivery deferred until recovery");
    })
    .finally(() => {
      if (active.get(id)?.controller === controller) active.delete(id);
      if (queues.get(user) === running) queues.delete(user);
    });
  active.set(id, { revision, controller });
  queues.set(user, running);
}

export function changeTeam(
  user: number,
  thread: string,
  id: string,
  command: TeamControl,
) {
  const report = controlTeam(
    user,
    thread,
    id,
    command,
    (work) => command.action === "stop" || !!owner(work),
  );
  if (command.action === "stop") {
    active.get(id)?.controller.abort();
  } else {
    startTeam(id, user);
  }
  return report;
}

export function recoverTeams(user: number) {
  for (const id of pendingTeams(user)) {
    const run = agentRunRepository.get(id);
    const work = pendingWork(id, user);
    if (!work || !run) continue;
    if (work.report.phase === "queued" && run.status === "running") continue;
    startTeam(id, user);
  }
}
