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
import { createAgentGoal } from "@/agent/run-goal";
import { agentRunRepository, userRepository } from "@/db/repositories";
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
  expect(preview.json().data).not.toHaveProperty("sourceKey");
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
  const editing = "/preview?planId=" + plan.id;
  const remaining = (await send(editing, definition)).json().data.upcoming;
  expect(remaining).toHaveLength(3);
  expect(remaining.slice(0, 2)).toEqual(times.slice(1));
  expect((await send(editing, definition, b)).statusCode).toBe(404);
  expect((await send("/preview", definition)).json().data.upcoming).toEqual(times);
  resetDatabaseClients();
  initializeScheduleDatabase();
  expect((await read(url)).json().data).toEqual(skipped);
  expect(getSqlite().prepare("SELECT scheduled_at,version FROM schedule_occurrences").get()).toEqual({
    scheduled_at: times[0],
    version: 1,
  });
  expect(getSqlite().pragma("foreign_key_check")).toEqual([]);
});
it("reads a bounded, owner-only agenda without advancing the clock or replaying a skip", async () => {
  const plan = (await send()).json().data;
  const at = plan.nextAt;
  const day = 86400_000;
  const query = (from: number, to: number) => "/agenda?from=" + from + "&to=" + to;
  const range = query(at, at + 7 * day);
  const snapshot = async () => (await read(range)).json().data;
  expect((await app.inject({ url: "/schedules" + range })).statusCode).toBe(401);
  expect((await read(query(at, at))).statusCode).toBe(400);
  expect((await read(query(at, at + 9 * day))).statusCode).toBe(400);
  expect((await read(range, b)).json().data.items).toEqual([]);
  expect(await snapshot()).toEqual({ items: [{ planId: plan.id, at }], truncated: false });
  expect((await read("/" + plan.id)).json().data).toEqual(plan);
  const url = "/" + plan.id;
  const skipped = (await send(url + "/skip", { version: 1 })).json().data;
  const first = await snapshot();
  expect(first.items).toEqual([expect.objectContaining({ planId: plan.id, at, status: "skipped" })]);
  expect((await read(url + "/occurrences/" + first.items[0].id)).json().data.id).toEqual(first.items[0].id);
  const future = query(skipped.nextAt, skipped.nextAt + day);
  expect((await read(future)).json().data.items).toHaveLength(1);
  await send(url + "/pause", { version: skipped.version });
  expect((await read(future)).json().data.items).toEqual([]);
  expect(await snapshot()).toEqual(first);
});

