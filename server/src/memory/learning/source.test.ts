import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSqlite } from "@/db";
import { closeMemoryRoutes, openMemoryRoutes, seedTurn } from "@/test-support/memory-routes";
import { issuePreferenceGrant } from "../preference-candidate";
import { evidenceSupport, readObservation, readSinglePreference } from "./source";

it("counts messages, conversations and original local dates independently of replays", () => {
  const first = {
    threadId: "a", userMessageId: "one", timeZone: "Asia/Shanghai",
    occurredAt: Date.parse("2026-12-27T15:59:59.999Z"),
  };
  const replay = { ...first, threadId: "branch", occurredAt: first.occurredAt + 1 };
  const second = { ...first, threadId: "b", userMessageId: "two" };
  const third = { ...first, userMessageId: "three", occurredAt: first.occurredAt + 1 };
  expect(evidenceSupport([first, replay])).toEqual({ messages: 1, days: 1, conversations: 1 });
  expect(evidenceSupport([first, second])).toEqual({ messages: 2, days: 1, conversations: 2 });
  expect(evidenceSupport([first, third])).toEqual({ messages: 2, days: 2, conversations: 1 });
  expect(evidenceSupport([first, second, third, replay])).toEqual({ messages: 3, days: 2, conversations: 2 });
  expect(evidenceSupport([first, { ...third, timeZone: "UTC" }]).days).toBe(1);
});

let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;
vi.mock("@/memory/runtime.js", () => ({ get memoryService() { return fixture.service; } }));
const bare = "以后周报标题附上🌿和原始链接";
const text = "我喜欢周报标题附上🌿和原始链接";
const created = "2026-12-27T15:59:59.999Z";

function seed(content = text, scope: Record<string, unknown> = {}) {
  const { owner, service } = fixture;
  const { target, parent, assistant } = seedTurn(owner, service, content, scope);
  const { runId } = target;
  const epoch = randomUUID();
  const binding = issuePreferenceGrant(epoch, parent, content)?.grant ?? "wrong";
  const db = getSqlite();
  const answer = { kind: "run_outcome", id: "outcome:" + runId, status: "answered" };
  const setParts = (...values: unknown[]) =>
    db.prepare("UPDATE messages SET parts_json=? WHERE id=?").run(
      JSON.stringify(values.map(value => ({ type: "data", name: "durable-activity", value }))), assistant,
    );
  db.prepare("UPDATE messages SET created_at=?,parts_json=? WHERE id=?")
    .run(created, JSON.stringify([{ type: "text", text: content }]), parent);
  db.prepare("UPDATE messages SET metadata=? WHERE id=?").run(JSON.stringify({
    agent: { runId, status: "completed", runtime: "durable" }, lineage: { parentId: parent },
  }), assistant);
  setParts(answer);
  db.prepare(`UPDATE agent_runs SET status='completed', observation_binding=?,
    runtime_input_json=json_set(runtime_input_json,'$.desktopOrigin',json('true')) WHERE id=?`)
    .run(binding, runId);
  const read = () => readObservation(runId, epoch, binding, owner);
  return { parent, assistant, runId, epoch, binding, read, answer, setParts };
}

