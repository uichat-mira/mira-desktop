import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ATLAS_APPLICATION_ID, ATLAS_SCHEMA_VERSION, AtlasDatabase } from '../src/db.ts';
import { freshDatabasePath } from './helpers.ts';
import { openAtlas } from '../src/runtime.ts';
import { DeterministicTestProvider } from './support/providers.ts';
import { CHUNK_STRATEGY } from '../src/config.ts';

test('fresh database initializes a versioned, identifiable schema and reopens unchanged', () => {
  const dbPath = freshDatabasePath('schema-fresh');
  const first = new AtlasDatabase({ dbPath });
  const firstId = first.databaseId();
  try {
    assert.equal(first.schemaVersion(), ATLAS_SCHEMA_VERSION);
    assert.equal(first.integrityCheck(), 'ok');
    assert.match(first.sqliteVersion(), /^\d+\.\d+/);
    const migrations = first.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
      version: number;
    }>;
    assert.deepEqual(migrations.map((row) => Number(row.version)), [1,2,3,4,ATLAS_SCHEMA_VERSION]);
    const pragmaId = first.db.prepare('PRAGMA application_id').get() as { application_id: number };
    assert.equal(Number(pragmaId.application_id), ATLAS_APPLICATION_ID);
  } finally {
    first.close();
  }

  const second = new AtlasDatabase({ dbPath });
  try {
    assert.equal(second.databaseId(), firstId);
    assert.equal(second.schemaVersion(), ATLAS_SCHEMA_VERSION);
    const count = second.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as { count: number };
    assert.equal(Number(count.count), ATLAS_SCHEMA_VERSION, 'reopening must not re-run an applied migration');
  } finally {
    second.close();
  }
});

test('a newer schema version is rejected instead of mutated', () => {
  const dbPath = freshDatabasePath('schema-newer');
  const database = new AtlasDatabase({ dbPath });
  database.close();
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA user_version = 99');
  raw.close();
  assert.throws(() => new AtlasDatabase({ dbPath }), { code: 'UNSUPPORTED_SCHEMA_VERSION' });
});

test('an unversioned foreign database is rejected instead of adopted', () => {
  const dbPath = freshDatabasePath('schema-foreign');
  fs.mkdirSync(dbPath.replace(/\/atlas\.sqlite$/, ''), { recursive: true });
  const raw = new DatabaseSync(dbPath);
  raw.exec('CREATE TABLE unrelated(key TEXT PRIMARY KEY)');
  raw.close();
  assert.throws(() => new AtlasDatabase({ dbPath }), { code: 'UNSUPPORTED_SCHEMA_VERSION' });
});

test('a database with a foreign application id is rejected', () => {
  const dbPath = freshDatabasePath('schema-identity');
  const database = new AtlasDatabase({ dbPath });
  database.close();
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA application_id = 12345');
  raw.close();
  assert.throws(() => new AtlasDatabase({ dbPath }), { code: 'DATABASE_IDENTITY_MISMATCH' });
});

test('two independent databases keep distinct identities', () => {
  const first = new AtlasDatabase({ dbPath: freshDatabasePath('schema-id-a') });
  const second = new AtlasDatabase({ dbPath: freshDatabasePath('schema-id-b') });
  try {
    assert.notEqual(first.databaseId(), second.databaseId());
  } finally {
    first.close();
    second.close();
  }
});


