import { getSqlite } from "./index.js";
import { imageGenerationSettingsRepository } from "./repositories/image-generation-settings.repository.js";

// Move only the supported image row. Speech and other legacy data have separate owners.
export function migrateImageGeneration() {
  const db = getSqlite();
  db.transaction(() => {
    // Creating the destination table and moving the row commit together, including on a fresh install.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='image_generation_settings'").get()) return;
    imageGenerationSettingsRepository.initialize();
    const columns = new Set((db.prepare("PRAGMA table_info(micro_app_provider_configs)").all() as { name: string }[])
      .map(column => column.name));
    if (!["app", "kind", "base_url", "model_id", "api_key_encrypted"].every(key => columns.has(key))) return;
    const enabled = columns.has("enabled") ? "enabled" : "1";
    const moved = db.prepare(`INSERT INTO image_generation_settings
      (id, base_url, model_id, api_key_encrypted, enabled)
      SELECT 1, base_url, model_id, api_key_encrypted, ${enabled}
      FROM micro_app_provider_configs WHERE app='image_generation' AND kind='openai-compatible'`).run();
    if (moved.changes) db.exec("DELETE FROM micro_app_provider_configs WHERE app='image_generation'");
  })();
}
