import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MemoryChatView } from "@ui-chat-mira/core";
import { getSqlite } from "@/db";
import { setRoleEnabled } from "@/db/role-lifecycle";
import { captureRole } from "@/services/role-admission";
import { rolePreferencesService as settings } from "@/services/role-preferences.service";
import { editPersonaSelection } from "@/services/role-selection";
import { roleService } from "@/services/role.service";
import {
  account, closeMemoryRoutes, openMemoryRoutes, openMemoryService, seedTurn,
} from "@/test-support/memory-routes";
import { executeMemoryAction } from "./chat-action";
import { withMemoryDatabase } from "./memory-versions";

let f: Awaited<ReturnType<typeof openMemoryRoutes>>;
let a: string, b: string;
vi.mock("@/memory/runtime.js", () => ({ get memoryService() { return f.service; } }));
const create = (name: string) => roleService.createRole({ userId: f.owner, name, status: "active" }).id;
const select = (roleId: string, expectedGeneration: number) =>
  editPersonaSelection(f.owner, { roleId, expectedGeneration }, "thread");
const read = (id: string) => settings.get(id, f.owner)!;
const facts = () => f.service.projectionState(f.owner).current.map(r => r.content);
const restart = () => { f.service = openMemoryService(f.root); };
const memorySQL = (sql: string) => withMemoryDatabase(f.root, f.owner, db => db.exec(sql));

beforeEach(async () => {
  f = await openMemoryRoutes("chat-preferences");
  a = create("知薇");
  b = create("希尔薇");
  select(a, 0);
});
afterEach(() => closeMemoryRoutes(f.app, f.root));

async function turn(text = "以后叫我小船", roleId: string | null = a) {
  const { target, parent } = seedTurn(f.owner, f.service, text);
  const role = roleId ? captureRole(f.owner, "thread", roleId, true) : null;
  getSqlite().prepare(
    "UPDATE agent_runs SET runtime_input_json=json_patch(runtime_input_json,?) WHERE id=?",
  ).run(JSON.stringify({
    desktopOrigin: true, roleBinding: role?.binding, persona: role?.snapshot,
  }), target.runId);
  const invoke = () => executeMemoryAction({ ...target, userId: f.owner }, {
    action: "remember", content: "模型不能决定称呼或目标",
  });
  const post = (cmd: string, token?: string, choice?: string, headers = f.user.headers) =>
    f.app.inject({ method: "POST", url: "/memory/chat/" + cmd, headers, payload: { target, token, choice } });
  const view = async (cmd = "open", token?: string, choice?: string): Promise<MemoryChatView> => {
    const response = await post(cmd, token, choice);
    expect(response.statusCode, response.body).toBe(200);
    return response.json().data;
  };
  const rows = async (...args: Parameters<typeof view>) => (await view(...args)).preferences!;
  await invoke();
  return { post, view, rows, invoke, parent, target };
}

it("binds a named local target, blocks forged widening, and undoes only its latest write", async () => {
  const t = await turn("以后只有希尔薇叫我小船");
  const [item] = await t.rows();
  expect(item).toMatchObject({ scope: "persona", persona: "希尔薇", state: "pending" });
  expect((await t.post("select", item.token, "shared")).statusCode).toBe(400);
  expect((await t.post("select", item.token, "persona", account().headers)).statusCode).toBe(404);
  expect(await t.rows("apply", item.token)).toEqual([item]);
  expect(await t.rows("confirm", item.token)).toEqual([item]);
  const apply = () => t.rows("select", item.token, "persona");
  const [first, second] = await Promise.all([apply(), apply()]);
  expect(first).toEqual(second);
  expect(first[0]).toMatchObject({ state: "done", scope: "persona" });
  expect(read(b)).toMatchObject({ revision: 1, address: { mode: "custom", text: "小船" } });
  expect(read(a).revision).toBe(0);
  expect(facts()).toEqual([]);
  restart();
  expect(await apply()).toEqual(first);
  const undo = () => t.rows("undo", first[0].token);
  expect((await undo())[0].state).toBe("undone");
  expect((await undo())[0].state).toBe("undone");
  expect(read(b)).toEqual({ personaId: b, revision: 2 });
});

