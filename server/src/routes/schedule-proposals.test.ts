import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeAuthDatabase, createLocalLoginAccessToken, verifyScheduleLogin } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { userRepository } from "@/db/repositories/user.repository";
import { bindScheduleSession, currentScheduleSession } from "@/schedules/session";
import { createScheduleProposal } from "@/schedules/proposal";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { sendRouteError } from "@/utils/route-errors";
import schedules from "./schedules";

function account() {
  const user = userRepository.create({
    username: randomUUID(),
    passwordHash: "x",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken(user);
  const login = verifyScheduleLogin(token)!;
  return { login, headers: { authorization: "Bearer " + token } };
}
const draft = {
  purpose: "reminder",
  title: "会议",
  instructions: "带上资料",
  notification: "local",
  rule: { kind: "once", zone: "Asia/Shanghai", start: "2031-01-03T18:00:00+08:00" },
};
const target = { threadId: "chat", runId: "run", taskId: 7, callId: "a".repeat(64) };
let app: FastifyInstance, root: string, user: ReturnType<typeof account>;
let unbind: () => void;
const post = (action: string, payload: object = { target }, headers = user.headers) =>
  app.inject({ method: "POST", url: "/schedules/proposals/" + action, payload, headers });
const count = () => getSqlite().prepare("SELECT count(*) FROM schedule_plans").pluck().get();
const author = () => ({
  ...target,
  owner: user.login.owner,
  profileId: user.login.profileId,
  sessionId: currentScheduleSession(getSqlite(), user.login.owner),
  draft,
});

beforeEach(async () => {
  root = createTimestampedTestArtifactPath("schedules", "proposals");
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("JWT_SECRET", randomUUID());
  vi.stubEnv("DATABASE_URL", "file:" + path.join(root, "proposals.sqlite"));
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  initializeScheduleDatabase();
  user = account();
  const db = getSqlite();
  unbind = bindScheduleSession(db, user.login);
  const { owner, sessionId, profileId } = author();
  db.prepare("INSERT INTO threads(id,user_id,title) VALUES ('chat',?,'source')").run(owner);
  db.prepare(
    `INSERT INTO agent_runs(id,user_id,thread_id,goal_json,status,trace_id,assistant_message_id,runtime_input_json)
  VALUES ('run',?,'chat','{}','running','trace','assistant',?)`,
  ).run(owner, JSON.stringify({ durableCandidate: true, localScheduleAuthor: { profileId, sessionId } }));
  db.prepare(
    `INSERT INTO messages(id,thread_id,role,content,metadata,parts_json)
  VALUES ('assistant','chat','assistant','schedule_proposal',?,?)`,
  ).run(
    JSON.stringify({ agent: { runId: "run", runtime: "durable" } }),
    JSON.stringify([
      {
        type: "data",
        name: "durable-activity",
        value: {
          id: "tool:7",
          conversationId: 1,
          kind: "tool",
          toolId: "schedule_proposal",
          taskId: 7,
          callId: target.callId,
          status: "completed",
        },
      },
    ]),
  );
  app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(schedules);
});
afterEach(async () => {
  await app.close();
  unbind();
  resetDatabaseClients();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("requires the original committed call and the same live login, including across ABA", async () => {
  expect((await post("open")).statusCode).toBe(404);
  await createScheduleProposal(author());
  expect((await post("open")).json().data).toMatchObject({ state: "pending", draft });
  for (const patch of [
    { taskId: 8 },
    { callId: "b".repeat(64) },
    { runId: "other" },
    { threadId: "other" },
  ]) {
    expect((await post("open", { target: { ...target, ...patch } })).statusCode).toBe(404);
  }
  const other = account();
  expect((await post("open", { target }, other.headers)).statusCode).toBe(403);
  const db = getSqlite();
  bindScheduleSession(db, other.login);
  unbind = bindScheduleSession(db, user.login);
  expect((await post("open")).statusCode).toBe(403);
  expect(count()).toBe(0);
});
it("does not accept model-selected access or a missing, forged or uncommitted tool", async () => {
  await expect(createScheduleProposal({ ...author(), draft: { ...draft, model: "x" } })).rejects.toThrow();
  await expect(createScheduleProposal({ ...author(), draft: { ...draft, workspace: {} } })).rejects.toThrow();
  await createScheduleProposal(author());
  getSqlite().prepare("UPDATE messages SET parts_json='[]'").run();
  expect((await post("open")).statusCode).toBe(404);
  getSqlite()
    .prepare(
      "UPDATE agent_runs SET runtime_input_json=json_set(runtime_input_json,'$.scheduleSource',json('{}'))",
    )
    .run();
  await expect(createScheduleProposal({ ...author(), taskId: 8 })).rejects.toThrow();
  expect(count()).toBe(0);
});
it("consumes only the current reviewed definition once, even with simultaneous retries", async () => {
  await createScheduleProposal(author());
  const first = (await post("preview", { target, definition: draft })).json().data;
  const initial = { target, definition: draft, reviewId: first.reviewId };
  expect((await post("confirm", { ...initial, definition: { ...draft, title: "替换" } })).statusCode).toBe(
    409,
  );
  const edit = { ...draft, title: "新会议" };
  const second = (await post("preview", { target, definition: edit })).json().data;
  expect((await post("confirm", initial)).statusCode).toBe(409);
  expect(count()).toBe(0);
  const request = { target, definition: edit, reviewId: second.reviewId };
  const responses = await Promise.all([post("confirm", request), post("confirm", request)]);
  expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
  const plan = responses[0]!.json().data;
  expect(responses[1]!.json().data.id).toBe(plan.id);
  await createScheduleProposal(author());
  expect((await post("open")).json().data).toEqual({ state: "created", plan });
  expect(count()).toBe(1);
});
it.each(["cancelled", "expired"])("blocks a %s draft including replay", async (state) => {
  await createScheduleProposal(author());
  const { reviewId } = (await post("preview", { target, definition: draft })).json().data;
  if (state === "cancelled") await post("cancel");
  else getSqlite().prepare("UPDATE schedule_proposals SET expires_at=0").run();
  await createScheduleProposal(author());
  expect((await post("open")).json().data.state).toBe(state);
  expect((await post("confirm", { target, definition: draft, reviewId })).statusCode).toBe(409);
  expect(count()).toBe(0);
});
