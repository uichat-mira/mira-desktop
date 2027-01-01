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
  pendingTeams,
  pendingWork,
  saveProgress,
  type TeamWork,
} from "./store";

const active = new Map<string, Promise<void>>();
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

async function runTeam(id: string, user: number) {
  const work = pendingWork(id, user);
  if (!work) return;
  const { report } = work;
  const current = () => !!owner(work) && !!pendingWork(id, user);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(0, report.createdAt + 15 * 60_000 - Date.now()),
  );
  timer.unref();
  try {
    const origin = owner(work);
    if (!origin || Date.now() >= report.createdAt + 15 * 60_000)
      throw Error("Team expired");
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
      progress: () => saveProgress(work),
    });
    if (!current()) throw Error("Team expired");
  } catch {
    for (const member of report.members)
      if (!member.endedAt) {
        member.state = "failed";
        member.endedAt = Date.now();
      }
    const results = report.members.filter((m) => m.text);
    report.phase = results.length ? "partial" : "failed";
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
  if (active.has(id)) return;
  const work = pendingWork(id, user);
  if (!work) return;
  if (work.report.phase === "queued") {
    work.report.phase = "running";
    saveProgress(work);
  }
  const prior = queues.get(user) ?? Promise.resolve();
  const running = prior
    .then(() => runTeam(id, user))
    .catch(() => {
      console.warn("Team delivery deferred until recovery");
    })
    .finally(() => {
      active.delete(id);
      if (queues.get(user) === running) queues.delete(user);
    });
  active.set(id, running);
  queues.set(user, running);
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
