import fs from 'node:fs';
import path from 'node:path';
import {
  create,
  insert,
  load,
  save,
  search,
  type RawData,
} from '@orama/orama';
import type { AtlasStore, ChunkRow } from './store.ts';
import { tokenize } from './tokenizer.ts';
import type { CandidateFilterTiming } from './vector-index.ts';
import type { LexicalHit, LexicalIndex, LexicalQueryOptions } from './lexical-fts.ts';

const schema = {
  text: 'string',
  collection_id: 'string',
  document_id: 'string',
} as const;

type OramaDatabase = ReturnType<typeof create>;

function customTokenizer(): {
  language: string;
  normalizationCache: Map<string, string>;
  tokenize: (raw: string) => string[];
} {
  return {
    language: 'atlas-cjk-bigram',
    normalizationCache: new Map(),
    tokenize: (raw: string) => tokenize(raw),
  };
}

function buildIndex(chunks: ChunkRow[]): OramaDatabase {
  const db = create({ schema, components: { tokenizer: customTokenizer() } });
  for (const chunk of chunks) {
    insert(db, {
      id: chunk.id,
      text: chunk.text,
      collection_id: chunk.collection_id,
      document_id: chunk.document_id,
    });
  }
  return db;
}

export interface OramaSnapshot {
  version: number;
  databaseId: string;
  data: RawData;
}

/**
 * Orama lexical index with corpus-version awareness.
 *
 * Orama is an in-process index, not a SQLite transaction participant. To keep
 * multiple MCP clients consistent with one shared database, every query
 * compares the SQLite corpus_version. A mismatch rebuilds the index from the
 * committed SQLite rows; a stale snapshot is never treated as current. An
 * optional snapshot is only a reload cache and is validated against the same
 * version before use.
 */
export class OramaLexicalIndex implements LexicalIndex {
  private readonly store: AtlasStore;
  private readonly snapshotPath: string | null;
  private db: OramaDatabase | null = null;
  private loadedVersion = -1;
  private readonly counters = {
    rebuilds: 0,
    rebuildMs: 0,
    queries: 0,
    staleReloads: 0,
    snapshotLoads: 0,
  };

  constructor(store: AtlasStore, options: { snapshotPath?: string } = {}) {
    this.store = store;
    this.snapshotPath = options.snapshotPath ?? null;
  }

  private currentVersion(): number {
    return this.store.corpusVersion();
  }

  private ensureFresh(): OramaDatabase {
    const version = this.currentVersion();
    if (this.db && version === this.loadedVersion) return this.db;

    if (this.db && version !== this.loadedVersion) this.counters.staleReloads += 1;
    const started = performance.now();
    const chunks = this.store.allChunks();
    this.db = buildIndex(chunks);
    this.loadedVersion = version;
    this.counters.rebuilds += 1;
    this.counters.rebuildMs += performance.now() - started;
    this.persistSnapshot(version);
    return this.db;
  }

  private persistSnapshot(version: number): void {
    if (!this.snapshotPath || !this.db) return;
    try {
      fs.mkdirSync(path.dirname(this.snapshotPath), { recursive: true });
      const payload: OramaSnapshot = { version, databaseId: this.store.getMeta('database_id')!, data: save(this.db) };
      const temporary = `${this.snapshotPath}.${process.pid}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(payload));
      fs.renameSync(temporary, this.snapshotPath);
    } catch {
      // Snapshot persistence is a reload optimization; SQLite remains the
      // source of truth and a failed snapshot must not fail retrieval.
    }
  }

  /** Explicitly reuse a snapshot only when its version matches SQLite. */
  loadSnapshotIfFresh(): boolean {
    if (!this.snapshotPath || !fs.existsSync(this.snapshotPath)) return false;
    try {
      const payload = JSON.parse(fs.readFileSync(this.snapshotPath, 'utf8')) as OramaSnapshot;
      if (payload.version !== this.currentVersion() || payload.databaseId !== this.store.getMeta('database_id')) return false;
      const db = create({ schema, components: { tokenizer: customTokenizer() } });
      load(db, payload.data);
      this.db = db;
      this.loadedVersion = payload.version;
      this.counters.snapshotLoads += 1;
      return true;
    } catch {
      return false;
    }
  }

  query(text: string, scopeCollectionIds: string[], options: LexicalQueryOptions): LexicalHit[] {
    if (scopeCollectionIds.length === 0 || options.limit <= 0) return [];
    if (tokenize(text).length === 0) return [];
    const db = this.ensureFresh();
    this.counters.queries += 1;
    const timing: CandidateFilterTiming = options.timing ?? 'prefilter';
    const limit = timing === 'postfilter' ? Math.max(options.limit * 4, 100) : options.limit;
    const params: Record<string, unknown> = {
      term: text,
      properties: ['text'],
      limit,
      tolerance: 0,
    };
    if (timing === 'prefilter') {
      // Orama's Radix string filter accepts the scope values directly; an
      // `{ in: [...] }` operator is only valid for enum/flat indexes.
      params.where = { collection_id: scopeCollectionIds };
    }
    const result = search(db, params as Parameters<typeof search>[1]) as {
      hits: Array<{ id: string; score: number; document: { collection_id: string } }>;
    };
    const scope = new Set(scopeCollectionIds);
    return result.hits
      .filter((hit) => (timing === 'postfilter' ? scope.has(hit.document.collection_id) : true))
      .slice(0, options.limit)
      .map((hit) => ({ chunkId: hit.id, score: hit.score }));
  }

  stats(): Record<string, number> {
    return { ...this.counters };
  }
}
