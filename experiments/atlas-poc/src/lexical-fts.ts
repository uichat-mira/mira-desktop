import type { AtlasStore } from './store.ts';
import { tokenize } from './tokenizer.ts';
import type { CandidateFilterTiming } from './vector-index.ts';

export interface LexicalHit {
  chunkId: string;
  score: number;
}

export interface LexicalQueryOptions {
  limit: number;
  timing?: CandidateFilterTiming;
}

export interface LexicalIndex {
  query(text: string, scopeCollectionIds: string[], options: LexicalQueryOptions): LexicalHit[];
  stats(): Record<string, number>;
}

function matchExpression(queryText: string): string | null {
  const tokens = tokenize(queryText);
  if (tokens.length === 0) return null;
  return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ');
}

/**
 * FTS5 lexical retrieval over the pre-tokenized `tokens` column.
 *
 * Scope handling:
 * - prefilter: collection_id IN (...) is part of the MATCH query, so the
 *   engine never ranks out-of-scope candidates;
 * - postfilter: rank a wider global set, then drop out-of-scope rows.
 * The service post-verifies active status either way; a disabled or deleted
 * row must never surface even if a stale FTS row exists.
 */
export class FtsLexicalIndex implements LexicalIndex {
  private readonly store: AtlasStore;
  private readonly queryCount = { value: 0 };

  constructor(store: AtlasStore) {
    this.store = store;
  }

  query(text: string, scopeCollectionIds: string[], options: LexicalQueryOptions): LexicalHit[] {
    if (scopeCollectionIds.length === 0 || options.limit <= 0) return [];
    const expression = matchExpression(text);
    if (!expression) return [];
    this.queryCount.value += 1;
    const timing = options.timing ?? 'prefilter';

    if (timing === 'postfilter') {
      const wide = Math.max(options.limit * 4, 100);
      const rows = this.store.db
        .prepare(
          `SELECT chunk_id, collection_id, bm25(fts_chunks) AS rank
           FROM fts_chunks WHERE tokens MATCH ? ORDER BY rank LIMIT ?`,
        )
        .all(expression, wide) as Array<{ chunk_id: string; collection_id: string; rank: number }>;
      const scope = new Set(scopeCollectionIds);
      return rows
        .filter((row) => scope.has(row.collection_id))
        .slice(0, options.limit)
        .map((row) => ({ chunkId: row.chunk_id, score: row.rank }));
    }

    const placeholders = scopeCollectionIds.map(() => '?').join(',');
    const rows = this.store.db
      .prepare(
        `SELECT chunk_id, bm25(fts_chunks) AS rank
         FROM fts_chunks
         WHERE tokens MATCH ? AND collection_id IN (${placeholders})
         ORDER BY rank LIMIT ?`,
      )
      .all(expression, ...scopeCollectionIds, options.limit) as Array<{
      chunk_id: string;
      rank: number;
    }>;
    return rows.map((row) => ({ chunkId: row.chunk_id, score: row.rank }));
  }

  stats(): Record<string, number> {
    return { lexicalQueries: this.queryCount.value };
  }
}
