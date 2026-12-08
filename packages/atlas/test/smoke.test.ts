import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { AtlasDatabase } from '../src/db.ts';
import { runRuntimeSmoke } from '../src/smoke.ts';
import { freshDatabasePath } from './helpers.ts';

const execFileAsync = promisify(execFile);
const cliPath = path.resolve(import.meta.dirname, '../src/cli.ts');

test('runtime smoke proves FTS5, sqlite-vec and reopen against real SQLite', () => {
  const dbPath = freshDatabasePath('smoke-runtime');
  const report = runRuntimeSmoke({ dbPath });
  assert.equal(report.ok, true);
  assert.equal(report.fts5.loaded, true);
  assert.equal(report.fts5.matchedChunkId, 'smoke-chunk');
  assert.equal(report.sqliteVec.loaded, true);
  assert.equal(report.sqliteVec.nearestChunkId, 'smoke-chunk');
  assert.equal(report.reopen.fts5Matched, true);
  assert.equal(report.reopen.vectorMatched, true);
  assert.equal(report.reopen.integrity, 'ok');
  assert.match(report.sqliteVersion, /^\d+\.\d+/);

  const rerun = runRuntimeSmoke({ dbPath });
  assert.equal(rerun.ok, true, 'smoke database is reset deterministically between runs');
});

test('smoke refuses to erase a database that is not a smoke target', () => {
  const dbPath = freshDatabasePath('smoke-refuse');
  const database = new AtlasDatabase({ dbPath });
  try {
    database.db
      .prepare('CREATE TABLE business_data(id TEXT PRIMARY KEY)')
      .run();
  } finally {
    database.close();
  }
  assert.throws(() => runRuntimeSmoke({ dbPath }), { code: 'CONFLICT' });
  const reopened = new AtlasDatabase({ dbPath });
  try {
    assert.ok(reopened.db.prepare("SELECT name FROM sqlite_master WHERE name = 'business_data'").get());
  } finally {
    reopened.close();
  }
});

test('CLI init creates a versioned database that reopens with the same identity', async () => {
  const dbPath = freshDatabasePath('smoke-cli-init');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('ATLAS_')),
  ) as NodeJS.ProcessEnv;
  const first = await execFileAsync(process.execPath, [cliPath, 'init', '--db', dbPath], {
    env,
    cwd: path.dirname(cliPath),
  });
  const parsed = JSON.parse(first.stdout) as {
    ok: boolean;
    database: { path: string; databaseId: string; schemaVersion: number; sqliteVersion: string; integrity: string };
  };
  assert.equal(parsed.ok, true);
  assert.equal(parsed.database.path, dbPath);
  assert.equal(parsed.database.schemaVersion, 2);
  assert.equal(parsed.database.integrity, 'ok');

  const database = new AtlasDatabase({ dbPath });
  try {
    assert.equal(database.databaseId(), parsed.database.databaseId);
  } finally {
    database.close();
  }

  const second = await execFileAsync(process.execPath, [cliPath, 'init', '--db', dbPath], {
    env,
    cwd: path.dirname(cliPath),
  });
  const reparsed = JSON.parse(second.stdout) as { database: { databaseId: string; schemaVersion: number } };
  assert.equal(reparsed.database.databaseId, parsed.database.databaseId);
  assert.equal(reparsed.database.schemaVersion, 2);
});

test('CLI smoke command exits successfully on a real database', async () => {
  const dbPath = freshDatabasePath('smoke-cli');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('ATLAS_')),
  ) as NodeJS.ProcessEnv;
  const result = await execFileAsync(process.execPath, [cliPath, 'smoke', '--db', dbPath], {
    env,
    cwd: path.dirname(cliPath),
  });
  const report = JSON.parse(result.stdout) as { ok: boolean; reopen: { integrity: string } };
  assert.equal(report.ok, true);
  assert.equal(report.reopen.integrity, 'ok');
});