describe("revalidating the original answered turn", () => {
  beforeEach(async () => {
    fixture = await openMemoryRoutes("observation-source");
    await fixture.service.setAutoRemember(fixture.owner, true);
  });
  afterEach(() => closeMemoryRoutes(fixture.app, fixture.root));

  it("binds the exact fragment, owner, time and revision independently of a spent marker", () => {
    const raw = "  " + text + " ";
    const { parent, runId, epoch, binding, read } = seed(raw);
    const { owner } = fixture;
    expect(read()).toMatchObject({
      userId: owner, threadId: "thread", userMessageId: parent, text,
      occurredAt: Date.parse(created), revision: expect.stringMatching(/^[a-f0-9]{64}$/),
      fragment: { start: 2, end: 2 + text.length },
    });
    expect(readObservation(runId, epoch, binding, owner + 1)).toBeUndefined();
    expect(readObservation(runId, "later", binding, owner)).toBeUndefined();
    expect(readObservation(runId, epoch, issuePreferenceGrant(epoch, parent, text)!.grant, owner)).toBeUndefined();
  });

  it("rechecks the old wire digest against current scope and the original pinned speaker", () => {
    const { service, owner } = fixture;
    const singleEpoch = service.accessState(owner).learningEpoch!;
    const db = getSqlite();
    for (const [content, globalDirective, speaker, permitted] of [
      [text, false, null, true],
      [bare, false, null, false],
      ["以后你管我叫小船", false, null, false],
      ["以后你管我叫小船，周报先给结论", false, null, false],
      ["以后所有人格都叫我小船", true, null, false],
      ["我喜欢云帆按日期排序", false, "云帆", false],
    ] as const) {
      const { runId, parent, epoch } = seed(content);
      const revision = createHash("sha256").update(content).digest("hex");
      const old = { userMessageId: parent, revision, scope: "shared", globalDirective,
        fragment: { start: 0, end: content.length } };
      const digest = (e: string) => createHash("sha256").update(JSON.stringify([e, old])).digest("hex");
      const binding = digest(epoch), grant = digest(singleEpoch);
      db.prepare("UPDATE agent_runs SET observation_binding=?, preference_grant=?, " +
        "runtime_input_json=json_set(runtime_input_json,'$.roleBinding.name',?) WHERE id=?")
        .run(binding, grant, speaker, runId);
      expect(readSinglePreference(runId, grant)?.text).toBe(permitted ? content : undefined);
      expect(readObservation(runId, epoch, binding, owner)?.text).toBe(permitted ? content : undefined);
    }
  });

  it("blocks competing single-turn learning when the same subject has an active constraint", async () => {
    const { service, owner } = fixture;
    await service.change(owner, {
      operationId: randomUUID(), action: "create", kind: "constraint", content: "周报禁止附链接",
    });
    const { parent, runId } = seed();
    const { grant } = issuePreferenceGrant(service.accessState(owner).learningEpoch!, parent, text)!;
    getSqlite().prepare("UPDATE agent_runs SET preference_grant=? WHERE id=?").run(grant, runId);
    expect(readSinglePreference(runId, grant)).toBeUndefined();
  });

  it("admits a related current preference only for comparison and never restores a withdrawn topic", async () => {
    const { service, owner } = fixture;
    const record = await service.change(owner, {
      operationId: randomUUID(), action: "create", kind: "preference", content: "以后周报先给结论",
    });
    const { parent, runId, read } = seed();
    const { grant } = issuePreferenceGrant(service.accessState(owner).learningEpoch!, parent, text)!;
    getSqlite().prepare("UPDATE agent_runs SET preference_grant=? WHERE id=?").run(grant, runId);
    expect(readSinglePreference(runId, grant)).toBeUndefined();
    expect(read()?.text).toBe(text);
    expect(service.processedTurns(owner, "thread").size).toBe(0);
    await service.change(owner, {
      operationId: randomUUID(), action: "forget", id: record.id, expectedVersion: 1,
    });
    expect(read()).toBeUndefined();
  });

  it("does not turn non-owner or persona-specific inputs into shared evidence", () => {
    for (const scope of [
      { audience: "shared" }, { audience: "owner" }, { userId: fixture.owner + 1 },
      { temporary: true }, { child: true }, { scheduled: true }, { disabled: true }, { knowledgeBaseId: "kb" },
    ]) expect(seed(text, scope).read(), JSON.stringify(scope)).toBeUndefined();
    for (const other of [
      "以后叫我小船", "以后只有希尔薇叫我小船", "以后所有人格都叫我小船",
      "以后叫我小船，周报先给结论", "以后如果出差再写周报", "以后转述他说的话", "以后周报引用「原文」",
    ]) expect(seed(other).read(), other).toBeUndefined();
    const { runId, read } = seed();
    getSqlite().prepare("UPDATE agent_runs SET runtime_input_json=json_remove(runtime_input_json,'$.desktopOrigin') WHERE id=?")
      .run(runId);
    expect(read()).toBeUndefined();
  });

  it("requires an answered outcome and rejects failed tools, explicit actions and local-only replies", () => {
    const { read, runId, assistant, answer, setParts } = seed();
    for (const status of ["failed", "cancelled", "blocked"]) {
      setParts({ ...answer, status });
      expect(read()).toBeUndefined();
    }
    setParts(answer, { kind: "tool", toolId: "memory", status: "completed" });
    expect(read()).toBeUndefined();
    setParts(answer, { kind: "tool", toolId: "read", status: "failed" });
    expect(read()).toBeUndefined();
    setParts(answer, { kind: "tool", toolId: "read", status: "completed" });
    expect(read()?.text).toBe(text);
    getSqlite().prepare("INSERT INTO local_message_answers VALUES (?,?,?)").run(assistant, runId, "local reply");
    expect(read()).toBeUndefined();
  });

  it("keeps a registered source through regeneration only while a clean answer survives", () => {
    const { service, owner } = fixture;
    const { runId, assistant, epoch, binding, parent, read } = seed();
    const db = getSqlite();
    const live = () => readObservation(runId, epoch, binding, owner, service.projectionState(owner));
    const retry = randomUUID(), reply = randomUUID();
    db.prepare(`INSERT INTO agent_runs
        (id,user_id,thread_id,goal_json,status,trace_id,assistant_parent_id,assistant_message_id,runtime_input_json)
      SELECT ?,user_id,thread_id,goal_json,status,?,assistant_parent_id,?,runtime_input_json
      FROM agent_runs WHERE id=?`).run(retry, retry, reply, runId);
    db.prepare(`INSERT INTO messages(id,thread_id,role,content,metadata,parts_json)
      SELECT ?,thread_id,role,content,replace(metadata,?,?),replace(parts_json,?,?) FROM messages WHERE id=?`)
      .run(reply, runId, retry, runId, retry, assistant);
    db.prepare("UPDATE messages SET parts_json='[]' WHERE id=?").run(assistant);
    expect(live()).toBeUndefined();
    db.prepare("DELETE FROM messages WHERE id=?").run(assistant);
    expect(read()).toBeUndefined();
    expect(live()).toMatchObject({ userMessageId: parent, assistantMessageId: assistant });
    db.prepare("INSERT INTO local_message_answers VALUES (?,?,?)").run(reply, retry, "local");
    expect(live()).toBeUndefined();
    db.prepare("DELETE FROM messages WHERE id=?").run(reply);
    expect(live()).toBeUndefined();
  });

  it("does not revive the old binding after editing back or reinserting the same message", () => {
    const edit = seed();
    const update = getSqlite().prepare("UPDATE messages SET content=? WHERE id=?");
    update.run("changed", edit.parent);
    update.run(text, edit.parent);
    expect(edit.read()).toBeUndefined();
    const copy = seed();
    const db = getSqlite();
    db.prepare("DELETE FROM messages WHERE id=?").run(copy.parent);
    db.prepare("INSERT INTO messages(id,thread_id,role,content,parts_json,created_at) VALUES (?,'thread','user',?,?,?)")
      .run(copy.parent, text, JSON.stringify([{ type: "text", text }]), created);
    expect(copy.read()).toBeUndefined();
  });
});
