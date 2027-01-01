import Fastify from "fastify";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { createLocalLoginAccessToken, initializeAuthDatabase } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { userRepository } from "@/db/repositories";
import { readRoleGrant, setRoleEnabled } from "@/db/role-lifecycle";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { exportPersonaPackage, type PersonaManifest } from "@/persona-package";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { roleService } from "@/services/role.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { sendRouteError } from "@/utils/route-errors";
import roleRoute from "./index";

const path = createTimestampedTestArtifactPath("db", "installation", ".sqlite");
const app = Fastify();
const previewUrl = "/roles/packages/preview";
const confirmUrl = "/roles/packages/confirm";
const manifest: PersonaManifest = {
  schemaVersion: 1, packageId: "io.example.test", name: "希尔薇", author: "Example", version: "1.0.0",
  files: { soul: "SOUL.md", identity: "IDENTITY.md", examples: ["examples/test.md"], avatar: "avatar.png" },
};
const install = { kind: "install" };
let owner: number, token: string, other: string, first: string, second: string;

beforeAll(async () => {
  app.setErrorHandler(sendRouteError);
  await app.register(roleRoute);
  const avatar = await sharp({ create: { width: 6, height: 6, channels: 3, background: "blue" } }).png().toBuffer();
  first = (await exportPersonaPackage({
    manifest, soul: "原设定\n", avatar, identity: "自己的身份",
    examples: [{ path: "examples/test.md", text: "示例原文" }],
  })).toString("base64");
  second = (await exportPersonaPackage({
    manifest: { ...manifest, version: "1.1.0", files: { soul: "SOUL.md", style: "STYLE.md" } },
    soul: "新设定", style: "简明",
  })).toString("base64");
});

beforeEach(() => {
  resetDatabaseClients();
  process.env.DATABASE_URL = "file:" + path;
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  const [a, b] = ["primary", "secondary"].map(username =>
    userRepository.create({ username, passwordHash: "test", role: "user", isActive: true }));
  owner = a.id;
  token = createLocalLoginAccessToken(a);
  other = createLocalLoginAccessToken(b);
  initializeRoleDatabase();
  initializeThreadDatabase();
});

afterEach(() => {
  vi.restoreAllMocks();
  resetDatabaseClients();
  rmSync(path, { force: true });
});
afterAll(() => app.close());

async function send(url: string, payload?: object, status = 200, login = token) {
  const reply = await app.inject({
    method: payload ? "POST" : "GET", url, payload, headers: { authorization: "Bearer " + login },
  });
  expect(reply.statusCode, reply.body).toBe(status);
  return reply.json().data;
}

async function preview(archiveBase64 = first, target: object = install) {
  const data = await send(previewUrl, { archiveBase64, target });
  const confirmation = {
    archiveBase64, target, previewId: data.previewId, sha256: data.package.sha256, confirmed: true,
  };
  return { data, confirmation };
}

async function add() {
  return send(confirmUrl, (await preview()).confirmation);
}

const update = (personaId: string, expectedGeneration = 1) => ({ kind: "update", personaId, expectedGeneration });
const version = (id: string, revision: string) => "/roles/" + id + "/versions/" + revision + "/package";

it("validates standalone drafts locally without activating them or accepting extra data", async () => {
  const url = "/roles/packages/soul";
  const soul = "热心地回答问题。\n";
  const body = { soulBase64: Buffer.from(soul).toString("base64") };
  const before = roleService.listRoles({ userId: owner });
  expect(await send(url, body)).toMatchObject({ kind: "draft", soul, bytes: Buffer.byteLength(soul) });
  await send(url, { ...body, filePath: "/path" }, 400);
  await send(url, { soulBase64: "!" }, 400);
  await send(url, { soulBase64: Buffer.from("<img>").toString("base64") }, 400);
  expect(roleService.listRoles({ userId: owner })).toEqual(before);
});

it("round-trips an exact owned version with only public package files", async () => {
  const role = roleService.createRole({
    userId: owner, name: "鹭", status: "active", summary: "private metadata",
    prompt: { description: "助手", persona: "认真", style: "简洁", scenario: "写周报",
      exampleDialogues: "示例", worldview: "重证据", constraints: "不编造" },
    llmProfile: { temperature: 0.42 },
  });
  rolePreferencesService.update(role.id, owner, 0, { tone: "local-setting-sentinel" });
  roleService.updateRole(role.id, owner, { expectedGeneration: 1, name: "新版" });
  const url = "/roles/" + role.id + "/versions/" + role.revisionId + "/export";
  const label = { packageId: "mira.sample", version: "1.0.0" };
  await send(url, label, 404, other);
  await send(url, { ...label, preference: "x" }, 400);
  await send(url, {}, 400);
  const result = await send(url, label);
  const { data } = await preview(result.archiveBase64);
  expect(data.package).toEqual(result.package);
  expect(data.package.manifest.name).toBe("鹭");
  expect(data.package.entries.map((e: { path: string }) => e.path))
    .toEqual(["manifest.json", "SOUL.md", "IDENTITY.md", "STYLE.md", "examples/dialogue.md"]);
  for (const text of ["认真", "重证据", "写周报", "不编造"]) expect(data.package.soul).toContain(text);
  expect(JSON.stringify(data.package)).not.toMatch(/private metadata|local-setting-sentinel|temperature/);
});