it("limits dense forecasts and preserves manual and quiet records without reminder bodies", async () => {
  const start = definition.rule.start;
  const at = Date.parse(start);
  const rule = { kind: "interval", start, zone: "Asia/Shanghai", everyMs: 60000 };
  const plan = (await send("", { ...create, definition: { ...definition, rule } })).json().data;
  const insert = getSqlite().prepare(`INSERT INTO schedule_occurrences
    (id,owner,plan_id,version,scheduled_at,recorded_at,decision,reminder,request_id)
    VALUES(?,?,?,1,?,?,?,?,?)`);
  insert.run(randomUUID(), a.id, plan.id, at, at + 1000, "unchanged", "private snapshot", null);
  insert.run(randomUUID(), a.id, plan.id, null, at + 2000, "reminder", "private snapshot", randomUUID());
  const data = (await read("/agenda?from=" + at + "&to=" + (at + 86400000))).json().data;
  expect(data.truncated).toBe(true);
  expect(data.items[0]).toMatchObject({ at, manual: false, status: "unchanged" });
  expect(data.items[1]).toMatchObject({ at: at + 2000, manual: true });
  expect(data.items[2]).toEqual({ planId: plan.id, at: at + 60000 });
  expect(data.items.length).toBeLessThan(1440);
  expect(JSON.stringify(data)).not.toContain("private snapshot");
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
  expect((await send("/preview", body.definition)).statusCode).toBe(400);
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
    fs.linkSync(file, file + ".link");
    expect((await send("/preview", selected)).statusCode).toBe(400);
    fs.unlinkSync(file + ".link");
    const { sourceKey } = (await send("/preview", selected)).json().data;
    expect(sourceKey).toMatch(/^[a-f0-9]{64}$/);
    const plan = (await send("", { ...body, sourceKey })).json().data;
    const first = await prepareScheduleSource(plan, plan.nextAt);
    expect(() => assertScheduleAdmission(first.source, first.workspaceRoot)).not.toThrow();
    fs.renameSync(file, file + ".old");
    fs.writeFileSync(file, "two");
    for (const response of [
      await send("", { ...body, requestId: randomUUID(), sourceKey }),
      await send("/" + plan.id, { version: plan.version, definition: selected, sourceKey }, a, "PUT"),
    ]) {
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("SCHEDULE_SOURCE_CHANGED");
    }
    expect((await read()).json().data).toEqual([plan]);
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

it("preserves an older Run needing attention behind overlaps without exposing its contents", async () => {
  await app.register((await import("./thread/index")).default);
  const plan = (await send()).json().data;
  const thread = threadService.createThread({ userId: a.id });
  const run = agentRunRepository.create({
    userId: a.id,
    threadId: thread.id,
    goal: createAgentGoal("private run goal"),
    runtimeInput: {
      messages: [],
      durableCandidate: true,
      scheduleSource: {
        owner: a.id, purpose: "report", planId: plan.id, version: 1, revision: 1,
        at: plan.nextAt, sessionId: "private session",
      },
    },
  });
  agentRunRepository.update(run.id, { status: "running" });
  const insert = getSqlite().prepare(`INSERT INTO schedule_occurrences
    (id,owner,plan_id,version,scheduled_at,recorded_at,decision,thread_id,run_id)
    VALUES(?,?,?,1,?,?,?,?,?)`);
  const id = randomUUID();
  insert.run(id, a.id, plan.id, plan.nextAt, plan.nextAt, "admitted", thread.id, run.id);
  const overview = async () => (await read("?view=overview")).json().data[0];
  const interrupted = { id, runId: run.id, threadId: thread.id, status: "needs_recovery" };
  expect(await overview()).toMatchObject({ latest: interrupted });
  expect(await overview()).not.toHaveProperty("pending");
  for (let i = 1; i <= 55; i++)
    insert.run(randomUUID(), a.id, plan.id, plan.nextAt + i, plan.nextAt + i, "overlap", null, null);
  expect(await overview()).toMatchObject({ latest: { status: "overlap" }, pending: interrupted });
  const base = "/" + plan.id + "/occurrences";
  expect((await read(base + "?filter=pending")).json().data).toMatchObject({
    results: [{ ...interrupted, messageAvailable: false, threadAvailable: true }], nextCursor: null,
  });
  const detail = (await read(base + "/" + id)).json().data;
  expect(detail).toMatchObject({ ...interrupted, startedAt: expect.any(Number), cost: null });
  expect(JSON.stringify(detail)).not.toMatch(/private session|private run goal/);
  // Local thread links come from admission, never a matching title.
  const manual = threadService.createThread({ userId: a.id, title: thread.title });
  const threads = async (suffix: string, user = a) =>
    (await app.inject({ url: "/threads" + suffix, headers: user.headers })).json().data;
  const linked = { id: thread.id, schedulePlanId: plan.id };
  expect(await threads("")).toEqual(expect.arrayContaining([expect.objectContaining(linked)]));
  expect(await threads("/" + thread.id + "?limit=1")).toMatchObject(linked);
  expect(await threads("/" + manual.id)).not.toHaveProperty("schedulePlanId");
  expect(await threads("", b)).toEqual([]);
  agentRunRepository.update(run.id, { status: "waiting_approval" });
  const item = await overview();
  expect(item.pending).toMatchObject({ id, runId: run.id, status: "waiting_approval" });
  expect(JSON.stringify(item)).not.toMatch(/private session|private run goal/);
  expect((await read()).json().data).toEqual([plan]);
  expect((await read("?view=overview", b)).json().data).toEqual([]);
  agentRunRepository.update(run.id, { status: "completed" });
  expect(await overview()).not.toHaveProperty("pending");
});

it("returns the latest decision per plan and limits explicit history independently of the default inbox", async () => {
  const first = (await send()).json().data;
  const second = (await send("", { ...create, requestId: "another-plan" })).json().data;
  const insert = getSqlite().prepare(`INSERT INTO schedule_occurrences
    (id,owner,plan_id,version,scheduled_at,recorded_at,decision,reminder)
    VALUES(?,?,?,1,?,?,?,?)`);
  const decisions = ["baseline", "unchanged", "skipped", "overlap"];
  const history = Array.from({ length: 154 }, (_, i) => {
    const id = randomUUID();
    const decision = decisions[i % decisions.length];
    insert.run(id, a.id, first.id, first.nextAt + i, first.nextAt, decision, null);
    return { id, decision };
  }).reverse();
  const failure = randomUUID();
  insert.run(failure, a.id, second.id, second.nextAt, second.nextAt, "source_invalid", "private snapshot");
  getSqlite().prepare(`INSERT INTO schedule_deliveries (id, occurrence_id, event, event_key, status)
    VALUES (?, ?, 'failure', 'failure', 'submitted')`).run(randomUUID(), failure);
  const overview = (await read("?view=overview")).json().data;
  expect(overview).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: first.id, latest: expect.objectContaining(history[0]) }),
    expect.objectContaining({ id: second.id, latest: expect.objectContaining({
      status: "source_invalid", delivery: { event: "failure", status: "submitted" },
    }) }),
  ]));
  expect(JSON.stringify(overview)).not.toContain("private snapshot");
  const url = "/results?planId=" + first.id;
  expect((await read(url)).json().data.results).toMatchObject(history.slice(0, 50));
  expect((await read("/results")).json().data.results).toMatchObject([{ id: failure }]);
  expect((await read(url, b)).statusCode).toBe(404);
  expect((await read("/results?planId=invalid")).statusCode).toBe(400);
  expect((await read("/results?planId=" + randomUUID())).statusCode).toBe(404);

  const base = "/" + first.id + "/occurrences";
  const other = "/" + second.id + "/occurrences";
  const page = (await read(base + "?limit=35")).json().data;
  expect(page.results).toMatchObject(history.slice(0, 35));
  const after = "?cursor=" + page.nextCursor;
  expect((await read(other + after)).statusCode).toBe(400);
  expect((await read(base + after + "&filter=failed")).statusCode).toBe(400);
  expect((await read(base + after, b)).statusCode).toBe(404);
  expect((await read(other + "/" + failure, b)).statusCode).toBe(404);
  expect((await read(base + "/" + failure)).statusCode).toBe(404);
  expect((await read(base + "?limit=51")).statusCode).toBe(400);
  expect((await read(base + "?filter=other")).statusCode).toBe(400);
  const failed = (await read(other + "?filter=failed")).json().data;
  expect(failed).toMatchObject({
    nextCursor: null,
    results: [{ id: failure, status: "source_invalid", reason: expect.any(String), threadAvailable: false }],
  });
  // Newer arrivals and equal timestamps cannot move the seam between pages.
  insert.run(randomUUID(), a.id, first.id, first.nextAt + 999, first.nextAt + 1, "confirm", null);
  const seen = [...page.results];
  let cursor = page.nextCursor;
  for (let count = 0; cursor && count < 5; count++) {
    const next = (await read(base + "?cursor=" + cursor)).json().data;
    seen.push(...next.results);
    cursor = next.nextCursor;
  }
  expect(cursor).toBeNull();
  expect(seen).toMatchObject(history);
  expect(seen.every(item => !item.threadId && !item.runId && !item.messageAvailable)).toBe(true);
  const pending = async () => (await read(base + "?filter=pending")).json().data.results;
  expect(await pending()).toEqual([]);
  getSqlite().prepare("UPDATE schedule_plans SET next_at=NULL WHERE id=?").run(first.id);
  expect(await pending()).toMatchObject([{ status: "confirm" }]);
  getSqlite().prepare("UPDATE schedule_plans SET version=version+1 WHERE id=?").run(first.id);
  expect(await pending()).toEqual([]);
});
