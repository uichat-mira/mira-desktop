import { AtlasError, createEmbeddingFromEnv, type EmbeddingProvider } from "@ui-chat-mira/atlas";
import { getSqlite } from "@/db/index.js";
import type { AtlasHost } from "./host.js";

import { builtInProvider } from "../embeddings/local/provider.js";
import { type ModelConfig, parseConfig, publicConfig, seal, settingsKey, unseal } from "../embeddings/settings.js";

type ConfigStatus = "unconfigured" | "authorization-required" | "configured" | "unavailable";
const AAD = Buffer.from("mira.atlas.model-config/v1");
const STORAGE_ERROR = "Atlas model settings are unavailable; check the dedicated settings key";
const invalid = () => new AtlasError("INVALID_ARGUMENT", "Invalid Atlas model configuration");
const unavailable = () => new AtlasError("EMBEDDING_NOT_CONFIGURED", STORAGE_ERROR);

function table() {
  const db = getSqlite();
  db.exec("CREATE TABLE IF NOT EXISTS atlas_model_settings (id INTEGER PRIMARY KEY CHECK(id=1), sealed TEXT NOT NULL)");
  return db;
}
function load() {
  const row = table().prepare("SELECT sealed FROM atlas_model_settings WHERE id=1").get() as {sealed:string} | undefined;
  return row ? unseal(AAD, row.sealed) : null;
}
function persist(config: ModelConfig, verified = false): void {
  let encrypted: string;
  try { encrypted = seal(AAD, { ...config, verified }); } catch { throw unavailable(); }
  table().prepare("INSERT INTO atlas_model_settings(id,sealed) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET sealed=excluded.sealed").run(encrypted);
}

function configuredProvider(config: ModelConfig): EmbeddingProvider {
  if (config.provider === "builtin") return builtInProvider();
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

function authorize(config: ModelConfig) {
  return config.provider === "builtin" || config.allowCloudTextEgress
    ? new AuthorizedProvider(configuredProvider(config)) : null;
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
    let config: ModelConfig;
    try { config = parseConfig(input, this.config); } catch { throw invalid(); }
    // Construct/validate before changing durable settings; no network here.
    const next = authorize(config);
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
    const next = prepared === undefined ? authorize(config) : prepared;
    this.tested = null;
    this.active?.revoke();
    this.active = null;
    this.status = next ? "unavailable" : "authorization-required";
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
