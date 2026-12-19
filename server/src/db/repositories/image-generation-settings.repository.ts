import { trimTrailingSlash } from "@ui-chat-mira/core";
import { decryptSecret, encryptSecret } from "@/utils/crypto.js";
import { getSqlite } from "../index.js";

export type ImageConfigInput = { baseUrl: string; modelId: string; apiKey?: string };
type Row = { base_url: string; model_id: string; api_key_encrypted: string | null; enabled: number };

function read() {
  return getSqlite().prepare("SELECT * FROM image_generation_settings WHERE id = 1").get() as Row | undefined;
}

function publicConfig(row: Row) {
  return {
    baseUrl: row.base_url,
    modelId: row.model_id,
    enabled: row.enabled === 1,
    hasApiKey: Boolean(row.api_key_encrypted),
  };
}

export function validImageEndpoint(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !/[?#]/.test(url.href);
}

export const imageGenerationSettingsRepository = {
  initialize() {
    getSqlite().exec(`CREATE TABLE IF NOT EXISTS image_generation_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      base_url TEXT NOT NULL, model_id TEXT NOT NULL, api_key_encrypted TEXT,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
    )`);
  },

  get() {
    const row = read();
    return row ? publicConfig(row) : null;
  },

  credentials() {
    const row = read();
    if (!row) return null;
    return { ...publicConfig(row), apiKey: decryptSecret(row.api_key_encrypted) };
  },

  save(input: ImageConfigInput) {
    const baseUrl = trimTrailingSlash(input.baseUrl.trim());
    const modelId = input.modelId.trim();
    if (!validImageEndpoint(baseUrl) || !modelId) return null;
    const current = read();
    const encrypted = input.apiKey === undefined
      ? (current && trimTrailingSlash(current.base_url) === baseUrl ? current.api_key_encrypted : null)
      : encryptSecret(input.apiKey.trim());
    if (!encrypted) return null;
    const row = getSqlite().prepare(`INSERT INTO image_generation_settings
      (id, base_url, model_id, api_key_encrypted) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET base_url=excluded.base_url, model_id=excluded.model_id,
        api_key_encrypted=excluded.api_key_encrypted RETURNING *`).get(baseUrl, modelId, encrypted) as Row;
    return publicConfig(row);
  },

  setEnabled(enabled: boolean) {
    return getSqlite().prepare("UPDATE image_generation_settings SET enabled=? WHERE id=1")
      .run(Number(enabled)).changes === 1;
  },
};