test('v1 candidate migrates original assets and requests without retaining a lease scheduler',async()=>{
  const dbPath=freshDatabasePath('schema-v1-to-v2');
  const provider=new DeterministicTestProvider(256);
  const raw=new DatabaseSync(dbPath);
  const time=new Date().toISOString();
  try {
    raw.exec(fs.readFileSync(new URL('./support/schema-v1.sql',import.meta.url),'utf8'));
    raw.exec('PRAGMA application_id = '+ATLAS_APPLICATION_ID+'; PRAGMA user_version=1;');
    const meta=raw.prepare('INSERT INTO meta(key,value) VALUES (?,?)');
    meta.run('database_id','v1-migration-fixture');
    meta.run('corpus_version','1');
    meta.run('created_at',time);
    meta.run('schema_applied_at',time);
    meta.run('index_target',JSON.stringify({descriptor:provider.descriptor,chunkStrategy:CHUNK_STRATEGY.id}));
    raw.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(1,?)').run(time);
    raw.prepare("INSERT INTO collections(id,name,status,created_at,updated_at) VALUES('c','Old collection','active',?,?)").run(time,time);
    raw.prepare(`INSERT INTO documents(id,collection_id,title,media_type,content,normalized_text,content_hash,content_version,status,created_at,updated_at)
      VALUES('d','c','Old document','text/plain','Existing synthetic knowledge','Existing synthetic knowledge','fixture',1,'active',?,?)`).run(time,time);
    raw.prepare(`INSERT INTO document_versions(document_id,version,content,normalized_text,content_hash,source_path,media_type,created_at)
      VALUES('d',1,'Existing synthetic knowledge','Existing synthetic knowledge','fixture','','text/plain',?)`).run(time);
    const insert=raw.prepare(`INSERT INTO index_jobs(id,fingerprint,provider_id,model,dimensions,chunk_strategy,status,created_at,claimed_by,claim_expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`);
    const {fingerprint,id,model,dimensions}=provider.descriptor;
    insert.run('interrupted',fingerprint,id,model,dimensions,CHUNK_STRATEGY.id,'running',time,'legacy-worker',time);
    insert.run('pending',fingerprint,id,model,dimensions,CHUNK_STRATEGY.id,'queued',time,null,null);
  }finally{raw.close()}
  const r=openAtlas({dbPath,provider});
  try{
    assert.equal(r.database.schemaVersion(),ATLAS_SCHEMA_VERSION);
    assert.equal(r.database.databaseId(),'v1-migration-fixture');
    assert.equal(r.reader.read({documentId:'d'}).content,'Existing synthetic knowledge');
    assert.equal(r.manager.documentVersions('d').length,1);
    assert.equal(r.store.getDocument('d')?.origin,'unknown');
    assert.equal(r.manager.documentVersions('d')[0].origin,'unknown');
    assert.equal(r.store.getJob('interrupted')?.failureCode,'INTERRUPTED');
    assert.equal(r.store.getJob('pending')?.status,'queued');
    assert.equal((r.database.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='index_jobs'").get() as {n:number}).n,0);
    const run=await r.manager.runNextJob();
    assert.equal(run?.job.id,'pending');
    assert.equal(run?.nativeTask.outcome,'completed');
    assert.ok((await r.reader.search({query:'Existing synthetic knowledge'})).results.some(x=>x.documentId==='d'));
    assert.equal(r.store.integrityCheck(),'ok');
  }finally{r.close()}
});


test('v2 migration preserves database identity, source versions and active index', async () => {
  const dbPath = freshDatabasePath('schema-v2-origin');
  const provider = new DeterministicTestProvider();
  const before = openAtlas({dbPath, provider});
  before.manager.createCollection({id:'c', name:'Legacy'});
  before.manager.importDocument({id:'d', collectionId:'c', title:'Legacy', sourcePath:'legacy.md', mediaType:'text/markdown', content:'Legacy searchable source'});
  await before.manager.runNextJob();
  const identity = before.database.databaseId();
  const generation = before.store.getActiveGeneration()?.id;
  before.close();
  const raw = new DatabaseSync(dbPath);
  try {
    removeV5(raw);
    raw.exec('ALTER TABLE documents DROP COLUMN origin; ALTER TABLE document_versions DROP COLUMN origin; DROP INDEX documents_page_live_idx; DROP INDEX documents_page_all_idx; DROP INDEX documents_collection_page_all_idx; DELETE FROM schema_migrations WHERE version >= 3; PRAGMA user_version=2;');
  } finally { raw.close(); }
  const after = openAtlas({dbPath,provider});
  try {
    assert.equal(after.database.databaseId(),identity);
    assert.equal(after.store.getActiveGeneration()?.id,generation);
    assert.equal(after.store.getDocument('d')?.origin,'unknown');
    assert.equal(after.manager.documentVersions('d')[0].origin,'unknown');
    assert.equal(after.reader.read({documentId:'d'}).content,'Legacy searchable source');
    assert.ok((await after.reader.search({query:'Legacy searchable source'})).results.some(x=>x.documentId==='d'));
  } finally {after.close();}
});

function removeV5(db: DatabaseSync) {
  db.exec(`
    DROP TRIGGER index_build_cleanup;
    DROP TABLE index_fts_rows;
    DROP TABLE index_stage;
    DROP TABLE index_builds;
    DROP TABLE indexed_sources;
    DROP VIEW index_sources;
    DROP INDEX chunks_live_id;
    DROP INDEX chunks_live_collection;
    DROP INDEX documents_index_scan;
    ALTER TABLE index_requests DROP COLUMN rebuild;
    DELETE FROM meta WHERE key='index_storage';
    DELETE FROM schema_migrations WHERE version=5;
    PRAGMA user_version=4;
  `);
}

test('v4 migration rolls back interrupted DDL and adopts existing search tables on retry', async () => {
  const dbPath = freshDatabasePath('migration-v4-retry');
  const provider = new DeterministicTestProvider();
  const r = openAtlas({dbPath,provider});
  r.manager.createCollection({id:'c',name:'Legacy'});
  r.manager.importDocument({id:'d',collectionId:'c',title:'old',mediaType:'text/plain',content:'legacy probe'});
  await r.manager.runNextJob();
  const id = r.store.getActiveGeneration()!.id;
  const hash = r.store.getDocument('d')!.contentHash;
  const original = r.database.databaseId();
  r.close();
  const raw = new DatabaseSync(dbPath);
  removeV5(raw);
  raw.exec('CREATE TABLE index_stage (collision TEXT)');
  raw.close();
  assert.throws(() => openAtlas({dbPath,provider}), /index_stage already exists/);
  const recovery = new DatabaseSync(dbPath);
  try {
    assert.equal(recovery.prepare('PRAGMA user_version').get()?.user_version,4);
    assert.equal(recovery.prepare("SELECT name FROM sqlite_master WHERE name='indexed_sources'").get(),undefined);
    recovery.exec('DROP TABLE index_stage');
  } finally { recovery.close(); }
  const after = openAtlas({dbPath,provider});
  try {
    assert.equal(after.database.databaseId(),original);
    assert.equal(after.database.getMeta('index_storage'),id);
    assert.equal(after.store.getDocument('d')?.contentHash,hash);
    assert.equal(after.database.db.prepare("SELECT generation_id FROM indexed_sources WHERE id='d'").get()?.generation_id,id);
    assert.ok((await after.reader.search({query:'legacy probe'})).results.some(x=>x.documentId==='d'));
    after.manager.editDocument('d',{content:'updated searchable probe'});
    assert.equal((await after.manager.runNextJob())!.generation.documentVersions.d,2);
    assert.equal(after.store.integrityCheck(),'ok');
  } finally { after.close(); }
});
