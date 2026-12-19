import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { getSqlite } from "@/db/index.js";
import { badRequest, createRouteError, notFound } from "@/utils/route-errors.js";
import { providerInputSchema, agentLanguageModelBindingInputSchema, agentLanguageModelRoleSchema, type ProviderInput, type PublicProvider } from "./config.js";

import type { AgentLanguageModelBindings, AgentLanguageModelRole, AgentLanguageModelBinding } from "@ui-chat-mira/core/language-models";

type Row = { id: string; user_id: number; name: string; endpoint: string; protocol: PublicProvider["protocol"]; api_key_encrypted: string | null; models_json: string };
const unavailable = () => createRouteError({ statusCode: 503, code: "LANGUAGE_MODEL_STORAGE_UNAVAILABLE", message: "Secure language model settings are unavailable; check LANGUAGE_MODEL_SETTINGS_SECRET" });
function key() {
  const secret = process.env.LANGUAGE_MODEL_SETTINGS_SECRET?.trim();
  if (!secret || secret.length < 32 || secret === "uichat-rag-test-secret-key-change-in-production") throw unavailable();
  return createHash("sha256").update(secret).digest();
}
const aad = (userId: number, id: string) => Buffer.from(`mira.language-models/v1:${userId}:${id}`);
function seal(value: string, userId: number, id: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(aad(userId, id));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}
function unseal(value: string, userId: number, id: string) {
  try {
    const parts = value.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw unavailable();
    const [iv, tag, body] = parts.slice(1).map(part => Buffer.from(part, "base64"));
    if (iv.length !== 12 || tag.length !== 16 || !body.length) throw unavailable();
    const decipher = createDecipheriv("aes-256-gcm", key(), iv);
    decipher.setAAD(aad(userId, id));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch { throw unavailable(); }
}
function publicView(row: Row): PublicProvider {
  return { id: row.id, name: row.name, endpoint: row.endpoint, protocol: row.protocol, hasApiKey: row.api_key_encrypted !== null, models: JSON.parse(row.models_json) };
}
function db() {
  const sqlite = getSqlite();
  sqlite.exec(`CREATE TABLE IF NOT EXISTS language_model_providers (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    protocol TEXT NOT NULL CHECK(protocol IN ('openai-completions','openai-responses','anthropic-messages')),
    api_key_encrypted TEXT,
    models_json TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS language_model_providers_user ON language_model_providers(user_id);
  CREATE TABLE IF NOT EXISTS agent_language_model_bindings (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('main','utility')),
    provider_id TEXT NOT NULL REFERENCES language_model_providers(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL,
    PRIMARY KEY(user_id,role)
  );`);
  return sqlite;
}
function find(userId: number, id: string): Row {
  const row = db().prepare("SELECT * FROM language_model_providers WHERE user_id=? AND id=?").get(userId, id) as Row | undefined;
  if (!row) throw notFound("Language model provider not found");
  return row;
}
function parse(input: unknown): ProviderInput {
  const result = providerInputSchema.safeParse(input);
  if (!result.success) throw badRequest("Invalid language model provider configuration");
  return result.data;
}
export const languageModelProviders = {
  list(userId: number): PublicProvider[] {
    return (db().prepare("SELECT * FROM language_model_providers WHERE user_id=? ORDER BY rowid").all(userId) as Row[]).map(publicView);
  },
  create(userId: number, input: unknown): PublicProvider {
    const next = parse(input);
    const id = randomUUID();
    const encrypted = next.apiKey ? seal(next.apiKey, userId, id) : null;
    db().prepare("INSERT INTO language_model_providers(id,user_id,name,endpoint,protocol,api_key_encrypted,models_json) VALUES(?,?,?,?,?,?,?)")
      .run(id, userId, next.name, next.endpoint, next.protocol, encrypted, JSON.stringify(next.models));
    return publicView(find(userId, id));
  },
  update(userId: number, id: string, input: unknown): PublicProvider {
    const next = parse(input);
    return db().transaction(() => {
      const row = find(userId, id);
      if (next.apiKey === undefined && row.api_key_encrypted !== null && (next.endpoint !== row.endpoint || next.protocol !== row.protocol)) {
        throw badRequest("Changing endpoint or protocol requires an explicit API key");
      }
      const bound = db().prepare("SELECT model_id FROM agent_language_model_bindings WHERE user_id=? AND provider_id=?").all(userId, id) as { model_id: string }[];
      if (bound.some(binding => !next.models.some(model => model.id === binding.model_id))) {
        throw badRequest("Clear the agent model binding before removing its model");
      }
      const encrypted = next.apiKey === undefined ? row.api_key_encrypted : next.apiKey ? seal(next.apiKey, userId, id) : null;
      db().prepare("UPDATE language_model_providers SET name=?, endpoint=?, protocol=?, api_key_encrypted=?, models_json=? WHERE user_id=? AND id=?")
        .run(next.name, next.endpoint, next.protocol, encrypted, JSON.stringify(next.models), userId, id);
      return publicView(find(userId, id));
    })();
  },
  remove(userId: number, id: string): void {
    db().transaction(() => {
      find(userId, id);
      if (db().prepare("SELECT 1 FROM agent_language_model_bindings WHERE user_id=? AND provider_id=?").get(userId, id)) {
        throw badRequest("Clear the agent model binding before deleting its provider");
      }
      db().prepare("DELETE FROM language_model_providers WHERE user_id=? AND id=?").run(userId, id);
    })();
  },
  // Internal credential access only; no HTTP endpoint returns the key.
  resolve(userId: number, id: string) {
    const row = find(userId, id);
    return { ...publicView(row), apiKey: row.api_key_encrypted === null ? "" : unseal(row.api_key_encrypted, userId, id) };
  },
};

export const agentLanguageModelBindings = {
  get(userId: number): AgentLanguageModelBindings {
    const rows = db().prepare("SELECT role, provider_id, model_id FROM agent_language_model_bindings WHERE user_id=?").all(userId) as { role: AgentLanguageModelRole; provider_id: string; model_id: string }[];
    const bindings: AgentLanguageModelBindings = { main: null, utility: null };
    for (const row of rows) bindings[row.role] = { providerId: row.provider_id, modelId: row.model_id };
    return bindings;
  },
  set(userId: number, role: unknown, input: unknown): AgentLanguageModelBinding | null {
    const parsedRole = agentLanguageModelRoleSchema.safeParse(role);
    const parsed = agentLanguageModelBindingInputSchema.safeParse(input);
    if (!parsedRole.success || !parsed.success) throw badRequest("Invalid agent model binding");
    const binding = parsed.data.binding;
    return db().transaction(() => {
      if (!binding) {
        db().prepare("DELETE FROM agent_language_model_bindings WHERE user_id=? AND role=?").run(userId, parsedRole.data);
        return null;
      }
      const provider = publicView(find(userId, binding.providerId));
      if (!provider.models.some(model => model.id === binding.modelId)) throw badRequest("Model is not configured for this provider");
      db().prepare("INSERT INTO agent_language_model_bindings(user_id,role,provider_id,model_id) VALUES(?,?,?,?) ON CONFLICT(user_id,role) DO UPDATE SET provider_id=excluded.provider_id,model_id=excluded.model_id")
        .run(userId, parsedRole.data, binding.providerId, binding.modelId);
      return binding;
    })();
  },
};
