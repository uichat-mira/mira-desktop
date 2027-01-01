import { setImmediate as yieldToHost } from 'node:timers/promises';
import type { AtlasStore, EmbeddingReceipt, IndexJob } from './store.ts';
import { chunkText } from './chunker.ts';
import { sha256Hex, type EmbeddingProvider } from './embeddings.ts';
import { AtlasError, failureDetail } from './errors.ts';
import { tokenizeForStorage } from '@ui-chat-mira/vector/tokenizer';

const PAGE = 16;
const BATCH = 64;

export interface Build {
  requestId: string;
  attempt: number;
  taskId: number;
  corpusVersion: number;
  full: boolean;
  collections: string[];
  position: number;
  document: string;
  ordinal: number;
  receipt: EmbeddingReceipt;
}

interface Source {
  id: string;
  content_version: number;
  content: string;
}

interface Part {
  source: Source;
  span: ReturnType<typeof chunkText>[number];
}

export function checkBuild(store: AtlasStore, build: Build) {
  const job = store.getJob(build.requestId);
  if (job?.status !== 'dispatched' || job.attempt !== build.attempt || job.nativeTaskId !== build.taskId) {
    throw new AtlasError('INDEX_REQUEST_SUPERSEDED', 'native index task lost ownership');
  }
  if (store.corpusVersion() !== build.corpusVersion) {
    throw new AtlasError('SOURCE_CHANGED', 'source changed during index build');
  }
}

function resume(store: AtlasStore, job: IndexJob, taskId: number): Build {
  return store.write(() => {
    const db = store.database.db;
    const saved = db.prepare('SELECT progress FROM index_builds WHERE request_id=?').get(job.id);
    if (saved) {
      const build: Build = JSON.parse(String(saved.progress));
      checkBuild(store, build);
      return build;
    }
    const active = db.prepare('SELECT fingerprint,chunk_strategy FROM index_generations WHERE id=?')
      .get(store.database.getMeta('active_generation') ?? null);
    const force = db.prepare('SELECT rebuild FROM index_requests WHERE id=?').get(job.id)?.rebuild === 1;
    const full = force || !active || active.fingerprint !== job.fingerprint || active.chunk_strategy !== job.chunkStrategy;
    // Both directions matter: removed sources and moves must retire their old partitions.
    const changed = full ? [] : db.prepare(`
      SELECT collection_id FROM (
        SELECT * FROM index_sources EXCEPT SELECT id,collection_id,content_version FROM indexed_sources
      ) UNION SELECT collection_id FROM (
        SELECT id,collection_id,content_version FROM indexed_sources EXCEPT SELECT * FROM index_sources
      ) ORDER BY collection_id
    `).all();
    const scope = full ? db.prepare('SELECT DISTINCT collection_id FROM index_sources ORDER BY collection_id').all() : changed;
    const build: Build = {
      requestId: job.id, attempt: job.attempt, taskId, corpusVersion: store.corpusVersion(),
      full, collections: scope.map(row => String(row.collection_id)), position: 0, document: '', ordinal: 0,
      receipt: { texts: 0, chunks: 0, providerRequests: 0, textsSent: 0, cacheHits: 0, embeddingMs: 0 },
    };
    checkBuild(store, build);
    db.prepare('INSERT INTO index_builds VALUES (?,?)').run(job.id, JSON.stringify(build));
    return build;
  });
}

// One checkpoint covers the staged rows and the next source cursor. Vectors
// already live in the fingerprint-addressed cache, never duplicate them here.
function checkpoint(store: AtlasStore, build: Build, parts: Part[]) {
  store.write(() => {
    checkBuild(store, build);
    const db = store.database.db;
    const insert = db.prepare('INSERT INTO index_stage VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    for (const { source, span } of parts) {
      if (source.content.slice(span.start, span.end) !== span.text) {
        throw new AtlasError('DATA_INTEGRITY', 'chunk offsets disagree with the source');
      }
      const id = `${source.id}#v${source.content_version}#c${span.ordinal}`;
      insert.run(build.requestId, id, source.id, build.collections[build.position], source.content_version,
        span.ordinal, span.start, span.end, span.text, tokenizeForStorage(span.text), sha256Hex(span.text));
    }
    db.prepare('UPDATE index_builds SET progress=? WHERE request_id=?').run(JSON.stringify(build), build.requestId);
  });
}

export async function prepareIndex(store: AtlasStore, provider: EmbeddingProvider, job: IndexJob, taskId: number, signal?: AbortSignal) {
  const build = resume(store, job, taskId);
  const receipt = build.receipt;
  const page = store.database.db.prepare(`
    SELECT id, content_version, content FROM documents
    WHERE status='active' AND collection_id=? AND id>=? AND (? > 0 OR id>?)
      AND EXISTS (SELECT 1 FROM collections WHERE id=? AND status='active')
    ORDER BY id LIMIT ?
  `);
  async function flush(parts: Part[]) {
    signal?.throwIfAborted();
    checkBuild(store, build);
    if (parts.length) {
      const before = { ...provider.stats };
      const start = performance.now();
      try {
        const vectors = await provider.embed(parts.map(part => part.span.text), signal);
        if (vectors.length !== parts.length || vectors.some(v => v.length !== provider.descriptor.dimensions)) {
          throw new AtlasError('EMBEDDING_FAILED', 'invalid embedding batch shape');
        }
      } catch (error) {
        signal?.throwIfAborted();
        throw error instanceof AtlasError ? error : new AtlasError('EMBEDDING_FAILED', failureDetail(error).message);
      }
      signal?.throwIfAborted();
      receipt.embeddingMs += performance.now() - start;
      receipt.texts += parts.length;
      receipt.chunks += parts.length;
      for (const key of ['providerRequests', 'textsSent', 'cacheHits'] as const) {
        receipt[key] += provider.stats[key] - before[key];
      }
    }
    checkpoint(store, build, parts);
    parts.length = 0;
  }
  while (build.position < build.collections.length) {
    // Cache hits and injected providers may never yield outside microtasks.
    await yieldToHost();
    signal?.throwIfAborted();
    checkBuild(store, build);
    const collection = build.collections[build.position];
    const rows = page.all(collection, build.document, build.ordinal, build.document, collection, PAGE) as unknown as Source[];
    const parts: Part[] = [];
    for (const source of rows) {
      const spans = chunkText(source.content);
      const offset = source.id === build.document ? build.ordinal : 0;
      build.document = source.id;
      for (const span of spans.slice(offset)) {
        parts.push({ source, span });
        build.ordinal = span.ordinal + 1;
        if (parts.length === BATCH) await flush(parts);
      }
      build.ordinal = 0;
    }
    if (parts.length) {
      await flush(parts);
      if (rows.length === PAGE) continue;
    }
    if (rows.length < PAGE) {
      build.position++;
      build.document = '';
    }
    checkpoint(store, build, []);
  }
  return build;
}
