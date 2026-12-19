import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import {
  microAppsRepository,
} from "@/db/repositories/micro-apps.repository.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { supportsMicroAppBinding, microAppRuntime } from "../runtime.js";

describe("computer_use shared registry", () => {
  beforeEach(() => {
    process.env.DATABASE_URL = `file:${createTimestampedTestArtifactPath("db", "tmp-computer-use-registry", ".sqlite")}`;
    resetDatabaseClients();
    getSqlite();
    microAppsRepository.initialize();
  });

  afterEach(() => {
    resetDatabaseClients();
    delete process.env.DATABASE_URL;
  });

  it("does not seed or register retired computer_use; legacy records are not exposed", () => {
    expect(microAppsRepository.list().map(app => app.type)).not.toContain("computer_use");
    expect(microAppRuntime.getDefinition("computer_use")).toBeNull();
    expect(supportsMicroAppBinding("desktop.computer_use_studio", "computer_use")).toBe(false);
    getSqlite().prepare("INSERT INTO micro_app_definitions (id, type, name) VALUES (?, ?, ?)").run("retired-computer-use", "computer_use", "Computer Use");
    microAppsRepository.initialize();
    expect(microAppsRepository.list().map(app => app.type)).not.toContain("computer_use");
    expect(microAppsRepository.getById("retired-computer-use")).toBeNull();
    expect(getSqlite().prepare("SELECT id FROM micro_app_definitions WHERE id = ?").get("retired-computer-use")).toBeTruthy();
  });
});
