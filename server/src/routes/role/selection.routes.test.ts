import sharp from "sharp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { messageRepository } from "@/db/repositories/thread.repository";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { setRoleEnabled } from "@/db/role-lifecycle";
import { roleService } from "@/services/role.service";
import { threadService } from "@/services/thread.service";
import { exportPersonaPackage } from "@/persona-package";
import { account, closeMemoryRoutes, openMemoryRoutes } from "@/test-support/memory-routes";
import threadRoute from "../thread";
import roleRoute from "./index";

let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;

beforeEach(async () => {
  fixture = await openMemoryRoutes("persona-selection");
  vi.stubEnv("UI_CHAT_DATABASE_DIR", fixture.root);
  fixture.app.addHook("onRequest", async request => {
    if (request.headers["x-test-device"]) Object.assign(request, { remoteDevice: { id: "paired" } });
    if (request.headers["x-test-cloud"]) Object.assign(request, { cloudRemoteCaller: { id: "gateway" } });
  });
  await fixture.app.register(roleRoute);
  await fixture.app.register(threadRoute);
});
afterEach(() => closeMemoryRoutes(fixture.app, fixture.root));

async function send(
  method: "GET" | "PATCH" | "POST", url: string, payload?: object, code = 200,
  headers: Record<string, string> = fixture.user.headers,
) {
  const result = await fixture.app.inject({ method, url, payload, headers });
  expect(result.statusCode, result.body).toBe(code);
  return result.json().data;
}

const defaults = "/roles/default-persona";
const selection = (id: string) => "/threads/" + id + "/persona";
const create = (name: string) => roleService.createRole({
  name, userId: fixture.owner, status: "active", prompt: { persona: name },
});
const patch = (roleId: string | null, expectedGeneration: number, revisionId?: string) =>
  ({ roleId, expectedGeneration, revisionId });

it("applies a pinned default only to new ordinary desktop threads, retaining explicit base and draft choices", async () => {
  const role = create("A");
  const next = roleService.updateRole(role.id, fixture.owner, { expectedGeneration: 1, name: "B" })!;
  expect(await send("GET", defaults)).toEqual({
    generation: 0, roleId: null, revisionId: null, name: null, avatarId: null,
  });
  const chosen = await send("PATCH", defaults, patch(role.id, 0, role.revisionId));
  expect(chosen).toMatchObject({ name: "A", generation: 1 });
  await send("PATCH", defaults, patch(null, 0), 409);
  const thread = await send("POST", "/threads", {});
  expect(await send("GET", selection(thread.id))).toMatchObject({ revisionId: role.revisionId });
  expect((await send("GET", selection("thread"))).roleId).toBeNull();
  expect((await send("POST", "/threads", { roleId: null })).roleId).toBeNull();
  expect((await send("POST", "/threads", { temporary: true })).roleId).toBeNull();
  expect(threadService.createThread({ userId: fixture.owner }).roleId).toBeNull();
  const explicit = await send("POST", "/threads", { roleId: role.id, roleRevisionId: next.revisionId });
  expect((await send("GET", selection(explicit.id))).name).toBe("B");
  await send("POST", "/threads", { roleId: null, roleRevisionId: role.revisionId }, 400);
  for (const flag of ["x-test-device", "x-test-cloud"]) {
    const remote = { ...fixture.user.headers, [flag]: "1" };
    expect((await send("POST", "/threads", {}, 200, remote)).roleId).toBeNull();
    await send("GET", defaults, undefined, 403, remote);
    await send("PATCH", selection(thread.id), patch(null, 0), 403, remote);
    await send("POST", "/threads", { roleId: role.id, roleRevisionId: next.revisionId }, 403, remote);
  }
  await send("PATCH", defaults, patch(null, 1));
  expect((await send("GET", selection(thread.id))).revisionId).toBe(role.revisionId);
});

