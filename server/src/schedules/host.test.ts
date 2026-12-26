import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { attachScheduleIpc } from "./desktop-ipc";
import { registerScheduleExecution } from "./execution";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import Fastify from "fastify";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import {
  initializeAuthDatabase,
  createLocalLoginAccessToken,
  verifyLocalBrowserProfileToken,
  verifyScheduleLogin,
} from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { agentRunRepository, userRepository } from "@/db/repositories";
import { ScheduleRepository } from "@/db/repositories/schedule.repository";
import { createAgentGoal } from "@/agent/run-goal";
import { threadService } from "@/services/thread.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { sendRouteError } from "@/utils/route-errors";
import schedules from "@/routes/schedules";
import { ScheduleHost, type LocalSession } from "./host";
import { definitionSchema } from "./definition";
import type { Offer } from "./admission";

const H = 3600000;
const start = "2026-12-25T18:00:00+08:00",
  at = Date.parse(start);
let now: number, dir: string, db: Database.Database, repo: ScheduleRepository, other: Database.Database;
let session: LocalSession, token: string, host: ScheduleHost;
const errors: unknown[] = [];
function account() {
  const u = userRepository.create({
    username: "user-" + randomUUID(),
    passwordHash: "x",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken({ id: u.id, username: u.username, role: u.role });
  return {
    token,
    session: { owner: u.id, profileId: verifyLocalBrowserProfileToken(token)!, isCurrent: () => true },
  };
}
function makeHost(database: Database.Database) {
  return new ScheduleHost({ db: () => database, now: () => now, onError: (e) => errors.push(e) });
}
function plan(purpose = "reminder", rule: object = { kind: "interval", everyMs: 24 * H }) {
  const def = definitionSchema.parse({
    title: "test",
    instructions: "local",
    purpose,
    rule: { start, zone: "Asia/Shanghai", ...rule },
  });
  return repo.create(session.owner, randomUUID(), def, now);
}
const rows = () =>
  db.prepare("SELECT * FROM schedule_occurrences ORDER BY rowid").all() as Record<string, unknown>[];
async function connect(h = host) {
  await h.setSession(session);
  await h.start();
}
beforeEach(() => {
  now = at - H;
  errors.length = 0;
  dir = createTimestampedTestArtifactPath("schedules", "host");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "test.sqlite");
  vi.stubEnv("JWT_SECRET", randomUUID());
  vi.stubEnv("DATABASE_URL", "file:" + file);
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  initializeScheduleDatabase();
  db = getSqlite();
  other = new Database(file);
  repo = new ScheduleRepository(db);
  ({ token, session } = account());
  host = makeHost(db);
});
afterEach(() => {
  host.stop();
  other.close();
  resetDatabaseClients();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});
it("binds the private login only, publishes a scoped time and invalidates old revisions on disconnect", async () => {
  const statuses: Record<string, unknown>[] = [];
  const pipe = Object.assign(new EventEmitter(), {
    connected: true,
    send: (m: Record<string, unknown>) => {
      statuses.push(m);
      return true;
    },
  });
  let bridge: ReturnType<typeof attachScheduleIpc>;
  host = new ScheduleHost({
    db: () => db,
    now: () => now,
    onError: (e) => errors.push(e),
    onStatus: (next) => bridge?.publish(next),
  });
  plan();
  await host.setReceiver("reminder", async (o) => o.commit({ kind: "reminder" }));
  await host.start();
  bridge = attachScheduleIpc(host, pipe as unknown as Parameters<typeof attachScheduleIpc>[1]);
  const channel = "mira:schedule:v1";
  expect(statuses).toEqual([{ channel, type: "ready" }]);
  const send = (revision: number, value: string | null) =>
    pipe.emit("message", { channel, type: "session", token: value, revision, online: true });
  send(1, token);
  expect(statuses.at(-1)).toEqual({ channel, type: "status", revision: 1, ready: true, nextAt: at });
  send(2, account().token);
  expect(statuses.at(-1)).toMatchObject({ revision: 2, ready: true, nextAt: null });
  send(3, "mira_device_" + "x".repeat(60));
  expect(statuses.at(-1)).toMatchObject({ revision: 3, ready: false, nextAt: null });
  send(1, token);
  now = at;
  await host.wake("resume");
  expect(rows()).toHaveLength(0);
  send(4, token);
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  expect(statuses.at(-1)).toMatchObject({ revision: 4, ready: true, nextAt: at + 24 * H });
  expect(JSON.stringify(statuses)).not.toContain(token);
  send(5, null);
  now = at + 24 * H;
  await host.wake("timer");
  expect(rows()).toHaveLength(1);
  pipe.emit("disconnect");
  expect(pipe.listenerCount("message")).toBe(0);
  send(6, token);
  await host.wake("timer");
  expect(rows()).toHaveLength(1);
});

it("requests current connectivity only for network work and discards late replies across logins", async () => {
  const out: Record<string, unknown>[] = [];
  const pipe = Object.assign(new EventEmitter(), {
    connected: true,
    send: (m: Record<string, unknown>) => {
      out.push(m);
      return true;
    },
  });
  let bridge: ReturnType<typeof attachScheduleIpc>;
  host = new ScheduleHost({
    db: () => db,
    now: () => now,
    onError: (e) => errors.push(e),
    readOnline: () => bridge!.readOnline(),
  });
  const receiver = vi.fn(async ({ commit }: Offer) => commit({ kind: "failed" }));
  await host.setReceiver("report", receiver);
  await host.start();
  bridge = attachScheduleIpc(host, pipe as unknown as Parameters<typeof attachScheduleIpc>[1]);
  const channel = "mira:schedule:v1";
  pipe.emit("message", { channel, type: "session", revision: 1, online: true, token });
  plan("report");
  plan("report");
  await host.wake("change");
  expect(out).toEqual([{ channel, type: "ready" }]);
  now = at;
  const pending = host.wake("timer");
  await vi.waitFor(() => expect(out.at(-1)?.type).toBe("probe"));
  expect(out).toHaveLength(2);
  pipe.emit("message", { ...out[1], online: false });
  await pending;
  expect(receiver).not.toHaveBeenCalled();
  const reconnect = host.wake("timer");
  await vi.waitFor(() => expect(out).toHaveLength(3));
  pipe.emit("message", { channel, type: "session", revision: 2, online: true, token: null });
  pipe.emit("message", { ...out[2], online: true });
  await reconnect;
  expect(receiver).not.toHaveBeenCalled();
  pipe.emit("message", { channel, type: "session", revision: 3, online: false, token });
  await vi.waitFor(() => expect(out).toHaveLength(4));
  pipe.emit("message", { ...out[3], online: true });
  await vi.waitFor(() => expect(rows()).toHaveLength(2));
  expect(errors).toEqual([]);
  bridge!.dispose();
});
it("rejects expired local authority even if the profile is still active", async () => {
  const proof = verifyScheduleLogin(token)!;
  expect(proof.isCurrent()).toBe(true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 25 * H);
  expect(proof.isCurrent()).toBe(false);
  expect(verifyScheduleLogin(token)).toBeUndefined();
});

it("sleeps with zero plans, arms one bounded timer for 100 future items and cleans up", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await connect();
  expect(vi.getTimerCount()).toBe(0);
  for (let n = 0; n < 100; n++) plan();
  const sql = vi.spyOn(db, "prepare");
  await host.wake("change");
  expect(sql.mock.calls.length).toBeLessThan(8);
  expect(vi.getTimerCount()).toBe(1);
  now = at - H / 2;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(rows()).toEqual([]);
  expect(vi.getTimerCount()).toBe(1);
  host.stop();
  expect(vi.getTimerCount()).toBe(0);
  sql.mockRestore();
});
it("coalesces four offline slots under competing SQLite owners and does not replay on rollback of time", async () => {
  const p = plan(),
    second = makeHost(other);
  let entered = 0,
    delivered = 0;
  const barrier = Promise.withResolvers<void>();
  const handler = async ({ commit }: Offer) => {
    if (++entered === 2) barrier.resolve();
    await barrier.promise;
    commit({ kind: "reminder" });
    delivered++;
  };
  try {
    await host.setReceiver("reminder", handler);
    await second.setReceiver("reminder", handler);
    await connect();
    await connect(second);
    now = at + 91 * H;
    await Promise.all([host.wake("resume"), host.wake("network"), second.wake("resume")]);
    expect(delivered).toBe(1);
    expect(rows()).toMatchObject([{ from_at: at, scheduled_at: at + 72 * H }]);
    expect(repo.get(session.owner, p.id).nextAt).toBe(at + 96 * H);
    now = at;
    await host.wake("timer");
    expect(delivered).toBe(1);
  } finally {
    second.stop();
  }
});
it("rolls back a failing cursor update and isolates the other plan", async () => {
  const p = plan();
  plan();
  db.exec(`CREATE TRIGGER fail_cursor BEFORE UPDATE OF next_at ON schedule_plans
    WHEN old.id='${p.id}' BEGIN SELECT RAISE(ABORT,'injected fault'); END`);
  await host.setReceiver("reminder", async (o) => o.commit({ kind: "reminder" }));
  now = at;
  await connect();
  expect(errors).toHaveLength(1);
  expect(rows()).toHaveLength(1);
  expect(repo.get(session.owner, p.id).nextAt).toBe(at);
  db.exec("DROP TRIGGER fail_cursor");
  await host.wake("resume");
  expect(rows()).toHaveLength(2);
});
it("rechecks expiry on reconnect and never starts a model for an expired slot", async () => {
  plan("report", { kind: "calendar", frequency: "WEEKLY" });
  const receiver = vi.fn(async (_: Offer) => {
    throw new Error("expired");
  });
  await host.setReceiver("report", receiver);
  now = at;
  await connect();
  expect(rows()).toEqual([]);
  now += 24 * H + 1;
  await host.setOnline(true);
  expect(rows()).toMatchObject([{ decision: "expired" }]);
  expect(receiver).not.toHaveBeenCalled();
});
it("delivers a short-delay timer exactly once and leaves late one-shot work for confirmation", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const p = plan("reminder", { kind: "once" });
  plan("report", { kind: "once" });
  await host.setReceiver("reminder", async (o) => o.commit({ kind: "reminder" }));
  now = at - 250;
  await connect();
  now = at + 61_000;
  await vi.advanceTimersByTimeAsync(250);
  await host.wake("resume");
  expect(
    rows()
      .map((r) => r.decision)
      .sort(),
  ).toEqual(["confirm", "reminder"]);
  expect(repo.get(session.owner, p.id).state).toBe("ended");
  expect(vi.getTimerCount()).toBe(0);
});
it("keeps explicitly skipped dates consumed after pause, edits and another skip", () => {
  const p = plan();
  const change = (v: number, action: "skip" | "pause" | "resume" | "edit", everyMs = 24 * H) =>
    repo.change(p.owner, p.id, v, action, now, {
      ...p.definition,
      rule: { kind: "interval", start, zone: "Asia/Shanghai", everyMs },
    });
  change(1, "skip");
  change(2, "pause");
  expect(change(3, "resume").nextAt).toBe(at + 24 * H);
  change(4, "edit", 12 * H);
  expect(change(5, "edit").nextAt).toBe(at + 24 * H);
  expect(change(6, "skip").nextAt).toBe(at + 48 * H);
});
it.each(["pause", "switch", "logout", "stop"] as const)(
  "invalidates a prepared callback on %s",
  async (action) => {
    const p = plan();
    const gate = Promise.withResolvers<void>(),
      ready = Promise.withResolvers<void>();
    await host.setReceiver("reminder", async (o) => {
      ready.resolve();
      await gate.promise;
      o.commit({ kind: "reminder" });
    });
    await host.start();
    now = at;
    await host.wake("timer");
    expect(rows()).toEqual([]);
    const work = host.setSession(session);
    await ready.promise;
    if (action === "pause") repo.change(p.owner, p.id, 1, "pause", now);
    if (action === "switch") void host.setSession(account().session);
    if (action === "logout") void host.setSession(undefined);
    if (action === "stop") host.stop();
    gate.resolve();
    await work;
    expect(rows()).toEqual([]);
  },
);
it("binds inside a real Run transaction, rolls back before commit, and skips waiting approval", async () => {
  const p = plan("report");
  const thread = threadService.createThread({ userId: p.owner, title: "scheduled" });
  let rollback = true;
  await host.setOnline(true);
  await host.setReceiver("report", async (o) => {
    db.transaction(() => {
      const run = agentRunRepository.create({
        userId: p.owner,
        threadId: thread.id,
        assistantMessageId: randomUUID(),
        assistantParentId: randomUUID(),
        goal: createAgentGoal("test"),
        runtimeInput: { messages: [], durableCandidate: true },
      });
      o.commit({ kind: "admitted", threadId: thread.id, runId: run.id });
      if (rollback) throw new Error("after binding");
      agentRunRepository.update(run.id, { status: "waiting_approval" });
    }).immediate();
  });
  now = at + 19 * H;
  await connect();
  expect(rows()).toEqual([]);
  expect(repo.get(p.owner, p.id).nextAt).toBe(at);
  rollback = false;
  await host.wake("resume");
  expect(rows(), String(errors)).toMatchObject([{ scheduled_at: at, decision: "admitted" }]);
  const restarted = makeHost(other);
  now = at + 24 * H;
  try {
    await connect(restarted);
    expect(rows().map((x) => x.decision)).toEqual(["admitted", "overlap"]);
  } finally {
    restarted.stop();
  }
});
it("deduplicates manual requests through Fastify without moving the automatic cursor", async () => {
  const p = plan();
  await connect();
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(schedules, { scheduler: host });
  const send = () =>
    app.inject({
      method: "POST",
      url: "/schedules/" + p.id + "/run-now",
      headers: { authorization: "Bearer " + token },
      payload: { version: 1, requestId: "button" },
    });
  try {
    expect((await send()).statusCode).toBe(409);
    await host.setReceiver("reminder", async (o) => o.commit({ kind: "reminder" }));
    const calls = await Promise.all([send(), send(), send()]);
    expect(calls.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(new Set(calls.map((r) => r.json().data.id)).size).toBe(1);
    expect(rows()).toMatchObject([{ scheduled_at: null, request_id: "button" }]);
    expect(repo.get(p.owner, p.id).nextAt).toBe(at);
  } finally {
    await app.close();
  }
});
it("does not let a deferred preflight starve an unrelated reminder or a timer", async () => {
  const slow = plan("report");
  plan("reminder", { kind: "once" });
  const gate = Promise.withResolvers<void>(),
    fast = Promise.withResolvers<void>();
  host.setReceiver("report", async (o) => {
    await gate.promise;
    o.commit({ kind: "failed" });
  });
  host.setReceiver("reminder", async (o) => {
    o.commit({ kind: "reminder" });
    fast.resolve();
  });
  await host.setOnline(true);
  now = at;
  const work = connect();
  await fast.promise;
  expect(rows().map((r) => r.decision)).toEqual(["reminder"]);
  host.stop();
  gate.resolve();
  await work;
  expect(repo.get(session.owner, slow.id).nextAt).toBe(at);
});
it("advances beyond a consumed merged slot after a change in cadence", async () => {
  const p = plan();
  repo.change(p.owner, p.id, 1, "skip", now);
  repo.change(p.owner, p.id, 2, "edit", now, {
    ...p.definition,
    rule: { kind: "interval", start: "2026-12-25T17:30:00+08:00", zone: "Asia/Shanghai", everyMs: H / 2 },
  });
  const handle = vi.fn(async (o: Offer) => o.commit({ kind: "reminder" }));
  await host.setReceiver("reminder", handle);
  now = at;
  await connect();
  expect(handle).not.toHaveBeenCalled();
  expect(repo.get(p.owner, p.id).nextAt).toBe(at + H / 2);
  expect(rows()).toHaveLength(1);
});
it("allows one explicit confirmation after an overdue once and rejects a different second request", async () => {
  const p = plan("report", { kind: "once" });
  const thread = threadService.createThread({ userId: p.owner, title: "confirmation" });
  now = at + H;
  await host.setOnline(true);
  await host.setReceiver("report", async (o) =>
    db
      .transaction(() => {
        const run = agentRunRepository.create({
          userId: p.owner,
          threadId: thread.id,
          assistantMessageId: randomUUID(),
          assistantParentId: randomUUID(),
          goal: createAgentGoal("test"),
          runtimeInput: { messages: [], durableCandidate: true },
        });
        o.commit({ kind: "admitted", threadId: thread.id, runId: run.id });
      })
      .immediate(),
  );
  await connect();
  expect(rows()).toMatchObject([{ decision: "confirm" }]);
  const cmd = { id: p.id, version: 1, requestId: "confirm" };
  const result = await host.runNow(p.owner, cmd);
  expect(result.decision).toBe("admitted");
  expect(await host.runNow(p.owner, cmd)).toEqual(result);
  await expect(host.runNow(p.owner, { ...cmd, requestId: "another" })).rejects.toThrow();
  expect(repo.get(p.owner, p.id).state).toBe("ended");
  expect(rows()).toHaveLength(2);
});
it("serializes competing background admissions but ignores non-scheduled chat", async () => {
  plan("report");
  plan("report");
  function newRun() {
    const thread = threadService.createThread({ userId: session.owner, title: "test" });
    return agentRunRepository.create({
      userId: session.owner,
      threadId: thread.id,
      assistantMessageId: randomUUID(),
      assistantParentId: randomUUID(),
      goal: createAgentGoal("report"),
      runtimeInput: { messages: [], durableCandidate: true },
    });
  }
  newRun();
  await host.setOnline(true);
  await host.setReceiver("report", async (o) =>
    db
      .transaction(() => {
        const run = newRun();
        o.commit({ kind: "admitted", threadId: run.threadId, runId: run.id });
      })
      .immediate(),
  );
  now = at;
  await connect();
  expect(rows()).toHaveLength(1);
  agentRunRepository.update(String(rows()[0].run_id), { status: "completed" });
  await host.wake("settled");
  expect(rows()).toHaveLength(2);
});

// Same transport as the managed desktop child, without a renderer or network.
async function offlineDesktop() {
  const channel = "mira:schedule:v1";
  const out: Array<Record<string, unknown>> = [];
  const pipe = Object.assign(new EventEmitter(), {
    connected: true,
    send: (value: Record<string, unknown>) => Boolean(out.push(value)),
  });
  registerScheduleExecution(host);
  attachScheduleIpc(host, pipe as unknown as Parameters<typeof attachScheduleIpc>[1]);
  expect(out.shift()).toEqual({ channel, type: "ready" });
  const send = (type: string, fields: object, revision = 1) =>
    pipe.emit("message", { channel, type, online: false, revision, ...fields });
  send("session", { token });
  await host.start();
  return { out, send, channel };
}

it("claims an offline reminder once without exposing the text or retrying a missing IPC receipt", async () => {
  const p = plan();
  const { out, send, channel } = await offlineDesktop();
  now = at;
  await Promise.all([host.wake("resume"), host.wake("timer"), host.wake("network")]);
  await host.wake("resume");
  expect(errors).toEqual([]);
  expect(rows()).toMatchObject([{ decision: "reminder", run_id: null, thread_id: null }]);
  expect(out).toEqual([{ channel, type: "notify", revision: 1, id: expect.any(String), event: "reminder" }]);
  const { id } = out[0];
  const status = () => db.prepare("SELECT status FROM schedule_deliveries WHERE id=?").pluck().get(id);
  expect(status()).toBe("unknown");
  expect(db.prepare("SELECT count(*) FROM agent_runs").pluck().get()).toBe(0);
  expect(db.prepare("SELECT count(*) FROM threads").pluck().get()).toBe(0);
  send("receipt", { id, status: "invented" });
  expect(status()).toBe("unknown");
  send("receipt", { id, status: "submitted" });
  expect(status()).toBe("submitted");
  send("receipt", { id, status: "opened" });
  send("receipt", { id, status: "opened" });
  expect(status()).toBe("opened");
  expect(out.slice(1)).toEqual([
    { channel, type: "open", revision: 1, planId: p.id, occurrenceId: rows()[0].id },
  ]);
  now += 24 * H;
  await host.wake("timer");
  const next = out[2].id;
  send("session", { token: account().token }, 2);
  send("receipt", { id: next, status: "opened" }, 1);
  send("receipt", { id: next, status: "opened" }, 2);
  expect(out).toHaveLength(3);
  expect(db.prepare("SELECT status FROM schedule_deliveries WHERE id=?").pluck().get(next)).toBe("unknown");
  host.stop();
  host = makeHost(db);
  expect((await offlineDesktop()).out).toEqual([]);
  expect(rows()).toHaveLength(2);
});

it("sends only the confirmation notice when silent, expired and overdue work coincide", async () => {
  const silent = plan();
  repo.change(silent.owner, silent.id, silent.version, "edit", now, {
    ...silent.definition,
    notification: "silent",
  });
  const expired = plan("reminder", { kind: "once" });
  const confirm = plan("report", { kind: "once" });
  now = at + 25 * H;
  const { out } = await offlineDesktop();
  expect(out).toMatchObject([{ type: "notify", event: "confirm" }]);
  const lookup = db.prepare(`SELECT o.decision, d.status FROM schedule_occurrences o
    LEFT JOIN schedule_deliveries d ON d.occurrence_id=o.id WHERE o.plan_id=?`);
  expect(lookup.get(silent.id)).toEqual({ decision: "reminder", status: "silent" });
  expect(lookup.get(expired.id)).toEqual({ decision: "expired", status: null });
  expect(lookup.get(confirm.id)).toEqual({ decision: "confirm", status: "unknown" });
  expect(errors).toEqual([]);
});

it("keeps the original reminder available to its owner after delivery failure and plan edits", async () => {
  const p = plan();
  now = at;
  const { out, send } = await offlineDesktop();
  const id = out[0].id;
  send("receipt", { id, status: "submitted" });
  send("receipt", { id, status: "failed" });
  send("receipt", { id, status: "opened" });
  expect(out).toHaveLength(1);
  repo.change(p.owner, p.id, p.version, "edit", now, {
    ...p.definition,
    title: "new title",
    instructions: "new content",
  });
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(schedules, { scheduler: host });
  const get = (url: string, auth = token) =>
    app.inject({ method: "GET", url, headers: { authorization: "Bearer " + auth } });
  try {
    const occurrence = rows()[0].id;
    const url = "/schedules/" + p.id + "/occurrences/" + occurrence;
    const snapshot = {
      id: occurrence,
      planId: p.id,
      version: p.version,
      title: p.definition.title,
      reminder: p.definition.instructions,
      status: "reminder",
      delivery: { event: "reminder", status: "failed" },
    };
    expect((await get("/schedules/results")).json().data.results).toMatchObject([snapshot]);
    expect((await get(url)).json().data).toMatchObject(snapshot);
    const other = account();
    expect((await get("/schedules/results", other.token)).json().data.results).toEqual([]);
    expect((await get(url, other.token)).statusCode).toBe(404);
  } finally {
    await app.close();
  }
});
