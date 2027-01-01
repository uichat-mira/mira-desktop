import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openAtlas } from '../../src/runtime.ts';
import { testArtifactRoot } from '../helpers.ts';
import { DeterministicTestProvider } from './providers.ts';

// Only accepts a stopped, checkpointed test fixture. All writes go to a fresh copy.
const [fixture, collectionId] = process.argv.slice(2);
if (!fixture || !collectionId) throw new Error('expected offline fixture path and collection id');
if (fs.existsSync(fixture + '-wal') || fs.existsSync(fixture + '-journal')) {
  throw new Error('close and checkpoint the fixture before copying');
}
fs.mkdirSync(testArtifactRoot, { recursive: true });
const dir = fs.mkdtempSync(path.join(testArtifactRoot, 'collection-pilot-'));
const dbPath = path.join(dir, 'atlas.sqlite');
fs.copyFileSync(fixture, dbPath, fs.constants.COPYFILE_FICLONE);
const provider = new DeterministicTestProvider(32, 'controlled-scale', 'sha256');
provider.embed = async texts => {
  provider.stats.providerRequests++;
  provider.stats.textsSent += texts.length;
  return texts.map(text => Float32Array.from(createHash('sha256').update(text).digest(), n => n / 255));
};
const runtime = openAtlas({ dbPath, provider });
const db = runtime.database.db;
const original = runtime.store.commitGeneration.bind(runtime.store);
runtime.store.commitGeneration = (...args) => {
  const start = performance.now();
  const result = original(...args);
  console.log({ publicationMs: performance.now() - start });
  return result;
};

function digest() {
  const hash = createHash('sha256');
  for (const row of db.prepare('SELECT id,content_hash,content_version FROM documents ORDER BY id').iterate()) {
    hash.update(JSON.stringify(row));
  }
  return hash.digest('hex');
}

async function run() {
  const start = performance.now();
  const result = await runtime.manager.runNextJob();
  assert.ok(result);
  console.log({ ms: performance.now() - start, job: result.job.id, generation: result.generation.id,
    chunks: runtime.store.countChunks(result.generation.id), receipt: result.embedding, maxRSS: process.resourceUsage().maxRSS });
  return result.generation.id;
}

try {
  const source = db.prepare(`SELECT id,content FROM documents WHERE collection_id=? AND status='active'
    ORDER BY id LIMIT 1`).get(collectionId);
  assert.ok(source);
  const before = digest();
  console.log({ dbPath, before });
  runtime.manager.requestIndex();
  const full = await run();
  assert.equal(digest(), before);
  const probe = 'DSK048probe';
  runtime.manager.editDocument(String(source.id), {content: probe + '\n\n' + source.content});
  const next = await run();
  const groups = db.prepare('SELECT collection_id,generation_id,count(*) AS n FROM indexed_sources GROUP BY 1,2').all();
  console.log(groups);
  assert.ok(groups.length >= 2);
  for (const group of groups) assert.equal(group.generation_id, group.collection_id === collectionId ? next : full);
  const start = performance.now();
  const search = await runtime.reader.search({ query: probe, limit: 5 });
  assert.ok(search.results.some(hit => hit.documentId === source.id));
  console.log({ searchMs: performance.now() - start });
  assert.equal(runtime.store.integrityCheck(), 'ok');
} finally {
  runtime.close();
}
