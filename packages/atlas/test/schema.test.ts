import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ATLAS_APPLICATION_ID, ATLAS_SCHEMA_VERSION, AtlasDatabase } from '../src/db.ts';
import { freshDatabasePath } from './helpers.ts';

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
    assert.deepEqual(migrations.map((row) => Number(row.version)), [ATLAS_SCHEMA_VERSION]);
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
    assert.equal(Number(count.count), 1, 'reopening must not re-run an applied migration');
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
