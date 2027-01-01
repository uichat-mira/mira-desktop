import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MEMORY_SCHEMA_VERSION, memoryPaths } from "../memory-layout";
import { createMemoryService } from "../memory-store";
import { withMemoryDatabase } from "../memory-versions";

const base = fileURLToPath(new URL("../../../../.test-artifact/consolidation/", import.meta.url));
let root: string;
const open = () => createMemoryService(root, {
  async propose() { throw Error("Migration must not call a model"); },
});
beforeEach(() => {
  mkdirSync(base, { recursive: true });
  root = mkdtempSync(path.join(base, "profile-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("requires the explicit V1 cutover and initializes an empty owner independently", async () => {
  const paths = memoryPaths(root, 1);
  mkdirSync(paths.legacy, { recursive: true });
  expect(() => open().consolidationState(1)).toThrowError(/unavailable/);
  expect(open().consolidationState(2).settings.grant).toBeUndefined();
  expect(open().hasVersionedStore(1)).toBe(false);
  await open().upgradeProfile(1);
  for (const owner of [1, 2]) {
    const state = open().consolidationState(owner);
    expect(state).toMatchObject({ enabled: 1, autoRemember: 0, settings: { model: null, frequency: { mode: "idle" } } });
    expect(state.settings.grant).toBeUndefined();
  }
});

it("adds an empty observation store to version 3 without changing its grant", async () => {
  const service = open();
  await service.setAutoRemember(1, true);
  const epoch = randomUUID();
  await service.updateConsolidation(1, state => ({
    ...state.settings,
    grant: { profileId: randomUUID(), epoch, generation: randomUUID(), embedding: randomUUID() },
  }));
  const before = service.consolidationState(1);
  withMemoryDatabase(root, 1, db =>
    db.exec("DROP TRIGGER withdraw_observations; DROP TABLE observations; PRAGMA user_version=3"),
  );
  expect(open().consolidationState(1)).toEqual(before);
  expect(open().observations(1, epoch)).toEqual([]);
});

it.each(["disabled", "explicit", "learning"])("upgrades the actual V2 layout after process death (%s)", async mode => {
  const service = open();
  const first = await service.change(1, {
    action: "create", kind: "preference", content: "周报先写结论", operationId: randomUUID(),
  });
  await service.change(1, {
    action: "replace", id: first.id, expectedVersion: 1, kind: "preference",
    content: "周报先写摘要", operationId: randomUUID(),
  });
  const forgotten = await service.change(1, {
    action: "forget", id: first.id, expectedVersion: 2, operationId: randomUUID(),
  });
  if (mode === "learning") await service.setAutoRemember(1, true);
  if (mode === "disabled") await service.setEnabled(1, false);
  const previous = await service.getOverview(1);
  const file = memoryPaths(root, 1).database;
  const db = new Database(file);
  db.exec("DROP TRIGGER withdraw_observations; DROP TABLE observations; ALTER TABLE settings DROP COLUMN consolidation; PRAGMA user_version=2");
  if (mode !== "learning") db.exec("ALTER TABLE settings DROP COLUMN learningEpoch");
  db.close();

  // Exit without close/COMMIT. The next opener must let SQLite undo the DDL.
  const crash = spawnSync(process.execPath, ["-e", `
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
    db.exec("BEGIN IMMEDIATE; ALTER TABLE settings ADD COLUMN consolidation TEXT; PRAGMA user_version=3");
    process.exit(17);
  `, file]);
  expect(crash.status, String(crash.stderr)).toBe(17);
  const reopened = open();
  expect(await reopened.getOverview(1)).toEqual(previous);
  expect(reopened.consolidationState(1).settings.grant).toBeUndefined();
  withMemoryDatabase(root, 1, connection => {
    expect(connection.pragma("user_version", { simple: true })).toBe(MEMORY_SCHEMA_VERSION);
    expect(connection.prepare("SELECT count(*) FROM revisions").pluck().get()).toBe(3);
    expect(connection.prepare("SELECT count(*) FROM operations").pluck().get()).toBe(3);
  });
  await reopened.change(1, { action: "undo", receiptId: forgotten.receiptId, operationId: randomUUID() });
  expect((await open().getOverview(1)).records).toMatchObject([{ version: 4, content: "周报先写摘要" }]);
});
