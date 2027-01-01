import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { getSqlite } from "@/db";
import type { Plan } from "@/db/repositories/schedule.repository";
import {
  workspaceSelection,
  workspaceFileIdentitySync,
  resolveWorkspaceTarget,
  boundedPreview,
  workspaceResourceKey as resourceKey,
} from "@/services/workspace-files.service";
import { forbidden } from "@/utils/route-errors";
import type { Definition } from "./definition";
import { currentScheduleSession } from "./session";
import { getHarnessLlmContentText, type HarnessLlmContent } from "@/harness/llm-content";
import { registerReadPage, type monitorAcknowledgement } from "./read-delivery";
import { scheduledRead } from "./read-scope";

export type ScheduleSource = {
  owner: number;
  planId: string;
  version: number;
  revision: number;
  at: number;
  purpose: Definition["purpose"];
  sessionId: string;
  file?: { relativePath: string; key: string; changedAt: number };
};
type Call = { id: string; args: unknown };

function denied(): never {
  throw forbidden("定时任务的账号、计划或只读来源已变更，请重新确认授权。");
}

function scope(owner: number, id: string) {
  const db = getSqlite();
  const row = db
    .prepare(
      `SELECT definition,version,scope_revision AS revision,resource_key AS key
    FROM schedule_plans WHERE owner=? AND id=?`,
    )
    .get(owner, id) as
    | { definition: string; version: number; revision: number; key: string | null }
    | undefined;
  if (!row) return denied();
  return {
    ...row,
    definition: JSON.parse(row.definition) as Definition,
    sessionId: currentScheduleSession(db, owner),
  };
}

async function selected(owner: number, definition: Definition, key: string | null) {
  if (!definition.workspace) return;
  const target = await resolveWorkspaceTarget({ ...definition.workspace, userId: owner });
  if (!key || key !== resourceKey(target)) return denied();
  if (
    !target.stat.isFile() ||
    target.stat.nlink !== 1 ||
    target.target.relativePath.trim() !== target.target.relativePath
  )
    throw forbidden("定时报告只支持授权一个普通文本文件，请重新选择来源。");
  return target;
}

export async function prepareScheduleSource(plan: Plan, at: number) {
  const live = scope(plan.owner, plan.id);
  if (plan.version !== live.version) return denied();
  const target = await selected(plan.owner, live.definition, live.key);
  const source: ScheduleSource = {
    owner: plan.owner,
    planId: plan.id,
    version: plan.version,
    revision: live.revision,
    at,
    purpose: live.definition.purpose,
    sessionId: live.sessionId,
    ...(target && {
      file: {
        relativePath: target.target.relativePath,
        key: resourceKey(target),
        changedAt: target.stat.ctimeMs,
      },
    }),
  };
  return { source, workspaceRoot: target?.realRoot, target };
}

// Called inside Host's SQLite transaction. No async authorization gap between
// checking the selected instance and binding the occurrence to the new Run.
export function assertScheduleAdmission(source: ScheduleSource, root?: string) {
  const live = scope(source.owner, source.planId);
  if (
    live.sessionId !== source.sessionId ||
    live.revision !== source.revision ||
    live.version !== source.version ||
    live.definition.purpose !== source.purpose
  )
    return denied();
  const target = live.definition.workspace;
  if (!target) {
    if (source.file) return denied();
    return;
  }
  if (!root || source.file?.relativePath !== target.relativePath || source.file.key !== live.key)
    return denied();
  const selection = workspaceSelection({ ...target, userId: source.owner });
  if (realpathSync.native(selection.root) !== root) return denied();
  const file = join(root, target.relativePath);
  const stat = lstatSync(file);
  const identity = workspaceFileIdentitySync(file, stat);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.ctimeMs !== source.file.changedAt ||
    realpathSync.native(file) !== file ||
    resourceKey({ stat, identity, real: file, target }) !== live.key
  )
    return denied();
}