it("never commits a global request until the owner chooses its scope", async () => {
  const t = await turn("所有人格都叫我小船");
  const [item] = await t.rows();
  expect(item).toMatchObject({ scope: "choose", state: "pending" });
  expect(await t.rows("apply", item.token)).toEqual([item]);
  expect(await t.rows("confirm", item.token)).toEqual([item]);
  expect(facts()).toEqual([]);
  restart();
  const [done] = await t.rows("select", item.token, "shared");
  expect(done).toMatchObject({ scope: "shared", state: "done" });
  expect(facts()).toEqual(["所有人格都叫我小船"]);
  expect(read(a).revision).toBe(0);
});

it("rechecks the roster before letting an owner approve an independent mixed fragment", async () => {
  const t = await turn("以后叫我小船，云帆按照日期排序");
  const [, shared] = await t.rows();
  expect(shared).toMatchObject({ scope: "shared", state: "pending" });
  create("云帆");
  expect((await t.view("select", shared.token, "shared")).state).toBe("expired");
  const next = await turn("以后叫我小船，云帆按照日期排序");
  expect((await next.view()).state).toBe("none");
  expect(facts()).toEqual([]);
  expect(read(a).revision).toBe(0);
});

it("keeps local overrides when a shared default is selected and undoes via the version store", async () => {
  settings.update(a, f.owner, 0, { address: { mode: "none" } });
  const t = await turn();
  const [item] = await t.rows();
  expect(item).toMatchObject({ scope: "choose", content: "叫我小船", persona: "知薇" });
  const [done] = await t.rows("select", item.token, "shared");
  expect(done).toMatchObject({ state: "done", scope: "shared" });
  expect(done.persona).toBeUndefined();
  expect(facts()).toEqual(["叫我小船"]);
  expect(read(a)).toMatchObject({ revision: 1, address: { mode: "none" } });
  restart();
  expect(await t.rows("select", item.token, "persona")).toEqual([done]);
  expect((await t.rows("undo", done.token))[0].state).toBe("undone");
  expect(facts()).toEqual([]);
  expect(read(a).revision).toBe(1);
});

it("does not persist settings or consume the turn for temporary choices and cancellation", async () => {
  for (const cmd of ["once", "cancel"]) {
    const t = await turn();
    const [item] = await t.rows();
    const [result] = await t.rows(cmd, item.token);
    expect(result.state).toBe(cmd === "once" ? "once" : "cancelled");
    expect(result.token).toBeUndefined();
    expect(await t.rows("select", item.token, "shared")).toEqual([result]);
  }
  for (const text of ["这次叫我小船", "假如以后叫我小船", "她说以后叫我小船", "以后不要叫我小船"]) {
    expect((await (await turn(text)).view()).state).toBe("none");
  }
  expect(f.service.processedTurns(f.owner, "thread").size).toBe(0);
  expect(facts()).toEqual([]);
  expect(read(a).revision).toBe(0);
});

it("recovers the committed setting after an interrupted cross-store response, even on a changed choice", async () => {
  const t = await turn();
  const [item] = await t.rows();
  memorySQL("CREATE TRIGGER crash BEFORE UPDATE ON chat_actions BEGIN SELECT RAISE(ABORT,'fixture'); END");
  expect((await t.post("select", item.token, "persona")).statusCode).toBeGreaterThanOrEqual(400);
  expect(read(a).revision).toBe(1);
  memorySQL("DROP TRIGGER crash");
  restart();
  const [saved] = await t.rows("select", item.token, "shared");
  expect(saved).toMatchObject({ scope: "persona", state: "done" });
  expect(facts()).toEqual([]);
  expect((await t.rows("undo", saved.token))[0].state).toBe("undone");
  expect(read(a).revision).toBe(2);
});

