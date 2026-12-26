import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import Fastify from "fastify";
import { afterEach, beforeEach, test, vi } from "vitest";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger.js";
import { memoryDatabasePath } from "@/memory/memory-versions.js";
import { MemoryService } from "@/memory/memory.service.js";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository.js";
import { sendRouteError } from "@/utils/route-errors.js";
import memoryRoute from "./memory.js";

let root: string;
let service: MemoryService;
let app: ReturnType<typeof Fastify>;

// Only substitute the runtime root and the authenticated principal. Every
// request goes through the real service, user queue and persistent repository.
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() {
    return service;
  },
}));
vi.mock("@/db/auth.db.js", () => ({
  requireAuth: async (request: {
    headers: { authorization: string };
    authUser?: { id: number };
  }) => {
    request.authUser = { id: request.headers.authorization === "Bearer alice" ? 7 : 8 };
  },
}));

function openService() {
  return new MemoryService(
    new VersionedMemoryRepository(root),
    {
      async propose() {
        throw new Error("manual requests must not call a model");
      },
    },
    new FileMemoryTurnLedger(root),
  );
}

beforeEach(async () => {
  const directory = fileURLToPath(new URL("../../../.test-artifact/", import.meta.url));
  await fs.mkdir(directory, { recursive: true });
  root = await fs.mkdtemp(directory + "memory-routes-");
  service = openService();
  app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(memoryRoute);
});

afterEach(async () => {
  await app.close();
  await fs.rm(root, { recursive: true, force: true });
});

const request = (payload: object, actor = "alice", url = "/memory/changes") =>
  app.inject({
    method: "POST",
    url,
    headers: { authorization: `Bearer ${actor}` },
    payload,
  });

async function overview(actor = "alice") {
  const response = await app.inject({
    method: "GET",
    url: "/memory",
    headers: { authorization: `Bearer ${actor}` },
  });
  assert.equal(response.statusCode, 200, response.body);
  return response.json().data;
}

const create = {
  action: "create",
  operationId: "add-limit",
  kind: "constraint",
  content: "澄灯每分钟 23 次。",
};

test("preview, correction, forget and undo survive lost replies and a service restart", async () => {
  const created = await request(create);
  assert.equal(created.statusCode, 200, created.body);
  const { id, version } = created.json().data;
  const replace = {
    ...create,
    id,
    action: "replace",
    operationId: "correct-limit",
    expectedVersion: version,
    content: "澄灯每分钟 31 次。",
  };
  const changed = await request(replace);
  assert.equal(changed.statusCode, 200, changed.body);
  const corrected = changed.json().data;
  assert.equal(corrected.version, version + 1);
  service = openService();
  assert.deepEqual((await request(replace)).json().data, corrected);
  const stale = await request({ ...replace, operationId: "late-change" });
  assert.equal(stale.statusCode, 409, stale.body);
  const target = { id, expectedVersion: corrected.version };
  const preview = await request(target, "alice", "/memory/preview");
  assert.equal(preview.statusCode, 200, preview.body);
  assert.deepEqual(preview.json().data, {
    id,
    version: corrected.version,
    versions: [version, corrected.version],
    sourceCount: 2,
  });
  const [record] = (await overview()).records;
  assert.equal(record.version, corrected.version);
  assert.equal(record.content, replace.content);
  assert.equal(record.origin, "manual");

  const forgotten = await request({ ...target, operationId: "forget", action: "forget" });
  assert.equal(forgotten.statusCode, 200, forgotten.body);
  assert.equal(forgotten.json().data.active, false);
  assert.deepEqual((await overview()).records, []);
  const undo = {
    operationId: "restore",
    action: "undo",
    receiptId: forgotten.json().data.receiptId,
  };
  const restored = await request(undo);
  assert.equal(restored.statusCode, 200, restored.body);
  assert.equal(restored.json().data.active, true);
  assert.equal((await request({ ...undo, operationId: "restore-again" })).statusCode, 409);
  service = openService();
  assert.deepEqual((await request(undo)).json().data, restored.json().data);
  assert.equal((await overview()).records[0].content, replace.content);
});

test("a different authenticated user cannot read, change or redeem another user's receipt", async () => {
  const created = await request(create);
  assert.equal(created.statusCode, 200, created.body);
  const { id, version, receiptId } = created.json().data;
  const target = { id, expectedVersion: version };
  const responses = [
    await request(target, "bob", "/memory/preview"),
    await request({ ...target, operationId: "drop", action: "forget" }, "bob"),
    await request({ receiptId, operationId: "undo", action: "undo" }, "bob"),
  ];
  for (const response of responses) {
    assert.equal(response.statusCode, 404, response.body);
    assert.doesNotMatch(response.body, /澄灯/);
  }
  assert.deepEqual((await overview("bob")).records, []);
  assert.equal((await overview()).records.length, 1);
});

test("no forged provenance, missing version, invalid ID or legacy write can change V2", async () => {
  for (const body of [
    { ...create, sources: [{ type: "manual", operationId: "forged" }] },
    { ...create, userId: 8 },
    { ...create, operationId: "x".repeat(129) },
    { ...create, operationId: "   " },
    { action: "forget", operationId: "drop", id: "x" },
    { action: "forget", operationId: "drop", id: "x", expectedVersion: true },
    { action: "forget", operationId: "drop", id: "x", expectedVersion: 0 },
    { action: "undo", operationId: "undo" },
  ]) {
    const response = await request(body);
    assert.equal(response.statusCode, 400, response.body);
  }
  assert.deepEqual((await overview()).records, []);
  const created = await request(create);
  assert.equal(created.statusCode, 200, created.body);
  const current = await overview();
  const headers = { authorization: "Bearer alice" };
  const payload = { kind: create.kind, content: "澄灯每分钟 99 次。" };
  const url = "/memory/" + created.json().data.id;
  const legacy = [
    await app.inject({ method: "POST", url: "/memory", headers, payload }),
    await app.inject({ method: "PATCH", url, headers, payload }),
    await app.inject({ method: "DELETE", url, headers }),
  ];
  for (const response of legacy) {
    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().code, "MEMORY_UNAVAILABLE");
  }
  assert.deepEqual(await overview(), current);
});

test("storage failure never sends a receipt or changes the persisted version", async () => {
  const created = await request(create);
  assert.equal(created.statusCode, 200, created.body);
  const { id, version } = created.json().data;
  const change = {
    action: "forget",
    id,
    expectedVersion: version,
    operationId: "write-failure",
  };
  const db = new Database(memoryDatabasePath(root, 7));
  try {
    db.exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON operations
      BEGIN SELECT RAISE(ABORT, 'injected write failure'); END`);
    const failed = await request(change);
    assert.equal(failed.statusCode, 500, failed.body);
    assert.equal(failed.json().success, false);
    assert.doesNotMatch(failed.body, /receiptId|injected write failure|澄灯/);
    db.exec("DROP TRIGGER fail_receipt");
  } finally {
    db.close();
  }

  service = openService();
  assert.equal((await overview()).records[0].version, version);
  const retried = await request(change);
  assert.equal(retried.statusCode, 200, retried.body);
  assert.equal(retried.json().data.version, version + 1);
});
