import Fastify from "fastify";
import { rmSync } from "node:fs";
import { afterEach, afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeAuthDatabase, createLocalLoginAccessToken } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { roleRepository, userRepository } from "@/db/repositories";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { sendRouteError } from "@/utils/route-errors";
import roleRoute from "./index";

const path = createTimestampedTestArtifactPath("db", "role-versions", ".sqlite");
const app = Fastify();
const prompt = {
  description: "A", worldview: "B", persona: "C", scenario: "D",
  exampleDialogues: "E", style: "F", constraints: "G",
};
const content = {
  name: "First", summary: "S", avatarId: "pilot-helper", tags: ["tag"], prompt,
};
const profile = { temperature: 0.6, topK: 3 };
let owner: number;
let token: string;
let other: string;

beforeAll(async () => {
  app.setErrorHandler(sendRouteError);
  await app.register(roleRoute);
});
afterAll(() => app.close());

beforeEach(() => {
  process.env.DATABASE_URL = `file:${path}`;
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  const [a, b] = ["test-a","test-b"].map(username =>
    userRepository.create({ username, passwordHash: "test", role: "user", isActive: true }));
  owner = a.id;
  token = createLocalLoginAccessToken(a);
  other = createLocalLoginAccessToken(b);
});

afterEach(() => {
  resetDatabaseClients();
  rmSync(path, { force: true });
});

function send(
  method: "POST" | "GET" | "PATCH",
  url: string,
  payload?: object,
  identity = token,
) {
  return app.inject({ method, url, headers: { authorization: `Bearer ${identity}` }, payload });
}

async function read(url: string) {
  const response = await send("GET", url);
  expect(response.statusCode, response.body).toBe(200);
  return response.json().data;
}