it("re-exports installed content with original provenance, avatar and named examples", async () => {
  const role = await add();
  const url = "/roles/" + role.personaId + "/versions/" + role.revisionId + "/export";
  await send(url, { packageId: "other", version: "2.0.0" }, 400);
  const result = await send(url, {});
  const { data } = await preview(result.archiveBase64);
  expect(data.package).toEqual(result.package);
  expect(data.package.manifest).toEqual(manifest);
  expect(data.package.avatarBase64).toBeTruthy();
  expect(data.package.examples).toEqual([{ path: "examples/test.md", text: "示例原文" }]);
});

it("does not activate previews and binds the exact bytes, session and owner to single-use consent", async () => {
  const count = () => roleService.listRoles({ userId: owner }).length;
  const before = count();
  await send(previewUrl, { target: install, path: "local-path" }, 400);
  await send(previewUrl, { target: install, archiveBase64: "YWJj" }, 400);
  const { data, confirmation } = await preview();
  expect(data).toMatchObject({ requiresConfirmation: true, authorVerified: false, package: { soul: "原设定\n" } });
  await send(confirmUrl, { ...confirmation, confirmed: false }, 400);
  await send(confirmUrl, { ...confirmation, llmProfile: { topK: 3 } }, 400);
  await send(confirmUrl, { ...confirmation, archiveBase64: second }, 409);
  await send(confirmUrl, { ...confirmation, sha256: "a".repeat(64) }, 409);
  await send(confirmUrl, confirmation, 409, other);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
  const relogin = createLocalLoginAccessToken({ id: owner, username: "primary", role: "user" });
  clock.mockRestore();
  expect(relogin).not.toBe(token);
  await send(confirmUrl, confirmation, 409, relogin);
  expect(count()).toBe(before);
  const role = await send(confirmUrl, confirmation);
  expect(role).toMatchObject({ generation: 1, status: "active", source: { sha256: data.package.sha256 } });
  expect(count()).toBe(before + 1);
  await send(confirmUrl, confirmation, 409);
  expect(await send(version(role.personaId, role.revisionId))).toEqual(data.package);
  await send(version(role.personaId, role.revisionId), undefined, 404, other);
});

it("expires abandoned previews and never restores consent after a database restart", async () => {
  const expired = await preview();
  const clock = vi.spyOn(Date, "now").mockReturnValue(expired.data.expiresAt);
  await send(confirmUrl, expired.confirmation, 409);
  clock.mockRestore();
  const pending = await preview();
  resetDatabaseClients();
  initializeRoleDatabase();
  await send(confirmUrl, pending.confirmation, 409);
});

it("preserves original pins, local preferences and model on update, rollback and independent same-name install", async () => {
  const role = await add();
  const id = role.personaId;
  const db = getSqlite();
  db.prepare("INSERT INTO threads (id,user_id,role_id) VALUES ('old',?,?)").run(owner, id);
  const prefs = rolePreferencesService.update(id, owner, 0, { selfName: "姐" });
  const profile = { temperature: 0.38 };
  roleService.updateRole(id, owner, { expectedGeneration: 1, llmProfile: profile });
  const grant = readRoleGrant(owner, id);
  const { data, confirmation } = await preview(second, update(id, 2));
  expect(data.previous.manifest).toEqual(manifest);
  expect(data.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "avatar.png", change: "removed" }),
    expect.objectContaining({ path: "SOUL.md", change: "changed" }),
    expect.objectContaining({ path: "STYLE.md", change: "added" }),
  ]));
  const updated = await send(confirmUrl, confirmation);
  expect(updated).toMatchObject({ personaId: id, generation: 3 });
  expect(updated.revisionId).not.toBe(role.revisionId);
  expect(roleService.getThreadRole(owner, "old", id)?.prompt.persona).toBe("原设定\n");
  expect(roleService.getRoleById(id, owner)).toMatchObject({
    prompt: { persona: "新设定", style: "简明", description: "", exampleDialogues: "" },
    avatarId: null, llmProfile: profile,
  });
  expect(rolePreferencesService.get(id, owner)).toEqual(prefs);
  expect(readRoleGrant(owner, id)).toBe(grant);
  const duplicate = await add();
  expect(duplicate.personaId).not.toBe(id);
  expect(rolePreferencesService.get(duplicate.personaId, owner)?.revision).toBe(0);
  expect(roleService.getRoleById(duplicate.personaId, owner)?.llmProfile).toEqual({});
  resetDatabaseClients();
  initializeRoleDatabase();
  expect(await send(version(id, role.revisionId))).toEqual(data.previous);
  expect(await send(version(id, updated.revisionId))).toEqual(data.package);
  const restored = roleService.rollback(id, owner, 3, role.revisionId);
  expect(restored).toMatchObject({ prompt: { persona: "原设定\n", exampleDialogues: "示例原文" }, llmProfile: profile });
  expect(rolePreferencesService.get(id, owner)).toEqual(prefs);
});