it("selects another published version of the same role atomically and changes no other thread state", async () => {
  const { owner } = fixture;
  const a = create("A"), b = create("B");
  const path = selection("thread");
  const original = threadService.getThreadById("thread", owner)!;
  const first = await send("PATCH", path, patch(a.id, 0));
  const updated = roleService.updateRole(a.id, owner, { expectedGeneration: 1, name: "A2" })!;
  expect(await send("GET", path)).toEqual(first);
  expect((await send("PATCH", path, patch(a.id, 1))).revisionId).toBe(updated.revisionId);
  await send("PATCH", path, patch(a.id, 2, b.revisionId), 409);
  await send("PATCH", path, patch(a.id, 2, a.revisionId));
  await send("PATCH", path, patch(null, 1), 409);
  expect((await send("PATCH", path, patch(b.id, 3))).name).toBe("B");
  await send("PATCH", path, patch(null, 4));
  expect(threadService.getThreadById("thread", owner)).toEqual(original);
  await send("GET", path, undefined, 404, account().headers);
  await send("PATCH", path, patch(a.id, 5), 404, account().headers);
  const temp = await send("POST", "/threads", { temporary: true });
  await send("PATCH", selection(temp.id), patch(a.id, 0), 404);
  const unpublished = roleService.createRole({ name: "draft", userId: owner });
  await send("PATCH", path, patch(unpublished.id, 5), 409);
});

it("invalidates stale choices after disable, uninstall and legacy role changes", async () => {
  const { owner } = fixture;
  const a = create("A");
  const path = selection("thread");
  await send("PATCH", defaults, patch(a.id, 0));
  await send("PATCH", path, patch(a.id, 0));
  setRoleEnabled(owner, a.id, 1, false);
  expect(await send("GET", path)).toMatchObject({ roleId: null, generation: 2 });
  expect(await send("GET", defaults)).toMatchObject({ roleId: null, generation: 2 });
  setRoleEnabled(owner, a.id, 2, true);
  await send("PATCH", path, patch(a.id, 1), 409);
  await send("PATCH", defaults, patch(a.id, 2));
  threadService.updateThread("thread", owner, { roleId: a.id });
  await send("PATCH", path, patch(null, 2), 409);
  await send("POST", "/roles/" + a.id + "/uninstall", {
    confirmed: true, preferences: "clear", expectedGeneration: 3, expectedRevision: 0,
  });
  expect(await send("GET", defaults)).toMatchObject({ roleId: null, generation: 4 });
  expect(await send("GET", path)).toMatchObject({ roleId: null, generation: 4 });
});

it("keeps the original host label and local answer without exposing or manufacturing either through metadata", async () => {
  const { owner } = fixture;
  const role = create("A");
  const persona = { name: role.name, roleId: role.id, avatarId: null, revisionId: role.revisionId };
  const agent = { runId: "run-1", status: "completed", persona };
  const messages = "/threads/thread/messages";
  threadService.createMessage("thread", owner, {
    id: "answer", role: "assistant", content: "仅在本机可见", parts: [{ type: "text", text: "仅在本机可见" }], metadata: { agent },
  });
  getSqlite().prepare("INSERT INTO local_message_answers VALUES (?,?,?)").run("answer", agent.runId, "LOCAL_ONLY");
  await send("PATCH", selection("thread"), patch(create("B").id, 0));
  const forged = { agent: { ...agent, runId: "run-2", persona: { ...persona, name: "forged" } } };
  const edited = await send("PATCH", messages + "/answer/metadata", { metadata: forged });
  expect(edited.metadata.agent).toEqual(agent);
  const legacy = await send("POST", messages, { role: "assistant", content: "legacy", parts: [{ type: "text", text: "legacy" }], metadata: forged });
  expect(legacy.metadata.agent).not.toHaveProperty("persona");
  const old = await send("PATCH", messages + "/" + legacy.id + "/metadata", { metadata: forged });
  expect(old.metadata.agent).not.toHaveProperty("persona");
  for (const flag of ["x-test-device", "x-test-cloud"]) {
    const remote = { ...fixture.user.headers, [flag]: "1" };
    for (const path of [messages, "/threads/thread", "/threads/thread?limit=10"]) {
      const history = JSON.stringify(await send("GET", path, undefined, 200, remote));
      expect(history).not.toContain(role.revisionId);
      expect(history).not.toContain("LOCAL_ONLY");
    }
  }
  resetDatabaseClients();
  initializeRoleDatabase();
  initializeThreadDatabase();
  const local = await send("GET", messages);
  expect(local[0].metadata.agent).toEqual(agent);
  expect(JSON.stringify(local)).not.toContain("LOCAL_ONLY");
  expect(messageRepository.findLocalAnswer(owner, "run-1")?.text).toBe("LOCAL_ONLY");
  expect(messageRepository.findLocalAnswer(account().login.owner, "run-1")).toBeUndefined();
});

