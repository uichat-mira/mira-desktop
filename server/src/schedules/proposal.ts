import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { getSqlite } from "@/db";
import { ScheduleRepository, conflict } from "@/db/repositories/schedule.repository";
import { badRequest, createRouteError, forbidden, notFound } from "@/utils/route-errors";
import { definitionSchema, scheduleFields, preview, validateSource, type Definition } from "./definition";
import type { LocalSession } from "./host";
import { currentScheduleSession } from "./session";

const target = z
  .object({
    threadId: z.string().min(1).max(128),
    runId: z.string().min(1).max(128),
    taskId: z.number().int().nonnegative(),
    callId: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
type Target = z.infer<typeof target>;
const draftSchema = scheduleFields
  .omit({ workspace: true, model: true })
  .extend({ requiresFile: z.boolean().optional() })
  .strict();
const address = z.object({ target }).strict();
const edit = address.extend({ definition: definitionSchema });
const submit = edit.extend({
  reviewId: z.string().uuid(),
  sourceKey: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const DAY = 86_400_000;

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw badRequest("Invalid schedule proposal");
  return result.data;
}

type Author = { owner: number; profileId: string; sessionId: string };
export async function createScheduleProposal(input: Author & Target & { draft: unknown }) {
  const { owner, profileId, sessionId, threadId, runId, taskId, callId } = input;
  const db = getSqlite();
  parse(target, { threadId, runId, taskId, callId });
  const draft = parse(draftSchema, input.draft);
  if (draft.purpose === "reminder" && draft.requiresFile) throw badRequest("Reminders cannot read files");
  if (
    draft.deadline &&
    (draft.rule.kind !== "once" || Date.parse(draft.deadline) < Date.parse(draft.rule.start))
  )
    throw badRequest("Invalid proposal deadline");
  if (!preview(draft, Date.now()).length) throw badRequest("A future start time is required");
  const run = db
    .prepare(
      `SELECT 1 FROM agent_runs r JOIN threads t ON t.id=r.thread_id AND t.user_id=r.user_id
    JOIN browser_profile_identities b ON b.user_id=r.user_id
    WHERE r.id=? AND r.thread_id=? AND r.user_id=? AND t.status='active' AND r.status='running'
    AND b.profile_id=? AND json_extract(r.runtime_input_json,'$.localScheduleAuthor.profileId')=b.profile_id
    AND json_extract(r.runtime_input_json,'$.localScheduleAuthor.sessionId')=?
    AND json_extract(r.runtime_input_json,'$.durableCandidate')=1
    AND json_extract(r.runtime_input_json,'$.scheduleSource') IS NULL
    AND json_extract(r.runtime_input_json,'$.channelAccess') IS NULL`,
    )
    .get(runId, threadId, owner, profileId, sessionId);
  if (!run || currentScheduleSession(db, owner) !== sessionId) throw forbidden("Not a local interactive run");
  // A replay can never renew expiry, revive a cancellation or replace a draft.
  db.prepare(
    `INSERT INTO schedule_proposals
    (id,owner,session_id,thread_id,run_id,task_id,call_id,draft,expires_at) VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(run_id,task_id,call_id) DO NOTHING`,
  ).run(
    randomUUID(),
    owner,
    sessionId,
    threadId,
    runId,
    taskId,
    callId,
    JSON.stringify(draft),
    Date.now() + DAY,
  );
}

type Row = {
  id: string;
  session_id: string;
  draft: string | null;
  expires_at: number;
  plan_id: string | null;
  review_id: string | null;
  review_hash: string | null;
  first_at: number | null;
};

// The client supplies only a lookup key. A real Host proposal and its own
// committed top-level tool activity on the original assistant must both exist.
function find(login: LocalSession, t: Target) {
  const db = getSqlite();
  const session = currentScheduleSession(db, login.owner, login);
  const row = db
    .prepare(
      `SELECT p.* FROM schedule_proposals p
    JOIN agent_runs r ON r.id=p.run_id AND r.user_id=p.owner AND r.thread_id=p.thread_id
    JOIN threads t ON t.id=p.thread_id AND t.user_id=p.owner AND t.status!='deleted'
    JOIN messages m ON m.id=r.assistant_message_id AND m.thread_id=t.id AND m.role='assistant'
    WHERE p.owner=? AND p.thread_id=? AND p.run_id=? AND p.task_id=? AND p.call_id=?
    AND json_extract(m.metadata,'$.agent.runId')=p.run_id
    AND EXISTS (SELECT 1 FROM json_each(m.parts_json) part
      WHERE part.value->>'type'='data' AND part.value->>'name'='durable-activity'
      AND part.value->>'$.value.kind'='tool' AND part.value->>'$.value.toolId'='schedule_proposal'
      AND part.value->>'$.value.status'='completed' AND part.value->>'$.value.parentTaskId' IS NULL
      AND part.value->>'$.value.taskId'=p.task_id AND part.value->>'$.value.callId'=p.call_id)`,
    )
    .get(login.owner, t.threadId, t.runId, t.taskId, t.callId) as Row | undefined;
  if (!row) throw notFound("Proposal unavailable");
  if (!row.plan_id && row.session_id !== session) throw forbidden("Login changed");
  return row;
}
function fingerprint(definition: Definition, key?: string) {
  return createHash("sha256")
    .update(JSON.stringify([definition, key]))
    .digest("hex");
}
function inactive(row: Row) {
  return !row.draft ? "cancelled" : row.expires_at <= Date.now() ? "expired" : undefined;
}
export async function handleProposal(
  login: LocalSession,
  action: "open" | "preview" | "confirm" | "cancel",
  raw: unknown,
) {
  const db = getSqlite();
  const owner = login.owner;
  const repo = new ScheduleRepository(db);
  if (action === "open" || action === "cancel") {
    const row = find(login, parse(address, raw).target);
    if (row.plan_id) return { state: "created", plan: repo.get(owner, row.plan_id) };
    const state = inactive(row);
    if (state) return { state };
    if (action === "cancel") {
      db.prepare("UPDATE schedule_proposals SET draft=NULL,review_id=NULL,review_hash=NULL WHERE id=?").run(
        row.id,
      );
      return { state: "cancelled" };
    }
    const { requiresFile, ...draft } = draftSchema.parse(JSON.parse(row.draft!));
    return { state: "pending", draft, requiresFile: !!requiresFile, expiresAt: row.expires_at };
  }

  const body = action === "confirm" ? parse(submit, raw) : { ...parse(edit, raw), reviewId: undefined };
  const { definition, target: t } = body;
  const row = find(login, t);
  if (
    row.plan_id &&
    body.reviewId !== undefined &&
    row.review_id === body.reviewId &&
    row.review_hash === fingerprint(definition, body.sourceKey)
  )
    return repo.get(owner, row.plan_id);
  if (inactive(row) || row.plan_id) throw conflict();
  if (
    definition.model ||
    (definition.purpose !== "reminder" && JSON.parse(row.draft!).requiresFile && !definition.workspace)
  )
    throw badRequest("Review the model and source in the desktop dialog");
  const key = await validateSource(owner, definition, true);
  // Recheck after the asynchronous filesystem boundary. Confirmation consumes
  // the preview in the same SQLite transaction that creates the plan.
  return db
    .transaction(() => {
      const current = find(login, t);
      const now = Date.now();
      const hash = fingerprint(definition, key);
      if (body.reviewId !== undefined) {
        if (body.sourceKey !== key)
          throw createRouteError({
            statusCode: 409,
            code: "SCHEDULE_SOURCE_CHANGED",
            message: "Preview the selected file again",
          });
        if (current.review_id !== body.reviewId || current.review_hash !== hash) throw conflict();
        if (current.plan_id) return repo.get(owner, current.plan_id);
        if (inactive(current) || !current.first_at || current.first_at <= now) throw conflict();
        const plan = repo.create(owner, "proposal:" + current.id, definition, now, key);
        db.prepare("UPDATE schedule_proposals SET plan_id=?, draft=NULL WHERE id=?").run(plan.id, current.id);
        return plan;
      }
      if (current.plan_id || inactive(current) || current.review_id !== row.review_id) throw conflict();
      const upcoming = preview(definition, now);
      const reviewId = randomUUID();
      db.prepare("UPDATE schedule_proposals SET review_id=?,review_hash=?,first_at=? WHERE id=?").run(
        reviewId,
        hash,
        upcoming[0] ?? null,
        current.id,
      );
      return { definition, upcoming, reviewId, ...(key && { sourceKey: key }) };
    })
    .immediate();
}
