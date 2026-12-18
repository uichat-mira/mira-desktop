import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { microAppCapabilityService } from "./micro-app-capability.service.js";

const databasePath = createTimestampedTestArtifactPath(
  "db",
  "micro-app-capability",
  ".sqlite",
);

describe("microAppCapabilityService", () => {
  beforeAll(() => {
    process.env.DATABASE_URL = `file:${databasePath}`;
    resetDatabaseClients();
    initializeModelConfigDatabase();
  });

  afterAll(() => {
    resetDatabaseClients();
    delete process.env.DATABASE_URL;
  });

  it("ignores old bindings while keeping TTS", () => {
    microAppCapabilityService.save({capabilityCode: "tts", providerId: "piper_local"});
    expect(microAppCapabilityService.list().map(x => x.capabilityCode)).toEqual(["tts"]);
    getSqlite().exec("UPDATE micro_app_capability_bindings SET capability_code = 'imageGeneration', provider_id = 'api_provider' WHERE capability_code = 'tts'");
    expect(microAppCapabilityService.list()).toEqual([]);
  });

  it("rejects a provider that does not belong to the micro-app", () => {
    expect(() =>
      microAppCapabilityService.save({
        capabilityCode: "tts",
        providerId: "invalid" as never,
      }),
    ).toThrow("不支持能力");
  });
});
