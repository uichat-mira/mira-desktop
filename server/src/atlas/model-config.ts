import { trimTrailingSlash } from "@ui-chat-mira/core";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { AtlasError, createEmbeddingFromEnv, type EmbeddingProvider } from "@ui-chat-mira/atlas";
import { getSqlite } from "@/db/index.js";
import type { AtlasHost } from "./host.js";

type Provider = "cloudflare" | "openai-compatible";
type ModelConfig = {
  provider: Provider;
  model: string;
  dimensions: number;
  endpoint: string;
  credential: string;
  allowCloudTextEgress: boolean;
};
type PublicConfig = Omit<ModelConfig, "credential"> & { hasCredential: boolean };
type ConfigStatus = "unconfigured" | "authorization-required" | "configured" | "unavailable";
const AAD = Buffer.from("mira.atlas.model-config/v1");
const STORAGE_ERROR = "Atlas model settings are unavailable; check the dedicated settings key";
const invalid = () => new AtlasError("INVALID_ARGUMENT", "Invalid Atlas model configuration");
const unavailable = () => new AtlasError("EMBEDDING_NOT_CONFIGURED", STORAGE_ERROR);

function settingsKey(): Buffer {
  // The source Desktop backend can run without NODE_ENV. Never change the
  // process-wide key used by unrelated connectors or retry failed decryption.
  const dev = process.env.NODE_ENV === "development" ||
    (process.env.NODE_ENV === undefined && process.env.UI_CHAT_CLOUD_IPC_CHILD === "1");
  const value = (process.env.SETTINGS_SECRET ??
    (dev ? process.env.LANGUAGE_MODEL_SETTINGS_SECRET : undefined))?.trim();
  if (!value || value.length < 32 || value === "uichat-rag-test-secret-key-change-in-production") {
    throw unavailable();
  }
  return createHash("sha256").update(value).digest();
}

