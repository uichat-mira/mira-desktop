import { AtlasError } from './errors.ts';
import { resolveDbPath } from './config.ts';
import { CachedEmbeddingProvider, createEmbeddingFromEnv, type EmbeddingProvider } from './embeddings.ts';
import { FtsLexicalIndex } from './lexical-fts.ts';
import { OramaLexicalIndex } from './lexical-orama.ts';
import { AtlasService } from './service.ts';
import { AtlasStore } from './store.ts';
import type { CandidateFilterTiming, VectorLayout } from './vector-index.ts';

export type LexicalEngine = 'orama' | 'fts5';

export interface AtlasRuntime {
  store: AtlasStore;
  provider: EmbeddingProvider;
  lexicalIndex: import('./lexical-fts.ts').LexicalIndex;
  service: AtlasService;
  engine: LexicalEngine;
  close(): void;
}

export interface RuntimeOptions {
  dbPath?: string;
  engine?: LexicalEngine;
  layout?: VectorLayout;
  candidateTiming?: CandidateFilterTiming;
  /** Inject a real or deterministic provider; defaults from environment. */
  provider?: EmbeddingProvider;
  /** Disable the Orama snapshot reload cache (useful for cold-start timing). */
  snapshot?: boolean;
}

export function resolveEngine(): LexicalEngine {
  const value = (process.env.ATLAS_POC_ENGINE ?? 'fts5').toLowerCase();
  if (value === 'fts5' || value === 'orama') return value;
  throw new Error(`unknown ATLAS_POC_ENGINE: ${value}`);
}

export function resolveLayout(): VectorLayout {
  const value = (process.env.ATLAS_POC_VECTOR_LAYOUT ?? 'shared').toLowerCase();
  if (value === 'shared' || value === 'per-collection') return value;
  throw new Error(`unknown ATLAS_POC_VECTOR_LAYOUT: ${value}`);
}

export function resolveCandidateTiming(): CandidateFilterTiming {
  const value = (process.env.ATLAS_POC_FILTER_TIMING ?? 'prefilter').toLowerCase();
  if (value === 'prefilter' || value === 'postfilter') return value;
  throw new Error(`unknown ATLAS_POC_FILTER_TIMING: ${value}`);
}

export function openRuntime(options: RuntimeOptions = {}): AtlasRuntime {
  const dbPath = options.dbPath ?? resolveDbPath();
  const engine = options.engine ?? resolveEngine();
  const layout = options.layout ?? resolveLayout();
  const candidateTiming = options.candidateTiming ?? resolveCandidateTiming();
  const store = new AtlasStore(dbPath);
  try {
    // A POC database owns one physical vector layout. Changing it needs a
    // separate benchmark database, not an apparently ready but empty table.
    store.db.prepare('INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)').run('vector_layout', layout);
    if (store.getMeta('vector_layout') !== layout) {
      throw new AtlasError('INDEX_FINGERPRINT_MISMATCH', 'vector layout differs from database; use a separate POC database');
    }
    const provider = new CachedEmbeddingProvider(options.provider ?? createEmbeddingFromEnv(), store);
    const snapshotPath = options.snapshot === false
      ? undefined
      : `${dbPath}.orama-index.json`;
    const lexicalIndex =
      engine === 'orama'
        ? new OramaLexicalIndex(store, { snapshotPath })
        : new FtsLexicalIndex(store);
    if (lexicalIndex instanceof OramaLexicalIndex) lexicalIndex.loadSnapshotIfFresh();
    const service = new AtlasService({
      store,
      provider,
      lexicalIndex,
      engine,
      layout,
      candidateTiming,
    });
    return {
      store,
      provider,
      lexicalIndex,
      service,
      engine,
      close: () => store.close(),
    };
  } catch (error) {
    store.close();
    throw error;
  }
}
