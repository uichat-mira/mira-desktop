import { AtlasError, buildEmbeddingFingerprint, type EmbeddingProvider } from "@ui-chat-mira/atlas";
import { getSqlite } from "@/db/index.js";
import { bindGrant, configuredProvider } from "../embeddings/provider.js";
import { type ModelConfig, parseConfig, publicConfig } from "../embeddings/settings.js";
import { seal, settingsKeyAvailable, unseal } from "../embeddings/sealed-settings.js";
import type { AtlasHost } from "./host.js";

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

type AuthorizedProvider = EmbeddingProvider & { revoke: () => void };

function authorize(config: ModelConfig): AuthorizedProvider | null {
  const provider = configuredProvider(config, buildEmbeddingFingerprint);
  if (!provider) return null;
  const grant = new AbortController();
  const guarded = bindGrant(provider, grant.signal, aborted => new AtlasError(
    "EMBEDDING_FAILED",
    aborted ? "Atlas embedding authorization or request ended" : "Atlas embedding provider failed",
  ));
  return { ...guarded, revoke: () => grant.abort() };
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
    return {
      status: this.status, storageAvailable: settingsKeyAvailable(),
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
