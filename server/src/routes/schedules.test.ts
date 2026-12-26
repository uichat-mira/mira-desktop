import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeAuthDatabase, createLocalLoginAccessToken, verifyScheduleLogin } from "@/db/auth.db";
import { ScheduleHost } from "@/schedules/host";
import { prepareScheduleSource, assertScheduleAdmission } from "@/schedules/authority";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { userRepository } from "@/db/repositories";
import { threadService } from "@/services/thread.service";
import { readWorkspaceFileView } from "@/services/workspace-files.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { sendRouteError } from "@/utils/route-errors";
import schedules from "./schedules";

let app: FastifyInstance, root: string;
const account = () => {
  const u = userRepository.create({
    username: "test-" + randomUUID(),
    passwordHash: "x",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken({ id: u.id, username: u.username, role: u.role });
  return { id: u.id, headers: { authorization: "Bearer " + token } };
};
let a: ReturnType<typeof account>, b: typeof a;
const definition = {
  title: "weekly",
  purpose: "report",
  instructions: "draft only",
  rule: {
    kind: "calendar",
    frequency: "WEEKLY",
    weekdays: ["FR"],
    start: "2031-01-03T18:00:00+08:00",
    zone: "Asia/Shanghai",
  },
};
const create = { requestId: "same-client-id", definition };
const send = (suffix = "", payload: object = create, user = a, method: "POST" | "PUT" = "POST") =>
  app.inject({ method, url: "/schedules" + suffix, headers: user.headers, payload });
const read = (suffix = "", user = a) => app.inject({ url: "/schedules" + suffix, headers: user.headers });
beforeEach(async () => {
  root = createTimestampedTestArtifactPath("schedules", "contract");
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("JWT_SECRET", randomUUID());
  vi.stubEnv("DATABASE_URL", "file:" + path.join(root, "plans.sqlite"));
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  a = account();
  b = account();
  initializeScheduleDatabase();
  app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(schedules);
});
afterEach(async () => {
  await app.close();
  resetDatabaseClients();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
it("previews without persistence, binds local ownership and preserves the cursor across migration", async () => {
  const preview = await send("/preview", definition);
  expect(preview.statusCode, preview.body).toBe(200);
  const times = preview.json().data.upcoming;
  expect(times).toHaveLength(3);
  expect((await read()).json().data).toEqual([]);
  const response = await send();
  expect(response.statusCode, response.body).toBe(200);
  const plan = response.json().data;
  expect(plan).toMatchObject({ owner: a.id, state: "active", nextAt: times[0], version: 1 });
  expect((await send()).json().data.id).toBe(plan.id);
  expect((await send("", { ...create, definition: { ...definition, title: "changed" } })).statusCode).toBe(
    409,
  );
  expect((await read()).json().data).toHaveLength(1);
  const url = "/" + plan.id;
  const skipped = (await send(url + "/skip", { version: 1 })).json().data;
  expect(skipped.nextAt).toBe(times[1]);
  resetDatabaseClients();
  initializeScheduleDatabase();
  expect((await read(url)).json().data).toEqual(skipped);
  expect(getSqlite().prepare("SELECT scheduled_at,version FROM schedule_occurrences").get()).toEqual({
    scheduled_at: times[0],
    version: 1,
  });
  expect(getSqlite().pragma("foreign_key_check")).toEqual([]);
});
it("handles competing edits, pause, resume, irreversible end and old clients", async () => {
  const url = "/" + (await send()).json().data.id;
  const edits = await Promise.all(
    ["A", "B"].map((title) => send(url, { version: 1, definition: { ...definition, title } }, a, "PUT")),
  );
  expect(edits.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await send(url + "/pause", { version: 2 })).json().data).toMatchObject({
    state: "paused",
    nextAt: null,
  });
  expect((await send(url + "/resume", { version: 3 })).json().data).toMatchObject({
    state: "active",
    version: 4,
  });
  expect((await send(url + "/end", { version: 4 })).json().data).toMatchObject({
    state: "ended",
    nextAt: null,
  });
  expect((await send(url, { definition, version: 4 }, a, "PUT")).statusCode).toBe(409);
  expect((await send(url + "/resume", { version: 5 })).statusCode).toBe(409);
});
it("denies foreign plans, invalid or secret-bearing inputs and anonymous callers", async () => {
  const url = "/" + (await send()).json().data.id;
  expect((await read("", b)).json().data).toEqual([]);
  expect((await read(url, b)).statusCode).toBe(404);
  expect((await send(url + "/end", { version: 1 }, b)).statusCode).toBe(404);
  expect((await send("", create, b)).json().data.owner).toBe(b.id);
  expect((await app.inject({ url: "/schedules" })).statusCode).toBe(401);
  for (const body of [
    { ...create, owner: b.id },
    { ...create, definition: { ...definition, apiKey: "invalid" } },
    { ...create, definition: { ...definition, rule: { ...definition.rule, zone: "Not/AZone" } } },
  ])
    expect((await send("", body)).statusCode).toBe(400);
});
it("checks real workspace ownership and rejects obsolete scopes", async () => {
  const thread = threadService.createThread({ userId: a.id, title: "scope" });
  const folder = path.join(root, "files");
  fs.mkdirSync(folder);
  const work = threadService.createChatWorkspace({ userId: a.id, name: "local", rootPath: folder });
  threadService.updateThread(thread.id, a.id, { workspaceId: work.id });
  const { target } = await readWorkspaceFileView(
    { userId: a.id, source: { threadId: thread.id } },
    "metadata",
  );
  const body = { ...create, definition: { ...definition, workspace: target } };
  expect((await send("", body)).statusCode).toBe(200);
  expect((await send("", body, b)).statusCode).toBe(404);
  fs.renameSync(folder, folder + ".prev");
  fs.mkdirSync(folder);
  expect((await send("/preview", body.definition)).statusCode).toBe(403);
});
it("cannot silently rebind a replaced file or a redirected workspace at commit", async () => {
  const host = new ScheduleHost({
    db: getSqlite,
    onError: (e) => {
      throw e;
    },
  });
  await host.setSession(verifyScheduleLogin(a.headers.authorization.slice(7))!);
  try {
    const thread = threadService.createThread({ userId: a.id, title: "origin" });
    const folder = path.join(root, "chosen");
    fs.mkdirSync(folder);
    const workspace = threadService.createChatWorkspace({ userId: a.id, name: "chosen", rootPath: folder });
    threadService.updateThread(thread.id, a.id, { workspaceId: workspace.id });
    const file = path.join(folder, "weekly.txt");
    fs.writeFileSync(file, "one");
    const { target } = await readWorkspaceFileView(
      { userId: a.id, source: { threadId: thread.id } },
      "metadata",
    );
    const selected = { ...definition, workspace: { ...target, relativePath: "weekly.txt" } };
    const body = { ...create, definition: selected };
    const plan = (await send("", body)).json().data;
    const first = await prepareScheduleSource(plan, plan.nextAt);
    expect(() => assertScheduleAdmission(first.source, first.workspaceRoot)).not.toThrow();
    fs.renameSync(file, file + ".old");
    fs.writeFileSync(file, "two");
    const replay = (await send("", body)).json().data;
    expect(replay.id).toBe(plan.id);
    await expect(prepareScheduleSource(replay, plan.nextAt)).rejects.toThrow();
    const edited = (
      await send("/" + plan.id, { version: plan.version, definition: selected }, a, "PUT")
    ).json().data;
    const current = await prepareScheduleSource(edited, edited.nextAt);
    expect(current.source.revision).toBeGreaterThan(first.source.revision);
    const moved = path.join(root, "moved");
    fs.mkdirSync(moved);
    const next = threadService.createChatWorkspace({ userId: a.id, name: "moved", rootPath: moved });
    threadService.updateThread(thread.id, a.id, { workspaceId: next.id });
    expect(() => assertScheduleAdmission(current.source, current.workspaceRoot)).toThrow();
  } finally {
    host.stop();
  }
});

it("upgrades pre-authority storage twice without deriving a grant from an existing path", async () => {
  const plan = (await send()).json().data;
  getSqlite().exec(`ALTER TABLE schedule_installation DROP COLUMN login_key;
    ALTER TABLE schedule_installation DROP COLUMN login_id;
    ALTER TABLE schedule_plans DROP COLUMN scope_revision;
    ALTER TABLE schedule_plans DROP COLUMN resource_key;`);
  initializeScheduleDatabase();
  initializeScheduleDatabase();
  expect((await read("/" + plan.id)).json().data).toEqual(plan);
  expect(
    getSqlite().prepare("SELECT scope_revision,resource_key FROM schedule_plans WHERE id=?").get(plan.id),
  ).toEqual({ scope_revision: 1, resource_key: null });
});

it("separates manual request IDs from UTC slots and rejects duplicates across versions", async () => {
  const { id, owner, nextAt } = (await send()).json().data;
  const stmt = getSqlite().prepare(`INSERT INTO schedule_occurrences
    (id,owner,plan_id,version,scheduled_at,request_id,recorded_at,decision)
    VALUES(?,?,?,?,?,?,?,'skipped')`);
  for (const [at, request] of [
    [nextAt, null],
    [null, "manual"],
  ]) {
    stmt.run(randomUUID(), owner, id, 1, at, request, Date.now());
    expect(() => stmt.run(randomUUID(), owner, id, 2, at, request, Date.now())).toThrow(/unique/i);
  }
});