function seal(config: ModelConfig & { verified: boolean }): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", settingsKey(), iv);
  cipher.setAAD(AAD);
  const body = Buffer.concat([cipher.update(JSON.stringify(config), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
}

function unseal(value: string) {
  try {
    const parts = value.split(".");
    if (parts.length !== 4 || parts[0] !== "v1") throw unavailable();
    const decode = (v: string) => {
      const b = Buffer.from(v, "base64");
      if (!b.length || b.toString("base64") !== v) throw unavailable();
      return b;
    };
    const iv = decode(parts[1]), tag = decode(parts[2]), body = decode(parts[3]);
    if (iv.length !== 12 || tag.length !== 16) throw unavailable();
    const decipher = createDecipheriv("aes-256-gcm", settingsKey(), iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const { verified, ...config } = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
    return { config: parseConfig(config, null), verified: verified === true };
  } catch {
    throw unavailable();
  }
}

function textField(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw invalid();
  return value.trim();
}

function parseConfig(value: unknown, previous: ModelConfig | null): ModelConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(k => !["provider","model","dimensions","endpoint","credential","allowCloudTextEgress"].includes(k))) throw invalid();
  if (v.provider !== "cloudflare" && v.provider !== "openai-compatible") throw invalid();
  const model = textField(v.model, 256);
  if (!/^[A-Za-z0-9@._:/-]+$/.test(model) || model.includes("..")) throw invalid();
  if (typeof v.dimensions !== "number" || !Number.isInteger(v.dimensions) || v.dimensions < 1 || v.dimensions > 8192 || typeof v.allowCloudTextEgress !== "boolean") throw invalid();
  let endpoint = textField(v.endpoint, 1024);
  if (v.provider === "cloudflare") {
    if (!/^[a-fA-F0-9]{32}$/.test(endpoint) || !/^@cf\/[A-Za-z0-9._/-]+$/.test(model)) throw invalid();
    endpoint = endpoint.toLowerCase();
  } else {
    let url: URL;
    try { url = new URL(endpoint); } catch { throw invalid(); }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw invalid();
    endpoint = trimTrailingSlash(url.href);
  }
  // A retained credential may only be used for the same account/endpoint.
  const credential = v.credential === undefined
    ? (previous?.provider === v.provider && previous.endpoint === endpoint ? previous.credential : "")
    : textField(v.credential, 8192);
  if (!credential) throw invalid();
  return { provider: v.provider, model, dimensions: v.dimensions, endpoint, credential, allowCloudTextEgress: v.allowCloudTextEgress };
}

function publicConfig(config: ModelConfig): PublicConfig {
  const { credential, ...metadata } = config;
  return { ...metadata, hasCredential: !!credential };
}

function table() {
  const db = getSqlite();
  db.exec("CREATE TABLE IF NOT EXISTS atlas_model_settings (id INTEGER PRIMARY KEY CHECK(id=1), sealed TEXT NOT NULL)");
  return db;
}
function load() {
  const row = table().prepare("SELECT sealed FROM atlas_model_settings WHERE id=1").get() as {sealed:string} | undefined;
  return row ? unseal(row.sealed) : null;
}
function persist(config: ModelConfig, verified = false): void {
  const encrypted = seal({ ...config, verified });
  table().prepare("INSERT INTO atlas_model_settings(id,sealed) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed").run(encrypted);
}

function configuredProvider(config: ModelConfig): EmbeddingProvider {
  // Deliberately do not merge process.env; CLI credentials are independent.
  return createEmbeddingFromEnv({
    ATLAS_ALLOW_CLOUD_TEXT_EGRESS: config.allowCloudTextEgress ? "1" : "0",
    ATLAS_EMBED_PROVIDER: config.provider,
    ...(config.provider === "cloudflare" ? {
      ATLAS_CF_ACCOUNT_ID: config.endpoint, ATLAS_CF_API_TOKEN: config.credential,
      ATLAS_CF_EMBED_MODEL: config.model, ATLAS_CF_EMBED_DIM: String(config.dimensions),
    } : {
      ATLAS_OPENAI_BASE_URL: config.endpoint, ATLAS_OPENAI_API_KEY: config.credential,
      ATLAS_OPENAI_EMBED_MODEL: config.model, ATLAS_OPENAI_EMBED_DIM: String(config.dimensions),
    }),
  });
}

/** The same gate covers indexing, search and connection tests; revocation
 * signals ongoing HTTP work and fences all later provider batches. */
class AuthorizedProvider implements EmbeddingProvider {
  private readonly revoked = new AbortController();
  constructor(private readonly inner: EmbeddingProvider) {}
  get descriptor() { return this.inner.descriptor; }
  get stats() { return this.inner.stats; }
  revoke() { this.revoked.abort(); }
  async embed(texts: string[], signal?: AbortSignal): Promise<Float32Array[]> {
    const gate = signal ? AbortSignal.any([signal, this.revoked.signal]) : this.revoked.signal;
    gate.throwIfAborted();
    try {
      const result = await this.inner.embed(texts, gate);
      gate.throwIfAborted();
      return result;
    } catch {
      throw new AtlasError("EMBEDDING_FAILED", gate.aborted ? "Atlas embedding authorization or request ended" : "Atlas embedding provider failed");
    }
  }
}

export class AtlasModelSettings {
  onVerification?: () => Promise<void>;
  private tested: AuthorizedProvider | null = null;
  get verified() { return !!this.active && this.tested === this.active && !this.changing && !this.closed; }
  invalidateVerification() {
    this.tested = null;
    if (this.config) persist(this.config);
  }
  private config: ModelConfig | null = null;
  private active: AuthorizedProvider | null = null;
  private status: ConfigStatus = "unconfigured";
  private changing = false;
  private closed = false;
  private initialized = false;
  private readonly connectionTests = new Set<Promise<unknown>>();

  constructor(private readonly host: AtlasHost) {}

  view() {
    let storageAvailable = true;
    try { settingsKey(); } catch { storageAvailable = false; }
    return {
      status: this.status, storageAvailable,
      config: this.config ? publicConfig(this.config) : null,
      providerFingerprint: this.active?.descriptor.fingerprint ?? null,
      changing: this.changing,
    };
  }

  /** Host must be started management-only before restoring configuration. */
  async restore(): Promise<void> {
    if (this.closed || this.changing || this.initialized) throw new AtlasError("CONFLICT", "Atlas model settings busy");
    this.changing = true;
    try {
      const saved = load();
      if (!saved) return;
      this.config = saved.config;
      await this.activate(saved.config);
      if (saved.verified) this.tested = this.active;
    } catch {
      this.status = "unavailable";
      throw unavailable();
    } finally { this.initialized = true; this.changing = false; }
  }

  async save(input: unknown) {
    if (this.closed || this.changing || !this.initialized) throw new AtlasError("CONFLICT", "Atlas model settings busy");
    const config = parseConfig(input, this.config);
    // Construct/validate before changing durable settings; no network here.
    const next = config.allowCloudTextEgress ? new AuthorizedProvider(configuredProvider(config)) : null;
    this.changing = true;
    try {
      // Commit first, then synchronously revoke before yielding to any other
      // request. A storage failure leaves the previously acknowledged grant intact.
      persist(config);
      this.config = config;
      await this.activate(config, next);
    } finally { this.changing = false; }
    await this.onVerification?.();
    return this.view();
  }

  private async activate(config: ModelConfig, prepared?: AuthorizedProvider | null) {
    const next = prepared === undefined
      ? (config.allowCloudTextEgress ? new AuthorizedProvider(configuredProvider(config)) : null)
      : prepared;
    this.tested = null;
    this.active?.revoke();
    this.active = null;
    this.status = config.allowCloudTextEgress ? "unavailable" : "authorization-required";
    try {
      const rebuild = next ? await this.host.access(r =>
        r.store.getIndexTarget()?.descriptor.fingerprint !== next.descriptor.fingerprint) : false;
      if (this.closed) throw unavailable();
      await this.host.bindProvider(next, rebuild);
      if (this.closed) throw unavailable();
      this.active = next;
      this.status = next ? "configured" : "authorization-required";
    } catch {
      next?.revoke();
      this.status = "unavailable";
      throw unavailable();
    }
  }

  async testConnection() {
    if (this.closed || this.changing || !this.active) {
      throw new AtlasError("EMBEDDING_NOT_CONFIGURED", "Atlas requires an active model and explicit text egress authorization");
    }
    const provider = this.active;
    try {
      const pending = provider.embed(["Atlas embedding connection test."]);
      this.connectionTests.add(pending);
      let vectors: Float32Array[];
      try { vectors = await pending; } finally { this.connectionTests.delete(pending); }
      if (this.active !== provider || this.closed) throw unavailable();
      persist(this.config!, true);
      this.tested = provider;
      await this.onVerification?.();
      return { ok: true, dimensions: vectors[0].length, fingerprint: provider.descriptor.fingerprint };
    } catch {
      if (this.active === provider && !this.closed) {
        this.invalidateVerification();
        await this.onVerification?.();
      }
      // Never relay arbitrary upstream response bodies, credentials or text.
      throw new AtlasError("EMBEDDING_FAILED", "Atlas model connection test failed");
    }
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([...this.connectionTests]);
    // Host graceful shutdown owns admitted indexing. Do not mark it as
    // user-cancelled merely because the process is closing.
  }
}
