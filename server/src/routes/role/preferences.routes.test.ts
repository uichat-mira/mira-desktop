import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeRoleDatabase } from "@/db/role.db";
import { roleService } from "@/services/role.service";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { account, closeMemoryRoutes, openMemoryRoutes } from "@/test-support/memory-routes";
import { exportPersonaPackage, inspectPersonaPackage } from "@/persona-package";
import roleRoute from "./index";

let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() { return fixture.service; },
}));

beforeEach(async () => {
  fixture = await openMemoryRoutes("persona-preferences");
  fixture.app.addHook("onRequest", async request => {
    // Reproduce host-authenticated remote audiences, even with a local bearer.
    if (request.headers["x-test-audience"] === "direct") {
      request.remoteDevice = { id: "paired" } as NonNullable<typeof request.remoteDevice>;
    }
    if (request.headers["x-test-audience"] === "cloud") {
      request.cloudRemoteCaller = { kind: "cloud" } as NonNullable<typeof request.cloudRemoteCaller>;
    }
  });
  await fixture.app.register(roleRoute);
});
afterEach(() => closeMemoryRoutes(fixture.app, fixture.root));

const create = (name: string) => roleService.createRole({
  userId: fixture.owner, name, status: "active", prompt: { persona: "Reviewer" },
});
const request = (id: string, method: "GET" | "PATCH" | "POST", payload?: object,
  headers: Record<string, string> = fixture.user.headers) =>
  fixture.app.inject({
    method, headers, payload, url: `/roles/${id}/preferences` + (method === "POST" ? "/reset" : ""),
  });
const save = (id: string, expectedRevision: number, changes: object) =>
  request(id, "PATCH", { expectedRevision, changes });
const read = async (id: string) => {
  const response = await request(id, "GET");
  expect(response.statusCode, response.body).toBe(200);
  return response.json().data;
};

const prefs = {
  address: { mode: "custom", text: "小船" }, selfName: "姐", tone: "温和", feedbackStyle: "先说理由",
};
const other = {
  address: { mode: "none" }, selfName: "我", tone: "简洁", feedbackStyle: "先给证据",
};

it("keeps four personal settings local to one role, apart from memory, content, and exports", async () => {
  const { owner, service } = fixture;
  const a = create("A"), b = create("B");
  const db = getSqlite();
  db.prepare("UPDATE threads SET role_id = ? WHERE id='thread'").run(a.id);
  db.prepare("INSERT INTO threads(id,user_id,role_id) VALUES ('thread2',?,?)").run(owner,a.id);
  db.exec("INSERT INTO messages(id,thread_id,role,content) VALUES ('msg','thread','user','原话保留')");
  await service.change(owner, { action: "create", operationId: "preference-fixture", kind: "fact", content: "周报每周五提交。" });
  await service.setAutoRemember(owner, false);
  const memory = await service.setEnabled(owner, false);
  expect(memory.records).toHaveLength(1);
  expect(await read(a.id)).toEqual({ personaId: a.id, revision: 0 });
  expect((await save(a.id, 0, prefs)).statusCode).toBe(200);
  expect((await save(b.id, 0, other)).statusCode).toBe(200);
  expect(roleService.getRoleById(a.id, owner)).toEqual(a);
  const original = roleService.getVersion(a.id, owner, a.revisionId)!;
  expect(roleService.getVersions(a.id,owner)?.versions).toHaveLength(1);
  const pkg = await exportPersonaPackage({
    manifest: { schemaVersion: 1, packageId: "example.a", version: "1.0.0",
      name: original.content.name, files: { soul: "SOUL.md" } },
    soul: original.content.prompt.persona,
  });
  const inspected = await inspectPersonaPackage(pkg);
  expect(inspected.soul).toBe("Reviewer");
  expect(inspected.entries.map(e => e.path)).toEqual(["manifest.json","SOUL.md"]);
  expect(JSON.stringify(inspected)).not.toContain("小船");
  roleService.updateRole(a.id, owner, { expectedGeneration: 1, name: "Renamed", prompt: { persona: "Updated" } });
  expect(await read(a.id)).toEqual({ ...prefs, personaId: a.id, revision: 1 });
  roleService.rollback(a.id, owner, 2, a.revisionId);
  const clone = roleService.cloneVersion(a.id, owner, a.revisionId)!;
  expect(await read(clone.id)).toEqual({ personaId: clone.id, revision: 0 });
  resetDatabaseClients();
  initializeRoleDatabase();
  for (const row of getSqlite().prepare("SELECT role_id AS id FROM threads").all() as { id: string }[]) {
    expect(await read(row.id)).toEqual({ ...prefs, personaId: a.id, revision: 1 });
  }
  expect(await read(b.id)).toEqual({ ...other, personaId: b.id, revision: 1 });
  expect((await save(a.id, 1, { address: null, tone: "  " })).json().data).toEqual({
    personaId: a.id, revision: 2, selfName: prefs.selfName, feedbackStyle: prefs.feedbackStyle,
  });
  expect((await request(a.id, "POST", { expectedRevision: 2 })).json().data)
    .toEqual({ personaId: a.id, revision: 3 });
  expect((await save(a.id, 0, prefs)).statusCode).toBe(409);
  expect(await read(b.id)).toEqual({ ...other, personaId: b.id, revision: 1 });
  expect(await service.getOverview(owner)).toEqual(memory);
  expect(getSqlite().prepare("SELECT content FROM messages WHERE id='msg'").get()).toEqual({ content: "原话保留" });
});

