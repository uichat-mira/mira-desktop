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
