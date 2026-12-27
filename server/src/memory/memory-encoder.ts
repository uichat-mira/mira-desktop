import { randomUUID } from "node:crypto";
import type { EmbeddingProvider } from "@ui-chat-mira/vector";
import { CloudflareEmbeddingProvider, OpenAiCompatibleEmbeddingProvider } from "@ui-chat-mira/vector/cloud";
import { getSqlite } from "@/db";
import { builtInProvider } from "../embeddings/local/provider";
import { builtinConfig, type ModelConfig, parseConfig, publicConfig, seal, unseal } from "../embeddings/settings";
import { discardVectors } from "./private-vectors";
import { MemoryChangeError } from "./types";

type Grant = { controller: AbortController; revision: string };
const sessions = new WeakMap<ReturnType<typeof getSqlite>, Map<number, Grant>>();
const aad = (owner: number) => Buffer.from("mira.memory.embedding/v1/" + owner);
function storage() {
  const db = getSqlite();
  if (!sessions.has(db)) {
    db.exec("CREATE TABLE IF NOT EXISTS memory_embedding_settings (user_id INTEGER PRIMARY KEY, sealed TEXT NOT NULL)");
    sessions.set(db, new Map());
  }
  return db;
}

function load(owner: number): ModelConfig {
  const row = storage().prepare("SELECT sealed FROM memory_embedding_settings WHERE user_id=?").get(owner) as
    { sealed: string } | undefined;
  if (!row) return builtinConfig;
  const { config } = unseal(aad(owner), row.sealed);
  if (!config.allowCloudTextEgress) throw new MemoryChangeError("unavailable");
  return config;
}

export function memoryModelView(owner: number) {
  try { return publicConfig(load(owner)); } catch { return null; }
}

// Bind each grant to its owner and destination. Never consult Atlas settings,
// environment providers or credentials belonging to a different consumer.
function provider(config: ModelConfig) {
  if (config.provider === "builtin") return builtInProvider();
  if (!config.allowCloudTextEgress) throw new MemoryChangeError("invalid");
  const { model, dimensions, endpoint, credential } = config;
  return config.provider === "cloudflare"
    ? new CloudflareEmbeddingProvider({ accountId: endpoint, apiToken: credential, model, dimensions })
    : new OpenAiCompatibleEmbeddingProvider({ baseUrl: endpoint, apiKey: credential, model, dimensions });
}

function grantFor(owner: number) {
  const owners = sessions.get(storage())!;
  let grant = owners.get(owner);
  if (!grant) {
    grant = { controller: new AbortController(), revision: randomUUID() };
    owners.set(owner, grant);
  }
  return grant;
}

// Evidence returned to the renderer must expire too, even after a round trip
// back to the same model. Never put a key, endpoint or credential in a receipt.
export function memoryModelRevision(owner: number) {
  return grantFor(owner).revision;
}

export function saveMemoryModel(owner: number, input: unknown) {
  let config: ModelConfig;
  try {
    // Cloud activation is a new, explicit grant. No credential inheritance.
    config = parseConfig(input, null);
    provider(config);
  } catch { throw new MemoryChangeError("invalid"); }
  try {
    if (config.provider === "builtin") {
      // Revocation must work even if the old encryption key was lost.
      storage().prepare("DELETE FROM memory_embedding_settings WHERE user_id=?").run(owner);
    } else {
      const sealed = seal(aad(owner), { ...config, verified: false });
      storage().prepare("INSERT INTO memory_embedding_settings(user_id,sealed) VALUES (?,?) " +
        "ON CONFLICT(user_id) DO UPDATE SET sealed=excluded.sealed").run(owner, sealed);
    }
  } catch { throw new MemoryChangeError("unavailable"); }
  const owners = sessions.get(storage())!;
  owners.get(owner)?.controller.abort();
  owners.delete(owner);
  discardVectors(owner);
  return publicConfig(config);
}

export function memoryEncoder(owner: number): EmbeddingProvider | undefined {
  try {
    const inner = provider(load(owner));
    const grant = grantFor(owner).controller.signal;
    return {
      descriptor: inner.descriptor, stats: inner.stats,
      async embed(texts, signal) {
        const gate = signal ? AbortSignal.any([signal, grant]) : grant;
        gate.throwIfAborted();
        const result = await inner.embed(texts, gate);
        gate.throwIfAborted();
        return result;
      },
    };
  } catch {
    // Settings unavailable: retain literal recall, never try another service.
    return undefined;
  }
}
