#!/usr/bin/env node
/**
 * Test-only crash writer.
 *
 * Opens the shared database, starts an immediate write transaction, inserts a
 * document row, then kills its own process before COMMIT. The stability test
 * verifies SQLite rolled the partial write back and the database still passes
 * integrity_check.
 */
import { sha256Hex } from '../../src/embeddings.ts';
import { openRuntime } from '../../src/runtime.ts';

const dbPath = process.env.ATLAS_POC_DB;
if (!dbPath) throw new Error('ATLAS_POC_DB is required');
const runtime = openRuntime({ dbPath, engine: 'fts5', snapshot: false });
runtime.store.db.exec('BEGIN IMMEDIATE');
runtime.store.upsertDocument({
  id: 'crash-partial-doc',
  collectionId: 'zh-ops',
  title: 'crash partial document',
  content: 'this row must never become visible',
  contentHash: sha256Hex('this row must never become visible'),
});
runtime.store.db
  .prepare(
    `INSERT INTO chunks(id, document_id, collection_id, ordinal, start_offset, end_offset, text, token_text)
     VALUES ('crash-partial-chunk', 'crash-partial-doc', 'zh-ops', 0, 0, 10, 'crash data', 'crash data')`,
  )
  .run();
process.kill(process.pid, 'SIGKILL');
