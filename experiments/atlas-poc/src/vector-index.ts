import type { AtlasStore } from './store.ts';
import { vectorTableName } from './embeddings.ts';

export type VectorLayout = 'shared' | 'per-collection';
export type CandidateFilterTiming = 'prefilter' | 'postfilter';

export interface VectorHit {
  chunkId: string;
  distance: number;
}

function toBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

/**
 * sqlite-vec backed candidate retrieval.
 *
 * Two physical layouts are supported so ATLAS-01 can measure them:
 * - shared: one vec0 table for all collections, scoped with the partition-key
 *   filter or a post-filter over a wider KNN result;
 * - per-collection: one vec0 table per collection, queried and merged.
 */
export class VectorIndex {
  readonly layout: VectorLayout;
  private readonly store: AtlasStore;
  private readonly fingerprint: string;
  private readonly dimensions: number;

  constructor(store: AtlasStore, fingerprint: string, dimensions: number, layout: VectorLayout) {
    this.store = store;
    this.fingerprint = fingerprint;
    this.dimensions = dimensions;
    this.layout = layout;
  }

  tableFor(collectionId?: string): string {
    return vectorTableName(this.fingerprint, this.layout, collectionId);
  }

  ensureTables(collectionIds: string[]): void {
    if (this.layout === 'shared') {
      this.createTable(this.tableFor());
      return;
    }
    for (const collectionId of collectionIds) this.createTable(this.tableFor(collectionId));
  }

  private createTable(name: string): void {
    this.store.db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING vec0(
         chunk_id TEXT PRIMARY KEY,
         collection_id TEXT partition key,
         embedding FLOAT[${this.dimensions}]
       )`,
    );
  }

  upsert(chunkId: string, collectionId: string, vector: Float32Array): void {
    const table = this.tableFor(collectionId);
    this.createTable(table);
    this.store.db.prepare(`DELETE FROM ${table} WHERE chunk_id = ?`).run(chunkId);
    this.store.db
      .prepare(`INSERT INTO ${table}(chunk_id, collection_id, embedding) VALUES (?, ?, ?)`)
      .run(chunkId, collectionId, toBlob(vector));
  }

  remove(chunkId: string, collectionId: string): void {
    if (this.layout === 'shared') {
      this.store.db.prepare(`DELETE FROM ${this.tableFor()} WHERE chunk_id = ?`).run(chunkId);
      return;
    }
    const table = this.tableFor(collectionId);
    if (this.store.tableExists(table)) {
      this.store.db.prepare(`DELETE FROM ${table} WHERE chunk_id = ?`).run(chunkId);
    }
  }

  knn(
    queryVector: Float32Array,
    scopeCollectionIds: string[],
    limit: number,
    timing: CandidateFilterTiming = 'prefilter',
  ): VectorHit[] {
    if (scopeCollectionIds.length === 0 || limit <= 0) return [];
    if (timing === 'postfilter' || this.layout === 'per-collection') {
      return this.knnFanout(queryVector, scopeCollectionIds, limit, timing);
    }
    return this.knnPrefilter(queryVector, scopeCollectionIds, limit);
  }

  /** Candidate filtering before ranking: partition-key constrained KNN. */
  private knnPrefilter(queryVector: Float32Array, scopeCollectionIds: string[], limit: number): VectorHit[] {
    const table = this.tableFor();
    if (!this.store.tableExists(table)) return [];
    const hits: VectorHit[] = [];
    const statement = this.store.db.prepare(
      `SELECT chunk_id, distance FROM ${table}
       WHERE embedding MATCH ? AND k = ? AND collection_id = ?`,
    );
    for (const collectionId of scopeCollectionIds) {
      const rows = statement.all(toBlob(queryVector), limit, collectionId) as Array<{
        chunk_id: string;
        distance: number;
      }>;
      for (const row of rows) hits.push({ chunkId: row.chunk_id, distance: row.distance });
    }
    return this.merge(hits, limit);
  }

  /**
   * Candidate filtering after ranking: rank a wider global candidate set and
   * drop out-of-scope chunks. Used to measure how early scope filtering pays
   * off; the service always post-verifies accessibility regardless.
   */
  private knnFanout(
    queryVector: Float32Array,
    scopeCollectionIds: string[],
    limit: number,
    timing: CandidateFilterTiming,
  ): VectorHit[] {
    const scope = new Set(scopeCollectionIds);
    const hits: VectorHit[] = [];
    if (this.layout === 'per-collection') {
      for (const collectionId of scopeCollectionIds) {
        const table = this.tableFor(collectionId);
        if (!this.store.tableExists(table)) continue;
        const rows = this.store.db
          .prepare(`SELECT chunk_id, distance FROM ${table} WHERE embedding MATCH ? AND k = ?`)
          .all(toBlob(queryVector), limit) as Array<{ chunk_id: string; distance: number }>;
        for (const row of rows) hits.push({ chunkId: row.chunk_id, distance: row.distance });
      }
      return this.merge(hits, limit);
    }

    const table = this.tableFor();
    if (!this.store.tableExists(table)) return [];
    const wide = timing === 'postfilter' ? Math.max(limit * 4, 100) : limit;
    const rows = this.store.db
      .prepare(`SELECT chunk_id, collection_id, distance FROM ${table} WHERE embedding MATCH ? AND k = ?`)
      .all(toBlob(queryVector), wide) as Array<{
      chunk_id: string;
      collection_id: string;
      distance: number;
    }>;
    for (const row of rows) {
      if (scope.has(row.collection_id)) hits.push({ chunkId: row.chunk_id, distance: row.distance });
    }
    return this.merge(hits, limit);
  }

  private merge(hits: VectorHit[], limit: number): VectorHit[] {
    const best = new Map<string, VectorHit>();
    for (const hit of hits) {
      const existing = best.get(hit.chunkId);
      if (!existing || hit.distance < existing.distance) best.set(hit.chunkId, hit);
    }
    return [...best.values()]
      .sort((left, right) => left.distance - right.distance || left.chunkId.localeCompare(right.chunkId))
      .slice(0, limit);
  }
}
