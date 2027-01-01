import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeRoleDatabase } from "@/db/role.db";
import { assertCanBindRole, readRoleGrant } from "@/db/role-lifecycle";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { roleService } from "@/services/role.service";
import { resolveRoleContext } from "@/services/shared-nodes/thread-request-context-role.resolver";
import { account, closeMemoryRoutes, openMemoryRoutes } from "@/test-support/memory-routes";
import roleRoute from "./index";

let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() { return fixture.service; },
}));

beforeEach(async () => {
  fixture = await openMemoryRoutes("role-lifecycle");
  fixture.app.addHook("onRequest", async request => {
    if (request.headers["x-test-device"]) {
      request.remoteDevice = { id: "paired" } as NonNullable<typeof request.remoteDevice>;
    }
  });
  await fixture.app.register(roleRoute);
});
afterEach(() => closeMemoryRoutes(fixture.app, fixture.root));

const create = (userId = fixture.owner) => roleService.createRole({
  userId, name: "A", status: "active", prompt: { persona: "original" },
}).id;

async function send(
  method: "GET" | "PATCH" | "POST" | "DELETE", url: string, payload?: object, code = 200,
  headers: Record<string, string> = fixture.user.headers,
) {
  const result = await fixture.app.inject({ method, url: "/roles/" + url, headers, payload });
  expect(result.statusCode, result.body).toBe(code);
  return result.json().data;
}

const bind = (id: string) =>
  getSqlite().prepare("UPDATE threads SET role_id=? WHERE id='thread'").run(id);
const prompt = (roleId: string, id = "thread") => resolveRoleContext({
  userId: fixture.owner, thread: { id, roleId, contextSummary: null, contextSummaryUpdatedAt: null },
})?.message?.content;
const consent = { expectedGeneration: 1, expectedRevision: 1, confirmed: true };

it("counts pending work by the Run persona, not the current thread selection", async () => {
  const id = create();
  const insert = getSqlite().prepare(`
    INSERT INTO agent_runs(user_id, thread_id, goal_json, status, trace_id, runtime_input_json)
    VALUES (?, 'thread', '{}', ?, 'trace', ?)
  `);
  for (const status of ["running", "waiting_approval", "completed"]) {
    insert.run(fixture.owner, status, JSON.stringify({ roleBinding: { roleId: id } }));
  }
  const other = create();
  bind(other);
  expect((await send("GET", id + "/activation")).activeRuns).toBe(2);
  expect((await send("GET", other + "/activation")).activeRuns).toBe(0);
});

it("keeps a thread on its revision, detaches on disable and never revives old authority", async () => {
  const { owner, user } = fixture;
  const id = create(), url = id + "/activation";
  bind(id);
  const grant = readRoleGrant(owner, id);
  roleService.updateRole(id, owner, { expectedGeneration: 1, prompt: { persona: "published" } });
  getSqlite().prepare("INSERT INTO threads(id,user_id,role_id) VALUES ('new',?,?)").run(owner, id);
  resetDatabaseClients();
  initializeRoleDatabase();
  expect(prompt(id)).toContain("original");
  expect(prompt(id, "new")).toContain("published");
  expect(await send("GET", url)).toEqual({ personaId: id, generation: 2, enabled: true, activeRuns: 0 });
  const disable = { enabled: false, expectedGeneration: 2 };
  await send("PATCH", url, disable, 403, { ...user.headers, "x-test-device": "1" });
  await send("PATCH", url, disable, 404, account().headers);
  expect(await send("PATCH", url, disable)).toMatchObject({ generation: 3, enabled: false });
  await send("PATCH", url, disable, 409);
  expect(readRoleGrant(owner, id)).toBeNull();
  expect(() => assertCanBindRole(owner, id)).toThrow();
  expect(roleService.listRoles({ userId: owner, status: "active" }).map(r => r.id)).not.toContain(id);
  await send("PATCH", url, { enabled: true, expectedGeneration: 3 });
  expect(readRoleGrant(owner, id)).toBeTruthy();
  expect(readRoleGrant(owner, id)).not.toBe(grant);
  expect(prompt(id)).toBeUndefined();
  expect(prompt(id, "new")).toBeUndefined();
  bind(id);
  expect(prompt(id)).toContain("published");
});

it("rolls back failed retirement and preserves messages and shared memory on explicit clear", async () => {
  const { owner, service } = fixture;
  const id = create(), url = id + "/uninstall";
  bind(id);
  const db = getSqlite();
  db.exec("INSERT INTO messages(id,thread_id,role,content) VALUES ('m','thread','user','原话')");
  await service.change(owner, { action: "create", operationId: "keep-fact", kind: "fact", content: "每周五发周报。" });
  const memory = await service.getOverview(owner);
  const prefs = rolePreferencesService.update(id, owner, 0, { tone: "自然" });
  const keep = { ...consent, preferences: "keep" };
  await send("POST", url, { ...keep, confirmed: false }, 400);
  await send("POST", url, { ...keep, expectedRevision: 0 }, 409);
  db.exec("CREATE TRIGGER reject_delete BEFORE DELETE ON roles BEGIN SELECT RAISE(ABORT,'test'); END");
  await send("POST", url, keep, 500);
  db.exec("DROP TRIGGER reject_delete");
  expect(await send("GET", "retained-preferences")).toEqual([]);
  expect(rolePreferencesService.get(id, owner)).toEqual(prefs);
  expect(prompt(id)).toContain("original");
  expect(await send("POST", url, { ...consent, preferences: "clear" })).toEqual({ personaId: id, retainedId: null });
  expect(readRoleGrant(owner, id)).toBeNull();
  expect(db.prepare("SELECT role_id FROM threads WHERE id='thread'").get()).toEqual({ role_id: null });
  expect(db.prepare("SELECT content FROM messages WHERE id='m'").get()).toEqual({ content: "原话" });
  expect(await service.getOverview(owner)).toEqual(memory);
});

it("keeps retained preferences private, requires fresh consent and refuses to overwrite a target", async () => {
  const { owner } = fixture;
  const source = create(), target = create(), other = account();
  const foreign = create(other.login.owner);
  rolePreferencesService.update(source, owner, 0, { selfName: "姐" });
  const { retainedId } = await send("POST", source + "/uninstall", { ...consent, preferences: "keep" });
  const url = "retained-preferences";
  expect(await send("GET", url, undefined, 200, other.headers)).toEqual([]);
  expect(await send("GET", url)).toMatchObject([{ retainedId, preferences: { selfName: "姐" } }]);
  const restore = { ...consent, retainedId, expectedRevision: 0 };
  await send("POST", foreign + "/restore-preferences", restore, 404, other.headers);
  await send("POST", target + "/restore-preferences", { ...restore, confirmed: false }, 400);
  const original = rolePreferencesService.update(target, owner, 0, { selfName: "我" });
  await send("POST", target + "/restore-preferences", { ...consent, retainedId }, 409);
  expect(rolePreferencesService.get(target, owner)).toEqual(original);
  await send("DELETE", url + "/" + retainedId, undefined, 404, other.headers);
  await send("DELETE", url + "/" + retainedId);
  expect(await send("GET", url)).toEqual([]);
});