it("atomically upgrades legacy roles, including bound drafts, after an interrupted migration", async () => {
  const db = getSqlite();
  db.exec(`
    CREATE TABLE roles (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', avatar_id TEXT,
      status TEXT NOT NULL CHECK(status IN ('active','draft')),
      tags_json TEXT NOT NULL DEFAULT '[]', prompt_json TEXT NOT NULL DEFAULT '{}',
      llm_profile_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  initializeThreadDatabase();
  for (const status of ["active", "draft"]) {
    db.prepare("INSERT INTO roles (id,user_id,name,summary,avatar_id,status,tags_json,prompt_json,llm_profile_json) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(status, owner, content.name, content.summary, content.avatarId, status,
        JSON.stringify(content.tags), JSON.stringify(prompt), JSON.stringify(profile));
    db.prepare("INSERT INTO threads (id,user_id,role_id) VALUES (?,?,?)").run(status, owner, status);
  }
  const roleRows = "SELECT id,user_id,name,summary,avatar_id,status,tags_json,prompt_json,llm_profile_json,created_at,updated_at FROM roles ORDER BY id";
  const originals = db.prepare(roleRows).all();
  db.exec(`CREATE TRIGGER fail_upgrade BEFORE UPDATE ON roles WHEN old.id = 'draft'
    BEGIN SELECT RAISE(ABORT, 'injected migration interruption'); END`);
  expect(() => initializeRoleDatabase()).toThrow("injected migration interruption");
  resetDatabaseClients();
  const reopened = getSqlite();
  expect(reopened.prepare("SELECT * FROM roles ORDER BY id").all()).toEqual(originals);
  expect(reopened.prepare("SELECT name FROM sqlite_master WHERE name='role_revisions'").get()).toBeUndefined();
  reopened.exec("DROP TRIGGER fail_upgrade");
  initializeRoleDatabase();
  expect(await read("/roles/persona-budget")).toEqual({ maxTokens: null });
  const first = await read("/roles/active/versions");
  expect(first).toMatchObject({ personaId: "active", draft: null, generation: 1 });
  expect(first.versions[0].revisionId).toBe(first.currentRevisionId);
  const version = await read(`/roles/active/versions/${first.currentRevisionId}`);
  expect(version.content).toEqual(content);
  expect(version).not.toHaveProperty("llmProfile");
  const draft = await read("/roles/draft/versions");
  expect(draft).toMatchObject({ draft: content, currentRevisionId: null });
  expect((await read("/roles/draft")).llmProfile).toEqual(profile);
  resetDatabaseClients();
  initializeRoleDatabase();
  expect(await read("/roles/active/versions")).toEqual(first);
  expect(await read("/roles/draft/versions")).toEqual(draft);
  expect(getSqlite().prepare(roleRows).all()).toEqual(originals);
  expect(getSqlite().prepare("SELECT COUNT(*) AS n FROM role_revisions").get()).toEqual({ n: 2 });
  expect(getSqlite().prepare("SELECT id,role_id FROM threads ORDER BY id").all())
    .toEqual(["active","draft"].map(id => ({ id, role_id: id })));
  expect(getSqlite().pragma("foreign_key_check")).toEqual([]);
});

it("sets, preserves and explicitly clears a role output override across database reopens", async () => {
  initializeRoleDatabase();
  const created = await send("POST", "/roles", { ...content, llmProfile: profile });
  const { id, revisionId } = created.json().data;
  const base = `/roles/${id}`;
  const update = async (expectedGeneration: number, llmProfile: object) => {
    const response = await send("PATCH", base, { expectedGeneration, llmProfile });
    expect(response.statusCode, response.body).toBe(200);
    return response.json().data.llmProfile;
  };
  expect(await update(1, { maxTokens: 768 })).toEqual({ ...profile, maxTokens: 768 });
  const retained = { ...profile, topP: 0.8 };
  expect(await update(2, { topP: 0.8 })).toEqual({ ...retained, maxTokens: 768 });
  resetDatabaseClients();
  expect((await read(base)).llmProfile).toEqual({ ...retained, maxTokens: 768 });
  expect(await update(3, { maxTokens: null })).toEqual(retained);
  resetDatabaseClients();
  const reopened = await read(base);
  expect(reopened.llmProfile).toEqual(retained);
  expect(reopened.revisionId).toBe(revisionId);
  expect(await update(4, { maxTokens: 1 })).toEqual({ ...retained, maxTokens: 1 });
});

it("rejects invalid role output overrides without coercion or partial saves", async () => {
  initializeRoleDatabase();
  const original = { ...profile, maxTokens: 512 };
  const created = await send("POST", "/roles", { ...content, llmProfile: original });
  const base = `/roles/${created.json().data.id}`;
  expect((await send("POST", "/roles", { llmProfile: { maxTokens: null } })).statusCode).toBe(400);
  for (const maxTokens of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "256", "", true, [3], {}]) {
    const llmProfile = { maxTokens, temperature: 0.1 };
    const patch = await send("PATCH", base, { expectedGeneration: 1, llmProfile });
    expect(patch.statusCode, JSON.stringify(maxTokens)).toBe(400);
    expect((await send("POST", "/roles", { ...content, llmProfile })).statusCode).toBe(400);
  }
  expect(await read(base)).toMatchObject({ generation: 1, llmProfile: original });
});

it("publishes one draft, preserves old versions and rejects stale, missing and cross-owner writes", async () => {
  initializeRoleDatabase();
  const seeding = getSqlite().prepare("SELECT COUNT(*) AS n FROM role_revisions").get();
  initializeRoleDatabase();
  expect(getSqlite().prepare("SELECT COUNT(*) AS n FROM role_revisions").get()).toEqual(seeding);
  const created = await send("POST", "/roles", { ...content, status: "active", llmProfile: profile });
  const { id, revisionId } = created.json().data;
  const base = `/roles/${id}`;
  const history = `${base}/versions`;
  const v1 = `${history}/${revisionId}`;
  expect((await app.inject({ method: "GET", url: v1 })).statusCode).toBe(401);
  const edited = { ...content, name: "Renamed", prompt: { ...prompt, style: "  revised  " } };
  expect((await send("PATCH", base + "/draft", { content: edited })).statusCode).toBe(400);
  const requests = ["Renamed", "Late"].map(name =>
    send("PATCH", base + "/draft", { expectedGeneration: 1, content: { ...edited, name } }));
  const results = await Promise.all(requests);
  expect(results.map(r => r.statusCode).sort()).toEqual([200,409]);
  edited.name = ["Renamed","Late"][results.findIndex(r => r.statusCode === 200)];
  expect((await read(history)).draft).toEqual(edited);
  expect(await read(base)).toMatchObject({ ...content, generation: 2, revisionId });
  expect((await send("PATCH", base, { name: "Legacy" })).statusCode).toBe(409);
  expect((await send("PATCH", base, { expectedGeneration: 2, name: "Legacy" })).statusCode).toBe(409);
  expect((await send("POST", base + "/publish", { expectedGeneration: 1 })).statusCode).toBe(409);
  for (const [method, url, payload] of [
    ["GET", history], ["GET", v1], ["POST", v1 + "/clone"],
    ["PATCH", base + "/draft", { expectedGeneration: 2, content }],
    ["POST", base + "/publish", { expectedGeneration: 2 }],
    ["POST", base + "/rollback", { expectedGeneration: 2, revisionId }],
  ] as const) {
    expect((await send(method, url, payload, other)).statusCode).toBe(404);
  }
  const published = await send("POST", base + "/publish", { expectedGeneration: 2 });
  expect(published.json().data).toMatchObject({ ...edited, generation: 3, id, llmProfile: profile });
  const next = published.json().data.revisionId;
  expect(next).not.toBe(revisionId);
  expect((await read(history)).draft).toBeNull();
  expect((await read(v1)).content).toEqual(content);
  expect((await send("GET", history + "/unknown")).statusCode).toBe(404);
  expect((await send("POST", base + "/rollback", { expectedGeneration: 3, revisionId: "unknown" })).statusCode).toBe(404);
  const modelEdit = await send("PATCH", base, { expectedGeneration: 3, llmProfile: { topK: 9 } });
  expect(modelEdit.json().data).toMatchObject({ revisionId: next, generation: 4 });
  await send("PATCH", base + "/draft", { expectedGeneration: 4, content: edited });
  const restored = await send("POST", base + "/rollback", { expectedGeneration: 5, revisionId });
  expect(restored.json().data).toMatchObject({ ...content, id, generation: 6, revisionId, llmProfile: { topK: 9 } });
  resetDatabaseClients();
  initializeRoleDatabase();
  const after = await read(history);
  expect(after.draft).toEqual(edited);
  expect(after.versions.map((v: { revisionId: string }) => v.revisionId)).toEqual([next, revisionId]);
  expect((await read(`${history}/${next}`)).content).toEqual(edited);
  expect(() => getSqlite().exec("UPDATE role_revisions SET content_json = '{}'")).toThrow("immutable");
  const clone = (await send("POST", v1 + "/clone")).json().data;
  expect(clone).toMatchObject({ ...content, generation: 1, status: "draft" });
  expect(clone.id).not.toBe(id);
  expect(clone.revisionId).not.toBe(revisionId);
  expect(Object.keys(clone.llmProfile)).toHaveLength(0);
  expect((await send("GET", `/roles/${clone.id}/versions/${revisionId}`)).statusCode).toBe(404);
});

it("separates package provenance from identity and rolls back an interrupted publish", async () => {
  initializeRoleDatabase();
  const source = { packageId: "io.example.demo", version: "1.0.0", sha256: "a".repeat(64) };
  const create = () => roleRepository.create({
    userId: owner, name: "Demo", status: "draft", promptJson: JSON.stringify(prompt),
  }, source);
  const a = create(), b = create();
  expect(a.id).not.toBe(b.id);
  const url = "/roles/" + a.id;
  const first = await read(url + "/versions");
  expect(first.versions[0].source).toEqual(source);
  expect(first.currentRevisionId).toBeNull();
  await send("PATCH", url + "/draft", { expectedGeneration: 1, content });
  const db = getSqlite();
  db.exec(`CREATE TRIGGER fail_publish BEFORE INSERT ON role_revisions
    BEGIN SELECT RAISE(ABORT, 'injected publish failure'); END`);
  expect((await send("POST", url + "/publish", { expectedGeneration: 2 })).statusCode).toBe(500);
  db.exec("DROP TRIGGER fail_publish");
  resetDatabaseClients();
  initializeRoleDatabase();
  expect(await read(url + "/versions")).toEqual({ ...first, generation: 2, draft: content });
  expect(await read(url)).toMatchObject({ name: "Demo", status: "draft", generation: 2 });
  const published = (await send("POST", url + "/publish", { expectedGeneration: 2 })).json().data;
  expect(published).toMatchObject({ ...content, status: "active", generation: 3 });
  expect((await send("POST", url + "/rollback", { expectedGeneration: 3, revisionId: a.revisionId })).statusCode).toBe(409);
  expect((await read(url + "/versions")).versions[0].source).toBeNull();
});
