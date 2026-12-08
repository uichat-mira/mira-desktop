#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { resolveDbPath } from '../config.ts';
import { loadCorpus, seedCorpus } from '../fixtures.ts';
import { openRuntime } from '../runtime.ts';

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith('--')) continue;
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

function resetDatabase(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
  fs.rmSync(path.join(path.dirname(dbPath), 'orama-index.json'), { force: true });
}

const [command, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);
if (typeof flags.db === 'string') process.env.ATLAS_POC_DB = flags.db;
if (typeof flags.engine === 'string') process.env.ATLAS_POC_ENGINE = flags.engine;
const dbPath = resolveDbPath();

if (!command) {
  console.error(
    'usage: admin.ts <seed|import|disable-doc|enable-doc|disable-collection|stats> [--db path] [flags]',
  );
  process.exit(2);
}

if (command === 'seed' && flags.reset) resetDatabase(dbPath);

const runtime = openRuntime({ dbPath });

try {
  if (command === 'seed') {
    const corpus = loadCorpus(typeof flags.corpus === 'string' ? flags.corpus : undefined);
    const result = await seedCorpus(runtime.service, corpus);
    console.log(
      JSON.stringify(
        {
          command: 'seed',
          db: dbPath,
          engine: runtime.engine,
          provider: runtime.provider.descriptor,
          ...result,
        },
        null,
        2,
      ),
    );
  } else if (command === 'import') {
    const file = flags.file;
    const collection = flags.collection;
    const id = flags.id;
    const title = flags.title;
    if (typeof file !== 'string' || typeof collection !== 'string' || typeof id !== 'string') {
      throw new Error('--file, --collection and --id are required');
    }
    const result = await runtime.service.importDocuments([
      {
        id,
        collectionId: collection,
        title: typeof title === 'string' ? title : id,
        sourcePath: file,
        content: fs.readFileSync(file, 'utf8'),
      },
    ]);
    console.log(JSON.stringify({ command: 'import', documentId: id, ...result }, null, 2));
  } else if (command === 'disable-doc' || command === 'enable-doc') {
    if (typeof flags.id !== 'string') throw new Error('--id is required');
    runtime.store.setDocumentStatus(flags.id, command === 'disable-doc' ? 'disabled' : 'active');
    console.log(JSON.stringify({ command, documentId: flags.id }));
  } else if (command === 'disable-collection') {
    if (typeof flags.id !== 'string') throw new Error('--id is required');
    runtime.store.setCollectionStatus(flags.id, 'disabled');
    console.log(JSON.stringify({ command, collectionId: flags.id }));
  } else if (command === 'stats') {
    const counts = runtime.store.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM collections) AS collections,
           (SELECT COUNT(*) FROM documents) AS documents,
           (SELECT COUNT(*) FROM chunks) AS chunks,
           (SELECT COUNT(*) FROM embedding_cache) AS cached_vectors`,
      )
      .get() as Record<string, number>;
    console.log(
      JSON.stringify(
        {
          command: 'stats',
          db: dbPath,
          engine: runtime.engine,
          layout: process.env.ATLAS_POC_VECTOR_LAYOUT ?? 'shared',
          corpusVersion: runtime.store.corpusVersion(),
          counts,
          integrity: runtime.store.integrityCheck(),
          indexStates: runtime.store.listIndexStates(),
        },
        null,
        2,
      ),
    );
  } else {
    throw new Error(`unknown command: ${command}`);
  }
} catch (error) {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
  process.exitCode = 1;
} finally {
  runtime.close();
}