function verifyBinding(source: ScheduleSource, runId: string) {
  const live = scope(source.owner, source.planId);
  // Pause/skip changes the future cursor only. Editing or explicitly ending
  // advances the authorization revision, even if later edited back to A.
  if (
    live.sessionId !== source.sessionId ||
    live.revision !== source.revision ||
    live.definition.purpose !== source.purpose ||
    (source.file?.key ?? null) !== live.key ||
    !getSqlite()
      .prepare(
        `SELECT 1 FROM schedule_occurrences o
      JOIN agent_runs r ON r.id=o.run_id AND r.user_id=o.owner AND r.thread_id=o.thread_id
      WHERE o.run_id=? AND o.owner=? AND o.plan_id=? AND o.version=? AND o.decision='admitted'
        AND (o.scheduled_at=? OR o.request_id IS NOT NULL)`,
      )
      .get(runId, source.owner, source.planId, source.version, source.at)
  )
    return denied();
  return live;
}

async function authorize(source: ScheduleSource, runId: string, tool?: Call, root?: string | null) {
  const live = verifyBinding(source, runId);
  if (tool) {
    const path = (tool.args as { path?: unknown } | null)?.path;
    const relative = source.file?.relativePath;
    if (
      tool.id !== "read" ||
      !relative ||
      relative.startsWith("skill:") ||
      (path !== relative && path !== "/workspace/" + relative)
    )
      throw forbidden("定时任务只能读取本次授权的文件。");
  }
  const target = await selected(source.owner, live.definition, live.key);
  if (
    target &&
    (target.realRoot !== root ||
      target.target.relativePath !== source.file?.relativePath ||
      target.stat.ctimeMs !== source.file.changedAt)
  )
    return denied();
  verifyBinding(source, runId);
  return target;
}

export async function assertScheduleAuthority(
  source: ScheduleSource,
  runId: string,
  tool?: Call,
  root?: string | null,
) {
  await authorize(source, runId, tool, root);
}

export function fileDigest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

export async function withScheduleRead<T extends { status: string; toolIsError?: boolean; llmContent?: HarnessLlmContent }>(
  source: ScheduleSource,
  runId: string,
  invoke: () => Promise<T>,
): Promise<T> {
  let recordPage: ((text: string) => void) | undefined;
  const result = await scheduledRead.run(async (path) => {
    // Reuse the workspace's bounded, descriptor-checked reader. Never reopen a
    // model-chosen path through the generic file or skill URI implementations.
    const root = getSqlite()
      .prepare(
        "SELECT json_extract(runtime_input_json,'$.workspaceRoot') FROM agent_runs WHERE id=? AND user_id=?",
      )
      .pluck()
      .get(runId, source.owner) as string | undefined;
    const target = await authorize(source, runId, { id: "read", args: { path } }, root);
    if (!target) return denied();
    const preview = await boundedPreview(target);
    verifyBinding(source, runId);
    if (preview.kind !== "text") throw forbidden("来源不是可读取的 UTF-8 文本或超过工作区文本预览上限。");
    const { text } = preview;
    if (source.purpose !== "monitor") return { text };
    const digest = fileDigest(text);
    const db = getSqlite();
    if (
      !db
        .prepare("SELECT 1 FROM schedule_occurrences WHERE run_id=? AND owner=? AND fingerprint=?")
        .get(runId, source.owner, digest)
    )
      return denied();
    return {
      text,
      onPage(page) {
        recordPage = projected => registerReadPage(source, runId, digest, page, projected);
      },
    };
  }, invoke);
  if (result.status === "completed" && !result.toolIsError && !result.llmContent?.truncated)
    recordPage?.(getHarnessLlmContentText(result.llmContent));
  return result;
}

export function confirmMonitorRead(source: ScheduleSource, runId: string, acknowledge: NonNullable<ReturnType<typeof monitorAcknowledgement>>) {
  const db = getSqlite();
  // A plan can be edited or revoked between dispatch and model success.
  try { verifyBinding(source, runId); } catch { return; }
  const current = db.prepare(`SELECT source_offset, fingerprint FROM schedule_occurrences
    WHERE run_id=? AND owner=? AND plan_id=? AND source_revision=? AND decision='admitted'
    AND source_read IS NULL AND fingerprint IS NOT NULL`).get(runId, source.owner, source.planId, source.revision) as
    { source_offset: number; fingerprint: string } | undefined;
  if (!current) return;
  const { line, complete } = acknowledge(current.source_offset, current.fingerprint);
  if (line <= current.source_offset) return;
  db.prepare(`UPDATE schedule_occurrences SET source_offset=?, source_read=?
    WHERE run_id=? AND owner=? AND fingerprint=? AND source_offset=? AND source_read IS NULL`)
    .run(line, complete ? 1 : null, runId, source.owner, current.fingerprint, current.source_offset);
}
