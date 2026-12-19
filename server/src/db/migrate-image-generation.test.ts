import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { encryptSecret } from "@/utils/crypto.js";
import { getSqlite, resetDatabaseClients } from "./index.js";
import { migrateImageGeneration } from "./migrate-image-generation.js";
import { imageGenerationSettingsRepository as settings } from "./repositories/image-generation-settings.repository.js";

beforeEach(() => {
  resetDatabaseClients();
  vi.stubEnv("DATABASE_URL", "file:" + createTimestampedTestArtifactPath("db", "image-upgrade", ".sqlite"));
});
afterEach(() => {
  resetDatabaseClients();
  vi.unstubAllEnvs();
});

function legacy(withSwitch: boolean) {
  const db = getSqlite();
  db.exec(`CREATE TABLE micro_app_provider_configs (
    app TEXT PRIMARY KEY, kind TEXT, base_url TEXT, model_id TEXT, api_key_encrypted TEXT
    ` + (withSwitch ? ", enabled INTEGER DEFAULT 0" : "") + `)`);
  db.prepare(`INSERT INTO micro_app_provider_configs (app,kind,base_url,model_id,api_key_encrypted)
    VALUES ('image_generation','openai-compatible','https://example.invalid/v1','gpt-image-1',?)`)
    .run(encryptSecret("test-key"));
  db.exec("INSERT INTO micro_app_provider_configs (app) VALUES ('tts')");
  return db;
}

it.each([true, false])("moves credentials once and preserves switch semantics (column present: %s)", withSwitch => {
  const db = legacy(withSwitch);
  migrateImageGeneration();
  expect(settings.credentials()).toMatchObject({ enabled: !withSwitch, apiKey: "test-key", modelId: "gpt-image-1" });
  expect(db.prepare("SELECT app FROM micro_app_provider_configs").all()).toEqual([{ app: "tts" }]);
  db.exec("DROP TABLE micro_app_provider_configs");
  settings.save({ baseUrl: "https://example.invalid/v1", modelId: "updated" });
  resetDatabaseClients();
  migrateImageGeneration();
  expect(settings.credentials()).toMatchObject({ modelId: "updated", enabled: !withSwitch, apiKey: "test-key" });
});

it("rolls back the entire move on failure and retries on restart", () => {
  const db = legacy(true);
  db.exec("CREATE TRIGGER fail_move BEFORE DELETE ON micro_app_provider_configs BEGIN SELECT RAISE(ABORT,'interrupt'); END");
  expect(migrateImageGeneration).toThrow("interrupt");
  db.exec("DROP TRIGGER fail_move");
  migrateImageGeneration();
  expect(settings.credentials()?.apiKey).toBe("test-key");
});

it("does not create a legacy table or import a stale binding after first startup", () => {
  migrateImageGeneration();
  legacy(false);
  migrateImageGeneration();
  expect(settings.get()).toBeNull();
});