it("reports actual partial failure and retries just the approved shared fragment", async () => {
  const t = await turn("以后叫我小船，周报先给结论");
  const [first, second] = await t.rows();
  expect(first.token).not.toBe(second.token);
  expect((await t.post("select", second.token, "persona")).statusCode).toBe(400);
  await t.rows("select", first.token, "persona");
  memorySQL("CREATE TRIGGER offline BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT,'fixture'); END");
  const partial = await t.rows("select", second.token, "shared");
  expect(partial.map(x => x.state)).toEqual(["done", "failed"]);
  expect(read(a).address).toEqual({ mode: "custom", text: "小船" });
  expect(facts()).toEqual([]);
  expect(f.service.processedTurns(f.owner, "thread").size).toBe(0);
  memorySQL("DROP TRIGGER offline");
  restart();
  expect(await t.rows()).toEqual(partial);
  const retry = () => t.rows("retry", partial[1].token);
  expect((await retry()).map(x => x.state)).toEqual(["done", "done"]);
  await retry();
  expect(read(a).revision).toBe(1);
  expect(facts()).toEqual(["周报先给结论"]);
  expect(f.service.processedTurns(f.owner, "thread").size).toBe(1);
});

it.each(["select", "retry"] as const)("blocks stale shared %s after an intervening creation", async command => {
  const t = await turn("以后叫我小船，周报先给结论");
  const [local, shared] = await t.rows();
  const [saved] = await t.rows("select", local.token, "persona");
  let token = shared.token;
  if (command === "retry") {
    memorySQL("CREATE TRIGGER offline BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT,'fixture'); END");
    const [, failed] = await t.rows("select", token, "shared");
    expect(failed).toMatchObject({ state: "failed", retry: "commit" });
    token = failed.token;
    memorySQL("DROP TRIGGER offline");
  }
  await f.service.change(f.owner, {
    operationId: randomUUID(), action: "create", kind: "constraint", content: "周报第一行只写日期",
  });
  restart();
  const result = await t.rows(command, token, command === "select" ? "shared" : undefined);
  expect(result.map(x => x.state)).toEqual(["done", "expired"]);
  expect(facts()).toEqual(["周报第一行只写日期"]);
  expect((await t.rows("undo", saved.token))[0].state).toBe("undone");
  expect(read(a).address).toBeUndefined();
});

it("does not let a pending scope choice authorize a changed shared snapshot", async () => {
  const t = await turn();
  const [pending] = await t.rows();
  await f.service.change(f.owner, {
    operationId: randomUUID(), action: "create", kind: "preference", content: "默认称呼是船长",
  });
  expect((await t.rows("select", pending.token, "shared"))[0].state).toBe("expired");
  expect(facts()).toEqual(["默认称呼是船长"]);
});

it("preserves completed receipts but refuses an unbound legacy mixed selection", async () => {
  const t = await turn("以后叫我小船，周报先给结论");
  const [local, shared] = await t.rows();
  const [done] = await t.rows("select", local.token, "persona");
  memorySQL("UPDATE chat_actions SET state=json_remove(state,'$.writeBasis')");
  restart();
  const stale = await t.rows("select", shared.token, "shared");
  expect(stale.map(x => x.state)).toEqual(["done", "expired"]);
  expect(facts()).toEqual([]);
  expect((await t.rows("undo", done.token))[0].state).toBe("undone");
  expect(read(a).address).toBeUndefined();
});

it("allows only receipt undo when the old plan omitted a leading duration", async () => {
  const text = "以后周报先给结论；叫我小船";
  const t = await turn(text);
  const [shared, local] = await t.rows();
  const [, saved] = await t.rows("select", local.token, "persona");
  const old = [
    { start: text.indexOf("周报"), end: text.indexOf("；"), scope: "shared" },
    { start: text.indexOf("叫我"), end: text.length, scope: "choose",
      changes: { address: { mode: "custom", text: "小船" } } },
  ];
  const plan = createHash("sha256").update(JSON.stringify(old)).digest("hex");
  memorySQL("UPDATE chat_actions SET state=json_set(json_remove(state,'$.writeBasis'),'$.plan','" + plan + "')");
  restart();
  const items = await t.rows("select", shared.token, "shared");
  expect(items.map(x => x.state)).toEqual(["expired", "done"]);
  expect(facts()).toEqual([]);
  expect((await t.rows("undo", saved.token))[1].state).toBe("undone");
  expect(read(a).address).toBeUndefined();
});

