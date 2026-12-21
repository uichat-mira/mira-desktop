import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateRetiredDesktopData } from "@/db/retired-desktop-cleanup.js";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { microAppsRepository } from "@/db/repositories/micro-apps.repository.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { microAppRuntime } from "../runtime.js";

describe("retired microapp registry", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = "file:" + createTimestampedTestArtifactPath("db", "retired-microapp", ".sqlite");
    resetDatabaseClients();
    getSqlite();
    microAppsRepository.initialize();
  });

  afterEach(() => {
    resetDatabaseClients();
    delete process.env.DATABASE_URL;
  });

  it("never seeds or exposes the retired capture studio on upgrade", () => {
    const db = getSqlite();
    const type = "evolving_knowledge";
    const lookup = db.prepare("SELECT id FROM micro_app_definitions WHERE type = ?");
    expect(lookup.get(type)).toBeUndefined();
    db.prepare("INSERT INTO micro_app_definitions (id, type, name, runtime_key) VALUES (?, ?, ?, ?)")
      .run("legacy-studio", type, "洞见", type);
    microAppsRepository.initialize();
    expect(microAppsRepository.getById("legacy-studio")).toBeNull();
    expect(microAppsRepository.list()).toEqual([]);
    expect(microAppRuntime.getDefinition(type)).toBeNull();
    expect(lookup.get(type)).toEqual({ id: "legacy-studio" });
  });

  it("removes retired mail tables on upgrade", () => {
    const db = getSqlite();
    db.exec("CREATE TABLE mail_accounts (id TEXT PRIMARY KEY, smtp_password_encrypted TEXT); CREATE TABLE mail_folders (id TEXT PRIMARY KEY, account_id TEXT); CREATE TABLE mail_messages (id TEXT PRIMARY KEY, folder_id TEXT, subject TEXT)");
    db.prepare("INSERT INTO mail_accounts VALUES (?, ?)").run("account-1", "encrypted-fixture");
    db.prepare("INSERT INTO mail_folders VALUES (?, ?)").run("folder-1", "account-1");
    db.prepare("INSERT INTO mail_messages VALUES (?, ?, ?)").run("message-1", "folder-1", "Archived mail");
    resetDatabaseClients();
    microAppsRepository.initialize();
    const reopened = getSqlite();
    migrateRetiredDesktopData(reopened);
    expect(reopened.prepare("SELECT name FROM sqlite_master WHERE name IN ('mail_accounts','mail_folders','mail_messages')").all()).toEqual([]);
    expect(microAppsRepository.getByType("knowledge_query")).toBeNull();
  });

  it("does not expose a persisted CodeGraph definition and removes it on upgrade", () => {
    const db = getSqlite();
    db.prepare("INSERT INTO micro_app_definitions (id, type, name, runtime_key) VALUES (?, ?, ?, ?)").run("legacy-cg", "codegraph", "CodeGraph", "codegraph");
    microAppsRepository.initialize();
    expect(microAppsRepository.getById("legacy-cg")).toBeNull();
    expect(microAppsRepository.list().some((item) => item.id === "legacy-cg")).toBe(false);
    expect(microAppRuntime.getDefinition("codegraph")).toBeNull();
    migrateRetiredDesktopData(db);
    expect(db.prepare("SELECT id FROM micro_app_definitions WHERE id = ?").get("legacy-cg")).toBeUndefined();
  });

  it("does not expose a persisted News Hub definition and removes it on upgrade", () => {
    const db = getSqlite();
    db.prepare("INSERT INTO micro_app_definitions (id, type, name, runtime_key) VALUES (?, ?, ?, ?)").run("legacy-news", "news_hub", "News Hub", "news_hub");
    microAppsRepository.initialize();
    expect(microAppsRepository.list().some((item) => item.id === "legacy-news")).toBe(false);
    expect(microAppsRepository.getById("legacy-news")).toBeNull();
    expect(microAppsRepository.getByType("knowledge_query")).toBeNull();
    expect(microAppRuntime.getDefinition("news_hub")).toBeNull();
    migrateRetiredDesktopData(db);
    expect(db.prepare("SELECT id FROM micro_app_definitions WHERE id = ?").get("legacy-news")).toBeUndefined();
  });
});
