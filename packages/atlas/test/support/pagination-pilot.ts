import { performance } from 'node:perf_hooks';
import { openTestAtlas } from '../helpers.ts';

const COUNT = 100_000;
const PAGES = 100;
const TIMESTAMP = '2026-12-01T00:00:00.000Z';

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1);
  return sorted[index];
}

const { runtime, dbPath } = openTestAtlas('pagination-pilot');
try {
  const collections = [
    runtime.manager.createCollection({ id: 'pilot-a', name: 'Pilot A' }),
    runtime.manager.createCollection({ id: 'pilot-b', name: 'Pilot B' }),
  ];
  const insert = runtime.database.db.prepare(
    `INSERT INTO documents(id, collection_id, title, source_path, origin, media_type, content, normalized_text,
       content_hash, content_version, status, created_at, updated_at)
     VALUES (?, ?, ?, '', 'create', 'text/plain', ?, ?, ?, 1, 'active', ?, ?)`,
  );
  const seedStart = performance.now();
  runtime.store.write(() => {
    for (const [collectionIndex, collection] of collections.entries()) {
      const prefix = collectionIndex === 0 ? 'a' : 'b';
      for (let index = 0; index < COUNT; index += 1) {
        const id = `${prefix}-${String(index).padStart(6, '0')}`;
        const content = `synthetic pilot body ${id}`;
        insert.run(
          id,
          collection.id,
          `Pilot ${prefix.toUpperCase()} document ${index}`,
          content,
          content,
          `hash-${id}`,
          TIMESTAMP,
          TIMESTAMP,
        );
      }
    }
  });
  const seedMs = performance.now() - seedStart;

  const plan = runtime.database.db
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT d.id, d.collection_id, d.title, d.source_path, d.origin, d.media_type,
              d.content_version, d.status, d.created_at, d.updated_at, c.status AS collection_status
       FROM documents d
       LEFT JOIN collections c ON c.id = d.collection_id
       WHERE d.collection_id = ? AND d.status != 'deleted'
         AND (d.updated_at < ? OR (d.updated_at = ? AND d.id < ?))
       ORDER BY d.updated_at DESC, d.id DESC
       LIMIT ?`,
    )
    .all('pilot-a', TIMESTAMP, TIMESTAMP, 'a-000000', 51) as Array<{ detail: string }>;

  const queryStatements: string[] = [];
  const raw = runtime.database.db;
  const originalPrepare = raw.prepare.bind(raw);
  (raw as unknown as { prepare: typeof raw.prepare }).prepare = ((sql: string) => {
    queryStatements.push(sql);
    return originalPrepare(sql);
  }) as typeof raw.prepare;
  let firstPageMs = 0;
  let firstPageBytes = 0;
  const latencies: number[] = [];
  const responseBytes: number[] = [];
  let totalBytes = 0;
  let totalItems = 0;
  const seenPerCollection: Record<string, Set<string>> = {};
  try {
    for (const collection of collections) {
      const seen = new Set<string>();
      seenPerCollection[collection.id] = seen;
      let cursor: string | undefined;
      for (let pageIndex = 0; pageIndex < PAGES; pageIndex += 1) {
        const started = performance.now();
        const page = runtime.manager.listDocumentSummaries({
          collectionId: collection.id,
          limit: 50,
          cursor,
        });
        const elapsed = performance.now() - started;
        const bytes = Buffer.byteLength(
          JSON.stringify({ success: true, data: page, timestamp: new Date().toISOString() }),
          'utf8',
        );
        latencies.push(elapsed);
        responseBytes.push(bytes);
        totalBytes += bytes;
        totalItems += page.items.length;
        for (const item of page.items) {
          if (seen.has(item.id)) throw new Error(`duplicate document ${item.id}`);
          seen.add(item.id);
        }
        if (collection.id === 'pilot-a' && pageIndex === 0) {
          firstPageMs = elapsed;
          firstPageBytes = bytes;
        }
        if (!page.nextCursor) throw new Error(`unexpected end before page ${PAGES}`);
        cursor = page.nextCursor;
      }
    }
  } finally {
    (raw as unknown as { prepare: typeof raw.prepare }).prepare = originalPrepare as typeof raw.prepare;
  }
  const newPathQueryStatements = queryStatements.length;

  const oldStart = performance.now();
  const oldDocuments = runtime.store.listDocuments({ collectionId: collections[0].id });
  const oldSummary = oldDocuments.map((document) => ({
    id: document.id,
    collectionId: document.collectionId,
    title: document.title,
    sourcePath: document.sourcePath,
    origin: document.origin,
    mediaType: document.mediaType,
    contentVersion: document.contentVersion,
    status: document.status,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    indexStatus: runtime.store.documentIndexStatus(document),
  }));
  const oldElapsedMs = performance.now() - oldStart;
  const oldBytes = Buffer.byteLength(
    JSON.stringify({ success: true, data: oldSummary, timestamp: new Date().toISOString() }),
    'utf8',
  );

  const report = {
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      sqlite: runtime.database.sqliteVersion(),
      dbPath,
    },
    dataset: { collections: 2, documentsPerCollection: COUNT, totalDocuments: COUNT * 2, seedMs },
    queryPlan: plan.map((row) => row.detail),
    queryCount: {
      pagesMeasured: PAGES * 2,
      preparedStatementsForAllPages: newPathQueryStatements,
      preparedStatementsPerPage: newPathQueryStatements / (PAGES * 2),
    },
    newPath: {
      pageSize: 50,
      pages: PAGES * 2,
      totalItems,
      firstPageMs,
      firstPageBytes,
      p50Ms: percentile(latencies, 0.5),
      p95Ms: percentile(latencies, 0.95),
      maxMs: Math.max(...latencies),
      totalBytes,
      averageBytes: totalBytes / latencies.length,
      minBytes: Math.min(...responseBytes),
      maxBytes: Math.max(...responseBytes),
      duplicates: 0,
      uniqueDocsPagesTraversed: Object.values(seenPerCollection).reduce((sum, set) => sum + set.size, 0),
    },
    legacyPath: {
      documents: oldDocuments.length,
      elapsedMs: oldElapsedMs,
      responseBytes: oldBytes,
      responseMiB: oldBytes / (1024 * 1024),
    },
    responseFieldsExample: Object.keys(runtime.manager.listDocumentSummaries({ collectionId: collections[0].id, limit: 1 })),
    responseItemFields: Object.keys(runtime.manager.listDocumentSummaries({ collectionId: collections[0].id, limit: 1 }).items[0]),
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} finally {
  runtime.close();
}
