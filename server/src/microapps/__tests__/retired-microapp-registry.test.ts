import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

  it("preserves retired mail tables and their contents when reopening an existing database", () => {
    const db = getSqlite();
    db.exec("CREATE TABLE mail_accounts (id TEXT PRIMARY KEY, smtp_password_encrypted TEXT); CREATE TABLE mail_folders (id TEXT PRIMARY KEY, account_id TEXT); CREATE TABLE mail_messages (id TEXT PRIMARY KEY, folder_id TEXT, subject TEXT)");
    db.prepare("INSERT INTO mail_accounts VALUES (?, ?)").run("account-1", "encrypted-fixture");
    db.prepare("INSERT INTO mail_folders VALUES (?, ?)").run("folder-1", "account-1");
    db.prepare("INSERT INTO mail_messages VALUES (?, ?, ?)").run("message-1", "folder-1", "Archived mail");
    resetDatabaseClients();
    microAppsRepository.initialize();
    const reopened = getSqlite();
    expect(reopened.prepare("SELECT smtp_password_encrypted FROM mail_accounts WHERE id = ?").get("account-1")).toEqual({ smtp_password_encrypted: "encrypted-fixture" });
    expect(reopened.prepare("SELECT account_id FROM mail_folders WHERE id = ?").get("folder-1")).toEqual({ account_id: "account-1" });
    expect(reopened.prepare("SELECT subject FROM mail_messages WHERE id = ?").get("message-1")).toEqual({ subject: "Archived mail" });
    expect(microAppsRepository.getByType("knowledge_query")).not.toBeNull();
  });

  it("does not expose or delete a persisted CodeGraph definition", () => {
    const db = getSqlite();
    db.prepare("INSERT INTO micro_app_definitions (id, type, name, runtime_key) VALUES (?, ?, ?, ?)").run("legacy-cg", "codegraph", "CodeGraph", "codegraph");
    microAppsRepository.initialize();
    expect(microAppsRepository.getById("legacy-cg")).toBeNull();
    expect(microAppsRepository.list().some((item) => item.id === "legacy-cg")).toBe(false);
    expect(microAppRuntime.getDefinition("codegraph")).toBeNull();
    expect(db.prepare("SELECT id FROM micro_app_definitions WHERE id = ?").get("legacy-cg")).toEqual({ id: "legacy-cg" });
  });

  it("does not expose or delete a persisted News Hub definition on restart", () => {
    const db = getSqlite();
    db.prepare("INSERT INTO micro_app_definitions (id, type, name, runtime_key) VALUES (?, ?, ?, ?)").run("legacy-news", "news_hub", "News Hub", "news_hub");
    microAppsRepository.initialize();
    expect(microAppsRepository.list().some((item) => item.id === "legacy-news")).toBe(false);
    expect(microAppsRepository.getById("legacy-news")).toBeNull();
    expect(microAppsRepository.getByType("knowledge_query")).not.toBeNull();
    expect(microAppRuntime.getDefinition("news_hub")).toBeNull();
    expect(db.prepare("SELECT id FROM micro_app_definitions WHERE id = ?").get("legacy-news")).toEqual({ id: "legacy-news" });
  });
});