it("publishes exactly the approved qualifier and restores it after restart", async () => {
  const t = await turn("以后叫我小舟，长期客户可以免押金");
  const [, item] = await t.rows();
  expect(item.content).toBe("长期客户可以免押金");
  expect(facts()).toEqual([]);
  restart();
  const [, done] = await t.rows("select", item.token, "shared");
  expect(done.state).toBe("done");
  expect(facts()).toEqual([item.content]);
  expect(read(a).revision).toBe(0);
  expect((await t.rows("undo", done.token))[1].state).toBe("undone");
  expect(facts()).toEqual([]);
});

it("confirms two shared fragments independently and consumes one source", async () => {
  const t = await turn("以后周报先给结论；叫我小船");
  const [one, two] = await t.rows();
  await t.rows("select", two.token, "shared");
  expect(facts()).toEqual(["叫我小船"]);
  restart();
  const both = await t.rows("select", one.token, "shared");
  expect(both.map(x => x.state)).toEqual(["done", "done"]);
  expect(f.service.processedTurns(f.owner, "thread").size).toBe(1);
  await t.rows("undo", both[0].token);
  expect(facts()).toEqual(["叫我小船"]);
  expect(read(a).revision).toBe(0);
});

it("rejects a changed source, withdrawn grant, switched-back selection or edited preference", async () => {
  const edited = await turn();
  const [item] = await edited.rows();
  getSqlite().prepare("UPDATE messages SET content='新的原文' WHERE id=?").run(edited.parent);
  expect((await edited.post("select", item.token, "persona")).statusCode).toBe(404);
  getSqlite().prepare("UPDATE messages SET content='以后叫我小船' WHERE id=?").run(edited.parent);
  expect((await edited.view("select", item.token, "persona")).state).toBe("expired");
  const old = await turn();
  const [token] = await old.rows();
  select(b, 1);
  select(a, 2);
  expect((await old.view("select", token.token, "shared")).state).toBe("expired");
  const stale = await turn();
  const [before] = await stale.rows();
  settings.update(a, f.owner, 0, { tone: "直接" });
  expect((await stale.rows("select", before.token, "persona"))[0].state).toBe("expired");
  const revoked = await turn();
  const [pending] = await revoked.rows();
  await f.service.setEnabled(f.owner, false);
  await f.service.setEnabled(f.owner, true);
  expect((await revoked.post("select", pending.token, "persona")).statusCode).toBe(409);
  expect(read(a)).toMatchObject({ revision: 1, tone: "直接" });
  expect(read(b).revision).toBe(0);
  expect(facts()).toEqual([]);
});

it("never substitutes another instance for a disabled or ambiguous named target", async () => {
  const t = await turn("以后只在希尔薇这里叫我小船");
  const [item] = await t.rows();
  setRoleEnabled(f.owner, b, 1, false);
  expect((await t.rows("select", item.token, "persona"))[0].state).toBe("expired");
  create("知薇");
  const [duplicate] = await (await turn("以后只有知薇叫我小船")).rows();
  expect(duplicate).toMatchObject({ scope: "persona", state: "expired" });
  expect(duplicate.token).toBeUndefined();
  expect(read(a).revision).toBe(0);
  expect(facts()).toEqual([]);
});

it("requires a still-unique named instance when the owner presses the button", async () => {
  const t = await turn("以后只有希尔薇叫我小船");
  const [pending] = await t.rows();
  const other = create("希尔薇");
  expect((await t.rows("select", pending.token, "persona"))[0].state).toBe("expired");
  expect(read(b).revision).toBe(0);
  expect(read(other).revision).toBe(0);
});

