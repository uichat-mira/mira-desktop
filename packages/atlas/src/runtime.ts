import { AtlasDatabase } from './db.ts';
import {
  CachedEmbeddingProvider,
  createEmbeddingFromEnvIfConfigured,
  type EmbeddingProvider,
} from './embeddings.ts';
import { AtlasManager } from './manager.ts';
import { AtlasReader } from './reader.ts';
import { AtlasStore } from './store.ts';
import { resolveDatabasePath, type DatabasePathOptions } from './config.ts';

export interface OpenAtlasOptions extends DatabasePathOptions {
  /** Injected provider (or null to disable indexing). Omit to read explicit environment config. */
  provider?: EmbeddingProvider | null;
  env?: NodeJS.ProcessEnv;
}

export interface AtlasRuntime {
  database: AtlasDatabase;
  store: AtlasStore;
  manager: AtlasManager;
  reader: AtlasReader | null;
  provider: EmbeddingProvider | null;
  providerNote: string;
  close(): void;
}

/**
 * Open the Atlas data foundation.
 *
 * Multiple processes may open the same database: readers use read
 * transactions, management writes are serialized with BEGIN IMMEDIATE, and
 * index jobs are claimed with a lease. Opening also recovers claims whose
 * lease already expired, which makes an interrupted job explicitly retryable.
 */
export function openAtlas(options: OpenAtlasOptions = {}): AtlasRuntime {
  const dbPath = resolveDatabasePath(options);
  const database = new AtlasDatabase({ dbPath });
  try {
    const store = new AtlasStore(database);
    // Recover only claims that are already past their lease. A live worker in
    // another process is never pre-empted.
    store.recoverExpiredClaims();

    let provider: EmbeddingProvider | null;
    let providerNote: string;
    if (options.provider !== undefined) {
      provider = options.provider;
      providerNote = provider ? 'provider injected by caller' : 'no provider supplied; indexing disabled';
    } else {
      const resolved = createEmbeddingFromEnvIfConfigured(options.env ?? process.env);
      provider = resolved.provider;
      providerNote = resolved.note;
    }
    if (provider) provider = new CachedEmbeddingProvider(provider, database);

    const manager = new AtlasManager(store, provider);
    const reader = provider ? new AtlasReader(store, provider) : null;
    return {
      database,
      store,
      manager,
      reader,
      provider,
      providerNote,
      close: () => database.close(),
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