it("rejects changing target, publisher, local drafts or enabled state behind the preview", async () => {
  const a = await add(), b = await add();
  const target = update(a.personaId);
  const { confirmation } = await preview(second, target);
  await send(confirmUrl, { ...confirmation, target: install }, 409);
  await send(confirmUrl, { ...confirmation, target: update(b.personaId) }, 409);
  await send(previewUrl, { target, archiveBase64: second }, 404, other);
  const forged = await exportPersonaPackage({
    manifest: { ...manifest, author: "Someone else", files: { soul: "SOUL.md" } }, soul: "冒名",
  });
  await send(previewUrl, { target, archiveBase64: forged.toString("base64") }, 409);
  const current = roleService.getRoleById(a.personaId, owner)!;
  roleService.saveDraft(a.personaId, owner, 1, { ...current, name: "未发布" });
  await send(confirmUrl, confirmation, 409);
  await send(previewUrl, { target: update(a.personaId, 2), archiveBase64: second }, 409);
  expect(roleService.getVersions(a.personaId, owner)?.draft?.name).toBe("未发布");
  const pending = await preview(second, update(b.personaId));
  setRoleEnabled(owner, b.personaId, 1, false);
  await send(confirmUrl, pending.confirmation, 409);
  await send(previewUrl, { target: update(b.personaId, 2), archiveBase64: second }, 409);
  setRoleEnabled(owner, b.personaId, 2, true);
  await send(confirmUrl, pending.confirmation, 409);
});

