import { getSqlite } from "./index.js";
import { speechSettings } from "./repositories/speech-settings.repository.js";

export function migrateSpeech() {
  const db = getSqlite();
  db.transaction(() => {
    // Creating the singleton and importing its settings are one atomic upgrade.
    if (!speechSettings.initialize()) return;
    const columns = (table: string) => new Set(
      (db.prepare("PRAGMA table_info(" + table + ")").all() as { name: string }[]).map(c => c.name),
    );
    const api = columns("micro_app_provider_configs");
    if (["app", "kind", "base_url", "model_id", "api_key_encrypted"].every(k => api.has(k))) {
      const moved = db.prepare(`UPDATE speech_settings SET (base_url, model_id, api_key_encrypted) =
        (SELECT base_url, model_id, api_key_encrypted FROM micro_app_provider_configs WHERE app='tts')
        WHERE EXISTS (SELECT 1 FROM micro_app_provider_configs WHERE app='tts' AND kind='openai-compatible'
          AND trim(base_url) <> '' AND trim(model_id) <> '')`).run();
      if (moved.changes) db.exec("DELETE FROM micro_app_provider_configs WHERE app='tts'");
    }
    const bindings = columns("micro_app_capability_bindings");
    if (["provider_id", "enabled", "micro_app_code", "capability_code"].every(k => bindings.has(k))) {
      db.exec(`UPDATE speech_settings SET provider_id = (
        SELECT b.provider_id FROM micro_app_capability_bindings b
        JOIN tts_provider_configs p ON p.provider_id=b.provider_id AND p.enabled=1
        WHERE b.micro_app_code='tts' AND b.capability_code='tts' AND b.enabled=1
        AND (b.provider_id='piper_local' OR (b.provider_id='api_provider' AND speech_settings.base_url <> ''))
      )`);
    }
  })();
}
