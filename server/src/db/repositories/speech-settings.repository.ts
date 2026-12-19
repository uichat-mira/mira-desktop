import { trimTrailingSlash } from "@ui-chat-mira/core";
import { decryptSecret, encryptSecret } from "@/utils/crypto.js";
import { getSqlite } from "../index.js";
import { ttsProviderConfigsRepository, type TtsProviderId } from "./tts-provider-configs.repository.js";

type SpeechRow = {
  provider_id: TtsProviderId | null;
  base_url: string;
  model_id: string;
  api_key_encrypted: string | null;
};

export type SpeechUpdate = {
  config: Record<string, unknown>;
  api?: { baseUrl: string; modelId: string; apiKey?: string };
};

const read = () => getSqlite().prepare("SELECT * FROM speech_settings WHERE id = 1").get() as SpeechRow;

function resolveApi(input: SpeechUpdate) {
  const baseUrl = trimTrailingSlash(input.api?.baseUrl.trim() ?? "");
  const modelId = input.api?.modelId.trim();
  if (!baseUrl || !modelId || !/^https?:\/\//i.test(baseUrl) || !URL.canParse(baseUrl)
    || typeof input.config.voice !== "string" || !input.config.voice.trim()) {
    throw new Error("请填写有效的语音服务地址、模型和音色。");
  }
  const old = read();
  const key = input.api?.apiKey;
  const encrypted = key === undefined && baseUrl === trimTrailingSlash(old.base_url)
    ? old.api_key_encrypted : encryptSecret(key?.trim() ?? "");
  return { baseUrl, modelId, encrypted };
}

export const speechSettings = {
  previewCredentials(input: SpeechUpdate) {
    const { baseUrl, modelId, encrypted } = resolveApi(input);
    return { baseUrl, modelId, apiKey: decryptSecret(encrypted) };
  },

  initialize() {
    const db = getSqlite();
    db.exec(`CREATE TABLE IF NOT EXISTS speech_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), provider_id TEXT,
      base_url TEXT NOT NULL DEFAULT '', model_id TEXT NOT NULL DEFAULT '', api_key_encrypted TEXT
    )`);
    return db.prepare("INSERT OR IGNORE INTO speech_settings (id) VALUES (1)").run().changes === 1;
  },

  selected() {
    return read().provider_id;
  },

  overview() {
    const row = read();
    return {
      selectedProviderId: row.provider_id,
      api: { baseUrl: row.base_url, modelId: row.model_id, hasApiKey: Boolean(row.api_key_encrypted) },
      providers: ttsProviderConfigsRepository.list(),
    };
  },

  credentials() {
    const row = read();
    if (!row.base_url || !row.model_id) throw new Error("请先配置语音服务。");
    return { baseUrl: row.base_url, modelId: row.model_id, apiKey: decryptSecret(row.api_key_encrypted) };
  },

  save(providerId: TtsProviderId, input: SpeechUpdate) {
    const db = getSqlite();
    return db.transaction(() => {
      if (providerId === "api_provider") {
        const { baseUrl, modelId, encrypted } = resolveApi(input);
        db.prepare("UPDATE speech_settings SET base_url=?, model_id=?, api_key_encrypted=?")
          .run(baseUrl, modelId, encrypted);
      }
      ttsProviderConfigsRepository.saveConfig(providerId, input.config);
      db.prepare("UPDATE speech_settings SET provider_id=?").run(providerId);
      return this.overview();
    })();
  },
};