it("rechecks a replaced file even if the client recomputes its digest and handles concurrent submissions", async () => {
  const file = createTimestampedTestArtifactPath("persona", "candidate", ".mira-persona");
  try {
    writeFileSync(file, first, "base64");
    const { confirmation } = await preview(readFileSync(file, "base64"));
    writeFileSync(file, second, "base64");
    const bytes = readFileSync(file);
    await send(confirmUrl, {
      ...confirmation, archiveBase64: bytes.toString("base64"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }, 409);
    const submit = () => app.inject({
      method: "POST", url: confirmUrl, payload: confirmation, headers: { authorization: "Bearer " + token },
    });
    const replies = await Promise.all([submit(), submit()]);
    expect(replies.map(reply => reply.statusCode).sort()).toEqual([200, 409]);
  } finally {
    rmSync(file, { force: true });
  }
});

it("invalidates pending updates on uninstall and never links a fresh install to retired preferences", async () => {
  const role = await add();
  const legacy = await app.inject({
    method: "DELETE", url: "/roles/" + role.personaId, headers: { authorization: "Bearer " + token },
  });
  expect(legacy.statusCode).toBe(409);
  rolePreferencesService.update(role.personaId, owner, 0, { selfName: "姐" });
  const { confirmation } = await preview(second, update(role.personaId));
  const retired = await send("/roles/" + role.personaId + "/uninstall", {
    confirmed: true, expectedGeneration: 1, expectedRevision: 1, preferences: "keep",
  });
  await send(confirmUrl, confirmation, 404);
  await send(version(role.personaId, role.revisionId), undefined, 404);
  expect(getSqlite().prepare("SELECT 1 FROM role_install_assets WHERE revision_id=?").get(role.revisionId))
    .toBeUndefined();
  const fresh = await add();
  expect(fresh.personaId).not.toBe(role.personaId);
  expect(rolePreferencesService.get(fresh.personaId, owner)).toEqual({ personaId: fresh.personaId, revision: 0 });
  const restored = await send("/roles/" + fresh.personaId + "/restore-preferences", {
    confirmed: true, expectedGeneration: 1, expectedRevision: 0, retainedId: retired.retainedId,
  });
  expect(restored).toMatchObject({ personaId: fresh.personaId, selfName: "姐" });
});

it("keeps the cloned avatar and prompt without inheriting the original package or preferences", async () => {
  const original = await add();
  const id = original.personaId;
  rolePreferencesService.update(id, owner, 0, { tone: "自然" });
  const files = await send(version(id, original.revisionId));
  expect(files.avatarBase64).toBeTruthy();
  const clone = await send("/roles/" + id + "/versions/" + original.revisionId + "/clone", {});
  expect(clone.id).not.toBe(id);
  expect(clone.status).toBe("draft");
  expect(rolePreferencesService.get(clone.id, owner)).toEqual({ personaId: clone.id, revision: 0 });
  await send("/roles/" + id + "/uninstall", {
    confirmed: true, expectedGeneration: 1, expectedRevision: 1, preferences: "clear",
  });
  resetDatabaseClients();
  initializeRoleDatabase();
  const image = (rev: string) => "/roles/" + clone.id + "/versions/" + rev + "/avatar";
  const snapshot = roleService.getVersion(clone.id, owner, clone.revisionId)!;
  expect(snapshot.source).toBeNull();
  expect(snapshot.content.prompt.persona).toBe(files.soul);
  await send(version(clone.id, clone.revisionId), undefined, 404);
  await send(image(clone.revisionId), undefined, 404, other);
  expect(await send(image(clone.revisionId))).toEqual({ avatarBase64: files.avatarBase64 });
  const published = roleService.publishDraft(clone.id, owner, clone.generation)!;
  expect(await send(image(published.revisionId))).toEqual({ avatarBase64: files.avatarBase64 });
});

it("rolls back the revision, asset and confirmation together on a failed update", async () => {
  const a = await add();
  const { confirmation } = await preview(second, update(a.personaId));
  const db = getSqlite();
  db.exec("CREATE TRIGGER fail_asset BEFORE INSERT ON role_install_assets BEGIN SELECT RAISE(ABORT,'fault'); END");
  await send(confirmUrl, confirmation, 500);
  expect(roleService.getVersions(a.personaId, owner)?.versions).toHaveLength(1);
  expect(roleService.getRoleById(a.personaId, owner)).toMatchObject({ generation: 1, revisionId: a.revisionId });
  db.exec("DROP TRIGGER fail_asset");
  expect((await send(confirmUrl, confirmation)).generation).toBe(2);
});

it("offers six distinct packages for review and installs only the confirmed identity", async () => {
  const before = roleService.listRoles({ userId: owner });
  const items = await send("/roles/packages/builtins");
  expect(items.map((item: { name: string }) => item.name)).toEqual([
    "希尔薇", "慕思", "沈清岚", "苏格拉底", "星期日", "未央",
  ]);
  expect(new Set(items.map((item: { packageId: string }) => item.packageId)).size).toBe(6);
  for (const item of items) {
    const { data } = await preview(item.archiveBase64);
    expect(data.package.manifest).toMatchObject({ name: item.name, packageId: item.packageId });
    expect(data.package.identity).toBe(item.identity);
    expect(data.package.examples[0].text).toBeTruthy();
  }
  expect(roleService.listRoles({ userId: owner })).toEqual(before);
  const { data, confirmation } = await preview(items[0].archiveBase64);
  expect(items[0].prompt).toMatchObject({
    persona: data.package.soul, description: data.package.identity, style: data.package.style,
    exampleDialogues: data.package.examples[0].text,
  });
  expect(data.package.soul).toContain("知薇");
  expect(data.package.soul).toContain("小薇");
  const { personaId } = await send(confirmUrl, confirmation);
  expect(roleService.listRoles({ userId: owner })).toContainEqual(expect.objectContaining({ id: personaId, name: "希尔薇" }));
});

it("links only matching published content in this account and never re-enables a disabled persona", async () => {
  const url = "/roles/packages/builtins";
  const [item] = await send(url);
  const spoof = await exportPersonaPackage({
    manifest: { ...manifest, packageId: item.packageId, files: { soul: "SOUL.md" } }, soul: "不同内容",
  });
  await send(confirmUrl, (await preview(spoof.toString("base64"))).confirmation);
  expect((await send(url))[0].installed).toBeUndefined();
  const { personaId, revisionId } = await send(confirmUrl, (await preview(item.archiveBase64)).confirmation);
  expect((await send(url))[0].installed).toEqual({ personaId, revisionId });
  expect((await send(url, undefined, 200, other))[0].installed).toBeUndefined();
  setRoleEnabled(owner, personaId, 1, false);
  expect((await send(url))[0].installed).toEqual({ personaId, revisionId });
  expect(readRoleGrant(owner, personaId)).toBeNull();
  roleService.updateRole(personaId, owner, { expectedGeneration: 2, prompt: { persona: "个人改写" } });
  expect((await send(url))[0].installed).toBeUndefined();
});
