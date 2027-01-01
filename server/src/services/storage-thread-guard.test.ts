import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { finishAgentRunControl, startAgentRunControlLease } from "@/agent/run-control";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { initializeChannelTables } from "@/integrations/pi-channel/bindings";
import { deleteSettledThreadData, protectedThreadIds } from "./storage-thread-guard";

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "file::memory:");
  resetDatabaseClients();
  const db = getSqlite();
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY);
    CREATE TABLE roles(id TEXT PRIMARY KEY);
    CREATE TABLE knowledge_bases(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES (1),(2);`);
  initializeThreadDatabase();
});

afterEach(() => {
  resetDatabaseClients();
  vi.unstubAllEnvs();
});

function thread(id: string, owner = 1) {
  getSqlite().prepare("INSERT INTO threads(id,user_id) VALUES (?,?)").run(id, owner);
}

function run(id: string, state: string, threadId = id, owner = 1) {
  getSqlite().prepare(`INSERT INTO agent_runs(id,thread_id,user_id,status,goal_json,trace_id)
    VALUES (?,?,?,?,'{}','test')`).run(id, threadId, owner, state);
}

test("preview is read-only and protects recoverable runs, including a driver still closing", () => {
  const busy = ["queued","running","waiting_approval","waiting_user"];
  for (const id of [...busy,"cancelled","failed","completed","blocked"]) {
    thread(id);
    run(id, id);
  }
  thread("another", 2);
  run("another", "running", "another", 2);
  const lease = startAgentRunControlLease("cancelled");
  getSqlite().pragma("query_only=ON");
  try {
    expect(protectedThreadIds(1)).toEqual(new Set([...busy, "cancelled"]));
    expect(protectedThreadIds(2)).toEqual(new Set(["another"]));
  } finally {
    finishAgentRunControl("cancelled", lease.leaseId);
  }
  expect(protectedThreadIds(1)).toEqual(new Set(busy));
});

test("paused source and historical report remain live references, including across accounts", () => {
  const db = getSqlite();
  initializeScheduleDatabase();
  thread("source");
  thread("report");
  thread("free");
  thread("foreign", 2);
  run("report", "completed");
  const plan = db.prepare(`INSERT INTO schedule_plans(id,owner,installation,request_id,request_hash,definition,state,created_at,updated_at)
    SELECT ?,?,id,'x','h',?,'paused',0,0 FROM schedule_installation`);
  for (const [id, owner] of [["source",1],["foreign",2]]) {
    plan.run(id, owner, JSON.stringify({workspace: {source: {threadId: id}}}));
  }
  db.exec(`INSERT INTO schedule_occurrences(id,owner,plan_id,version,scheduled_at,recorded_at,decision,thread_id,run_id)
    VALUES ('event',1,'source',1,1,1,'admitted','report','report')`);
  expect(protectedThreadIds(1)).toEqual(new Set(["source","report"]));
  expect(protectedThreadIds(2)).toEqual(new Set(["foreign"]));
  db.exec("UPDATE schedule_plans SET definition='broken' WHERE owner=1");
  expect(() => protectedThreadIds(1)).toThrow();
});

test("unresolved remote append, active device workspace and pending delivery are protected", () => {
  const db = getSqlite();
  initializeChannelTables();
  for (const id of ["remote","old","device","outbox","channel","delivery"]) thread(id);
  db.exec(`INSERT INTO messages(id,thread_id,role,content,metadata) VALUES
    ('a','remote','user','','{"remoteAppend":{"status":"pending"}}'),
    ('b','old','user','','{"remoteAppend":{"status":"pending"}}'),
    ('c','old','assistant','','{}'),('d','outbox','assistant','','{}');
    INSERT INTO remote_thread_workspaces(thread_id,user_id,account_id,host_id,mobile_device_id)
      VALUES ('device',1,'account','host','mobile');
    INSERT INTO notification_outbox(installation_id,canonical_message_id,source_id,next_attempt_at,expires_at)
      VALUES ('install','d','source','soon','later');
    INSERT INTO pi_channel_bindings(id,user_id,channel,instance_id,kind,chat_id,topic_id,sender_id,thread_id)
      VALUES ('binding',1,'qq','i','direct','chat','','user','channel');
    INSERT INTO pi_channel_deliveries(id,user_id,run_id,thread_id,binding_id,kind,state)
      VALUES ('notice',1,'r','delivery','binding','reply','unknown');`);
  expect(protectedThreadIds(1)).toEqual(new Set(["remote","device","outbox","channel","delivery"]));
});

test("a late run blocks cleanup, rollback restores data, and a settled deletion touches only its owner's runs", () => {
  const db = getSqlite();
  thread("target");
  thread("other", 2);
  run("completed", "completed", "target");
  run("other", "failed", "other", 2);
  const runIds = () => db.prepare("SELECT id FROM agent_runs ORDER BY id").pluck().all();
  const clean = db.transaction((uid: number) => deleteSettledThreadData(uid, "target"));
  expect(protectedThreadIds(1).size).toBe(0);
  run("late", "queued", "target");
  expect(protectedThreadIds(1).has("target")).toBe(true);
  expect(() => clean(1)).toThrow();
  expect(runIds()).toEqual(["completed","late","other"]);
  db.exec("UPDATE agent_runs SET status='cancelled' WHERE id='late'");
  expect(() => clean(2)).toThrow();
  expect(() => db.transaction(() => {
    deleteSettledThreadData(1,"target");
    expect(runIds()).toEqual(["other"]);
    throw new Error("rollback");
  })()).toThrow("rollback");
  expect(runIds()).toEqual(["completed","late","other"]);
  clean(1);
  expect(runIds()).toEqual(["other"]);
  expect(db.prepare("SELECT count(*) FROM threads").pluck().get()).toBe(2);
});