it("rejects stale requests, invalid fields, foreign devices, other owners and removed roles", async () => {
  const { owner, user } = fixture;
  const { id } = create("S");
  const edit = { expectedRevision: 0, changes: prefs };
  for (const changes of [
    { permissions: ["shell"] }, { tone: "x".repeat(121) }, { feedbackStyle: "line\nbreak" },
    { address: { mode: "none", text: "secret" } }, { selfName: "x".repeat(33) },
    { address: { mode: "custom", text: " " } }, { chat: "private" }, {},
  ]) expect((await save(id, 0, changes)).statusCode).toBe(400);
  expect((await request(id, "PATCH", { ...edit, expectedRevision: false })).statusCode).toBe(400);
  expect((await request(id, "GET", undefined, {})).statusCode).toBe(401);
  expect((await request(id, "PATCH", edit, account().headers)).statusCode).toBe(404);
  for (const audience of ["cloud","direct"]) {
    const headers = { ...user.headers, "x-test-audience": audience };
    expect((await request(id, "GET", undefined, headers)).statusCode).toBe(403);
    expect((await request(id, "PATCH", edit, headers)).statusCode).toBe(403);
  }
  const writes = await Promise.all([save(id, 0, prefs), save(id, 0, other)]);
  expect(writes.map(w => w.statusCode).sort()).toEqual([200,409]);
  expect((await request(id, "POST", { expectedRevision: 0 })).statusCode).toBe(409);
  expect(rolePreferencesService.get(id, owner)?.revision).toBe(1);
  expect(() => roleService.deleteRole(id, owner)).toThrow(/Confirm removal/);
  rolePreferencesService.reset(id, owner, 1);
  expect(roleService.deleteRole(id, owner)).toBe(true);
  expect((await save(id, 1, prefs)).statusCode).toBe(404);
  expect(getSqlite().prepare("SELECT * FROM role_preferences WHERE role_id=?").get(id)).toBeUndefined();
});

it("keeps general instructions local, account-scoped and independent of memory", async () => {
  const { app, user, service, owner } = fixture;
  const send = (payload?: object, headers: Record<string, string> = user.headers) =>
    app.inject({ method: payload ? "PATCH" : "GET", url: "/general-instructions", headers, payload });
  const memory = await service.setEnabled(owner, false);
  const text = "先给结论。\n解释原因。";
  const write = { text, expectedRevision: 0 };
  expect((await send()).json().data).toEqual({ text: "", revision: 0 });
  expect((await send(write)).json().data).toEqual({ text, revision: 1 });
  initializeRoleDatabase();
  expect((await send()).json().data).toEqual({ text, revision: 1 });
  expect((await send(undefined, account().headers)).json().data).toEqual({ text: "", revision: 0 });
  expect((await send(write)).statusCode).toBe(409);
  expect((await send({ ...write, text: "a".repeat(501) })).statusCode).toBe(400);
  expect((await send({ ...write, userId: owner })).statusCode).toBe(400);
  expect((await send(undefined, {})).statusCode).toBe(401);
  for (const audience of ["cloud", "direct"]) {
    const headers = { ...user.headers, "x-test-audience": audience };
    expect((await send(undefined, headers)).statusCode).toBe(403);
    expect((await send(write, headers)).statusCode).toBe(403);
  }
  expect((await send({ text: "  ", expectedRevision: 1 })).json().data).toEqual({ text: "", revision: 2 });
  expect(await service.getOverview(owner)).toEqual(memory);
});

async function sendBudget(
  payload?: object, status = 200, headers: Record<string, string> = fixture.user.headers,
) {
  const response = await fixture.app.inject({
    method: payload === undefined ? "GET" : "PUT", url: "/roles/persona-budget", headers, payload,
  });
  expect(response.statusCode, response.body).toBe(status);
  return response.json().data;
}

it("persists the persona budget per account across restarts and resets to automatic", async () => {
  const otherUser = account().headers;
  const automatic = { maxTokens: null };
  const custom = { maxTokens: 4096 };
  const maximum = { maxTokens: Number.MAX_SAFE_INTEGER };
  expect(await sendBudget()).toEqual(automatic);
  expect(await sendBudget({ maxTokens: 1 })).toEqual({ maxTokens: 1 });
  expect(await sendBudget(custom)).toEqual(custom);
  expect(await sendBudget(undefined, 200, otherUser)).toEqual(automatic);
  expect(await sendBudget(maximum, 200, otherUser)).toEqual(maximum);

  resetDatabaseClients();
  initializeRoleDatabase();
  expect(await sendBudget()).toEqual(custom);
  expect(await sendBudget(automatic)).toEqual(automatic);
  resetDatabaseClients();
  initializeRoleDatabase();
  expect(await sendBudget()).toEqual(automatic);
  expect(await sendBudget(undefined, 200, otherUser)).toEqual(maximum);
});

it("rejects invalid or non-local persona budget requests without changing the saved limit", async () => {
  const custom = { maxTokens: 3200 };
  await sendBudget(custom);
  for (const maxTokens of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "3200", true, [], {}]) {
    await sendBudget({ maxTokens }, 400);
  }
  for (const payload of [{}, [], { maxTokens: null, userId: fixture.owner }]) {
    await sendBudget(payload, 400);
  }
  for (const payload of [undefined, { maxTokens: null }]) {
    await sendBudget(payload, 401, {});
    for (const audience of ["cloud", "direct"]) {
      await sendBudget(payload, 403, { ...fixture.user.headers, "x-test-audience": audience });
    }
  }
  expect(await sendBudget()).toEqual(custom);
});