it("retains one sanitized avatar per owner until the last referring message is removed", async () => {
  const avatar = await sharp({ create: { width: 8, height: 8, channels: 3, background: "blue" } }).png().toBuffer();
  const archiveBase64 = (await exportPersonaPackage({
    manifest: { name: "A", schemaVersion: 1, packageId: "io.test.chat", version: "1.0.0",
      files: { soul: "SOUL.md", avatar: "avatar.png" } },
    soul: "测试设定", avatar,
  })).toString("base64");
  const input = { target: { kind: "install" }, archiveBase64 };
  const preview = await send("POST", "/roles/packages/preview", input);
  const installed = await send("POST", "/roles/packages/confirm", {
    ...input, previewId: preview.previewId, confirmed: true, sha256: preview.package.sha256,
  });
  const role = roleService.getRoleById(installed.personaId, fixture.owner)!;
  const url = "/roles/persona-avatar/" + preview.package.sha256;
  const image = await send("GET", url);
  expect(image).toEqual({ mediaType: "image/png", base64: preview.package.avatarBase64 });
  const persona = { roleId: role.id, revisionId: role.revisionId, name: role.name, avatarId: role.avatarId };
  for (const id of ["m1", "m2"]) {
    threadService.createMessage("thread", fixture.owner, {
      id, role: "assistant", content: id, parts: [{ type: "text", text: id }], metadata: { agent: { persona } },
    });
  }
  await send("POST", "/roles/" + role.id + "/uninstall", {
    confirmed: true, preferences: "clear", expectedGeneration: 1, expectedRevision: 0,
  });
  expect(await send("GET", url)).toEqual(image);
  await send("GET", url, undefined, 404, account().headers);
  await send("GET", url, undefined, 403, { ...fixture.user.headers, "x-test-cloud": "1" });
  threadService.deleteMessage("m1", fixture.owner);
  expect(await send("GET", url)).toEqual(image);
  threadService.deleteMessage("m2", fixture.owner);
  await send("GET", url, undefined, 404);
});

it("keeps running and approval inputs pinned through publish, application and rollback", async () => {
  const { owner } = fixture;
  const role = create("Original");
  const path = selection("thread");
  await send("PATCH", path, patch(role.id, 0, role.revisionId));
  const db = getSqlite();
  const insert = db.prepare(`
    INSERT INTO agent_runs(user_id, thread_id, goal_json, status, trace_id, runtime_input_json)
    VALUES (?, 'thread', '{}', ?, ?, ?)
  `);
  for (const status of ["running", "waiting_approval"]) {
    insert.run(owner, status, "pinned-" + status, JSON.stringify({
      roleBinding: { roleId: role.id, revisionId: role.revisionId },
    }));
  }
  const readRuns = () => db.prepare(`
    SELECT status, trace_id, runtime_input_json FROM agent_runs WHERE user_id = ? AND thread_id = 'thread'
    ORDER BY trace_id
  `).all(owner);
  const before = readRuns();
  expect(before).toHaveLength(2);
  const url = "/roles/" + role.id;
  const edited = await send("PATCH", url + "/draft", {
    expectedGeneration: role.generation,
    content: { name: "Next", summary: "", tags: [], avatarId: null, prompt: role.prompt },
  });
  const published = await send("POST", url + "/publish", { expectedGeneration: edited.generation });
  expect((await send("GET", path)).revisionId).toBe(role.revisionId);
  const next = patch(role.id, 1, published.revisionId);
  await send("PATCH", path, next);
  await send("PATCH", defaults, patch(role.id, 0, published.revisionId));
  expect(readRuns()).toEqual(before);
  await send("POST", url + "/rollback", {
    expectedGeneration: published.generation, revisionId: role.revisionId,
  });
  for (const target of [path, defaults]) {
    expect((await send("GET", target)).revisionId).toBe(published.revisionId);
  }
  expect(readRuns()).toEqual(before);
});
