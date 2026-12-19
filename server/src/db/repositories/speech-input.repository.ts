import { trimTrailingSlash } from "@ui-chat-mira/core";
import { decryptSecret, encryptSecret } from "@/utils/crypto.js";
import { getSqlite } from "../index.js";

export type InputEngine = "api" | "macos";
export interface InputSettings {
  engine?: InputEngine;
  localLanguage?: string;
  baseUrl: string;
  modelId: string;
  deviceId: string;
  language: string;
  apiKey?: string;
}

type Row = Required<Omit<InputSettings, "apiKey">> & { encrypted: string | null; revision: number };

function read() {
  return getSqlite().prepare("SELECT * FROM speech_input WHERE id = 1").get() as Row;
}

export function initializeSpeechInput() {
  const db = getSqlite();
  db.exec(`CREATE TABLE IF NOT EXISTS speech_input (
    id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL DEFAULT 0,
    baseUrl TEXT NOT NULL DEFAULT '', modelId TEXT NOT NULL DEFAULT '',
    deviceId TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT '', encrypted TEXT
  );
  INSERT OR IGNORE INTO speech_input (id) VALUES (1)`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('speech_input') WHERE name='engine'").get()) {
    db.transaction(() => {
      db.exec(`ALTER TABLE speech_input ADD COLUMN engine TEXT NOT NULL DEFAULT 'api' CHECK(engine IN ('api','macos'));
        ALTER TABLE speech_input ADD COLUMN localLanguage TEXT NOT NULL DEFAULT ''`);
    })();
  }
}

export function inputSettings() {
  const { engine, localLanguage, baseUrl, modelId, deviceId, language, encrypted, revision } = read();
  return { engine, localLanguage, baseUrl, modelId, deviceId, language, hasApiKey: Boolean(encrypted), revision };
}

export function saveInputSettings(input: InputSettings) {
  if (input.engine === "macos") {
    if (!input.localLanguage) throw new Error("Invalid transcription settings");
    getSqlite().prepare(`UPDATE speech_input SET revision = revision + 1, engine = 'macos',
      localLanguage = ?, deviceId = ? WHERE id = 1`).run(input.localLanguage, input.deviceId);
    return inputSettings();
  }
  const url = new URL(input.baseUrl.trim());
  const model = input.modelId.trim();
  const language = input.language.trim().toLowerCase();
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      /[?#]/.test(url.href) || !model || (language && !/^[a-z]{2}$/.test(language))) {
    throw new Error("Invalid transcription settings");
  }
  const base = trimTrailingSlash(url.href);
  const current = read();
  const key = input.apiKey === undefined && base === current.baseUrl
    ? current.encrypted : encryptSecret(input.apiKey?.trim());
  getSqlite().prepare(`UPDATE speech_input SET revision = revision + 1,
    engine = 'api', baseUrl = ?, modelId = ?, deviceId = ?, language = ?, encrypted = ? WHERE id = 1`)
    .run(base, model, input.deviceId, language, key);
  return inputSettings();
}

export function transcriptionTarget(revision: number) {
  const row = read();
  if (revision !== row.revision) return;
  if (row.engine === "macos") return { engine: "macos" as const, language: row.localLanguage };
  if (row.engine !== "api" || !row.baseUrl) return;
  return { engine: "api" as const, baseUrl: row.baseUrl, modelId: row.modelId,
    language: row.language, apiKey: decryptSecret(row.encrypted) };
}
