import { randomUUID } from 'node:crypto';
import type { AtlasStore } from './store.ts';
import { AtlasError } from './errors.ts';
import { checkBuild, type Build } from './index-build.ts';
import { ftsTableName, vectorTableName } from './tables.ts';
import type { EmbeddingDescriptor } from './embeddings.ts';

// Caller owns the write transaction, including the business receipt. Readers
// see a single BM25 corpus and a single vector space at every WAL snapshot.
export function publish(store: AtlasStore, build: Build, descriptor: EmbeddingDescriptor, strategy: string) {
  checkBuild(store, build);
  const database = store.database;
  const db = database.db;
  const saved = db.prepare('SELECT progress FROM index_builds WHERE request_id=?').get(build.requestId);
  if (build.position !== build.collections.length || saved?.progress !== JSON.stringify(build)) {
    throw new AtlasError('DATA_INTEGRITY', 'index staging incomplete');
  }
  const previous = database.getMeta('index_storage');
  const id = randomUUID();
  const storage = build.full ? id : previous;
  if (!storage) throw new AtlasError('DATA_INTEGRITY', 'missing active storage');
  const fts = ftsTableName(storage);
  const vec = vectorTableName(storage);
  const scope = JSON.stringify(build.collections);
  if (build.full) {
    db.exec(`
      CREATE VIRTUAL TABLE ${fts} USING fts5(chunk_id UNINDEXED, collection_id UNINDEXED, tokens, tokenize='unicode61');
      CREATE VIRTUAL TABLE ${vec} USING vec0(chunk_id TEXT PRIMARY KEY, collection_id TEXT partition key,
        embedding FLOAT[${descriptor.dimensions}]);
      DELETE FROM index_fts_rows;
      DELETE FROM chunks;
      DELETE FROM indexed_sources;
    `);
    if (previous) db.exec(`DROP TABLE ${ftsTableName(previous)}; DROP TABLE ${vectorTableName(previous)}`);
  } else {
    const filter = 'collection_id IN (SELECT value FROM json_each(?))';
    // collection_id is UNINDEXED in FTS5. Resolve rowids without reading
    // every other partition's token text during a small replacement.
    db.prepare(`DELETE FROM ${fts} WHERE rowid IN (SELECT id FROM index_fts_rows WHERE ${filter})`).run(scope);
    db.prepare(`DELETE FROM index_fts_rows WHERE ${filter}`).run(scope);
    const remove = db.prepare(`DELETE FROM ${vec} WHERE chunk_id=?`);
    for (const row of db.prepare(`SELECT id FROM chunks WHERE ${filter}`).iterate(scope)) remove.run(row.id);
    db.prepare(`DELETE FROM chunks WHERE ${filter}`).run(scope);
    db.prepare(`DELETE FROM indexed_sources WHERE ${filter}`).run(scope);
  }

  const timestamp = new Date().toISOString();
  db.prepare(`
    INSERT INTO index_generations(id,provider_id,model,dimensions,fingerprint,chunk_strategy,
      document_versions,corpus_version,status,created_at,activated_at)
    SELECT ?,?,?,?,?,?,json_group_object(id,content_version),?,'ready',?,? FROM index_sources
  `).run(id, descriptor.id, descriptor.model, descriptor.dimensions, descriptor.fingerprint,
    strategy, build.corpusVersion, timestamp, timestamp);
  db.prepare(`INSERT INTO indexed_sources SELECT *,? FROM index_sources
    WHERE collection_id IN (SELECT value FROM json_each(?))`).run(id, scope);
  const inserted = db.prepare(`
    INSERT INTO chunks
    SELECT ?,s.id,s.document_id,s.collection_id,s.document_version,s.ordinal,s.start_offset,s.end_offset,s.text,s.token_text
    FROM index_stage s JOIN indexed_sources d ON s.document_id=d.id AND s.collection_id=d.collection_id
      AND s.document_version=d.content_version AND d.generation_id=?
    WHERE s.request_id=?
  `).run(id, id, build.requestId);
  if (Number(inserted.changes) !== build.receipt.chunks) {
    throw new AtlasError('DATA_INTEGRITY', 'staged chunks disagree with source versions');
  }
  const base = Number(db.prepare('SELECT coalesce(max(id),0) AS n FROM index_fts_rows').get()!.n);
  db.prepare(`INSERT INTO index_fts_rows SELECT ?+rowid,collection_id FROM index_stage WHERE request_id=?`)
    .run(base, build.requestId);
  db.prepare(`INSERT INTO ${fts}(rowid,chunk_id,collection_id,tokens)
    SELECT ?+rowid,id,collection_id,token_text FROM index_stage WHERE request_id=?`).run(base, build.requestId);
  const insert = db.prepare(`INSERT INTO ${vec}(chunk_id,collection_id,embedding) VALUES (?,?,?)`);
  const vectors = db.prepare(`
    SELECT s.id,s.collection_id,e.vector FROM index_stage s
    JOIN embedding_cache e ON e.text_hash=s.text_hash AND e.fingerprint=? AND e.dimensions=?
    WHERE s.request_id=?
  `);
  let count = 0;
  for (const row of vectors.iterate(descriptor.fingerprint, descriptor.dimensions, build.requestId)) {
    insert.run(row.id, row.collection_id, row.vector);
    count++;
  }
  if (count !== build.receipt.chunks) throw new AtlasError('DATA_INTEGRITY', 'staged vectors incomplete');
  database.setMeta('index_storage', storage);
  database.setMeta('active_generation', id);
  // Retain only the small generation headers still referenced by live partitions.
  db.prepare(`DELETE FROM index_generations WHERE id<>? AND NOT EXISTS
    (SELECT 1 FROM indexed_sources WHERE generation_id=index_generations.id)`).run(id);
  db.prepare("UPDATE index_generations SET document_versions='{}' WHERE id<>? AND document_versions<>'{}'").run(id);
  return id;
}