it("does not let the original choice replace an undo or revive a manual revision", async () => {
  const t = await turn();
  const [pending] = await t.rows();
  const [done] = await t.rows("select", pending.token, "persona");
  settings.update(a, f.owner, 1, { tone: "直接" });
  restart();
  expect((await t.rows("undo", done.token))[0].state).toBe("expired");
  expect(read(a)).toMatchObject({ revision: 2, tone: "直接", address: { text: "小船" } });
});

it("limits the base assistant to an explicit shared or one-turn choice", async () => {
  editPersonaSelection(f.owner, { roleId: null, expectedGeneration: 1 }, "thread");
  const t = await turn("以后叫我小船", null);
  const [item] = await t.rows();
  expect(item.persona).toBeUndefined();
  expect((await t.post("select", item.token, "persona")).statusCode).toBe(400);
  await t.rows("select", item.token, "shared");
  expect(facts()).toEqual(["叫我小船"]);
});

it("uses a contiguous duration prefix for a short nickname without relaxing global validation", async () => {
  const t = await turn("以后叫我姐");
  const [pending] = await t.rows();
  expect(pending.content).toBe("以后叫我姐");
  expect((await t.rows("select", pending.token, "shared"))[0].state).toBe("done");
  expect(facts()).toEqual(["以后叫我姐"]);
});

it("does not redirect a pinned historical name to a different installed instance", async () => {
  roleService.updateRole(a, f.owner, { name: "新名字", expectedGeneration: 1 });
  const other = create("知薇");
  const [item] = await (await turn("以后只有知薇叫我小船")).rows();
  expect(item.state).toBe("expired");
  expect(item.token).toBeUndefined();
  expect(read(other).revision).toBe(0);
});

it("reissues an interrupted proposal to a new answer while invalidating the orphan token", async () => {
  const t = await turn();
  const [original] = await t.rows();
  const db = getSqlite();
  const assistant = db.prepare<[string], { id: string }>(
    "SELECT assistant_message_id AS id FROM agent_runs WHERE id=?",
  ).get(t.target.runId)!.id;
  db.prepare("UPDATE messages SET id='new-answer' WHERE id=?").run(assistant);
  db.prepare("UPDATE agent_runs SET assistant_message_id='new-answer' WHERE id=?").run(t.target.runId);
  const target = { ...t.target, taskId: 7, callId: "b".repeat(64) };
  db.prepare(
    "UPDATE messages SET parts_json=json_set(parts_json,'$[0].value.taskId',7,'$[0].value.id','tool:7'," +
    "'$[0].value.callId',?) WHERE id='new-answer'",
  ).run(target.callId);
  await executeMemoryAction({ ...target, userId: f.owner }, { action: "remember" });
  const request = (cmd: string, token?: string) => f.app.inject({
    method: "POST", url: "/memory/chat/" + cmd, headers: f.user.headers,
    payload: { target, ...(token && { token, choice: "persona" }) },
  });
  const replacement = (await request("open")).json().data.preferences[0];
  expect(replacement.token).not.toBe(original.token);
  await request("select", original.token);
  expect(read(a).revision).toBe(0);
  await request("select", replacement.token);
  expect(read(a).revision).toBe(1);
});

it("distinguishes clearing to inherit from disabling nicknames", async () => {
  settings.update(a, f.owner, 0, { address: { mode: "custom", text: "船长" } });
  for (const [text, mode] of [["以后清空称呼", "inherit"], ["以后不用昵称", "none"]]) {
    const t = await turn(text);
    const [item] = await t.rows();
    expect(item).toMatchObject({ scope: "persona", addressMode: mode });
    const [done] = await t.rows("select", item.token, "persona");
    expect(done).toMatchObject({ state: "done", addressMode: mode });
    expect(read(a).address).toEqual(mode === "inherit" ? undefined : { mode: "none" });
  }
  expect(facts()).toEqual([]);
});
