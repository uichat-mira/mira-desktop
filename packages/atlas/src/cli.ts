#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { ATLAS_APPLICATION_ID, AtlasDatabase } from './db.ts';
import { mediaTypeForName, resolveDatabasePath } from './config.ts';
import { AtlasError } from './errors.ts';
import { openAtlas, type AtlasRuntime } from './runtime.ts';
import { runRuntimeSmoke } from './smoke.ts';
import type { DocumentRecord, IndexJob } from './store.ts';

interface ParsedArguments {
  command: string[];
  flags: Record<string, string | boolean>;
}

const MULTI_TOKEN_COMMANDS = new Set(['collections', 'documents', 'index']);

function parseArguments(argv: string[]): ParsedArguments {
  const flags: Record<string, string | boolean> = {};
  const tokens: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item.startsWith('--')) {
      const key = item.slice(2);
      const next = argv[index + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        index += 1;
      } else {
        flags[key] = true;
      }
    } else {
      tokens.push(item);
    }
  }
  const commandLength = tokens.length > 0 && MULTI_TOKEN_COMMANDS.has(tokens[0]) ? 2 : 1;
  return { command: tokens.slice(0, commandLength), flags };
}

function stringFlag(flags: Record<string, string | boolean>, name: string): string | null {
  const value = flags[name];
  return typeof value === 'string' && value.trim() ? value : null;
}

function requireFlag(flags: Record<string, string | boolean>, name: string): string {
  const value = stringFlag(flags, name);
  if (!value) throw new AtlasError('INVALID_ARGUMENT', `--${name} is required`);
  return value;
}

function numberFlag(flags: Record<string, string | boolean>, name: string): number | undefined {
  const value = stringFlag(flags, name);
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new AtlasError('INVALID_ARGUMENT', `--${name} must be a number`);
  return parsed;
}

function tagsFlag(flags: Record<string, string | boolean>): string[] | undefined {
  const value = stringFlag(flags, 'tags');
  if (value === null) return undefined;
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function openRuntime(flags: Record<string, string | boolean>): AtlasRuntime {
  return openAtlas({
    dbPath: stringFlag(flags, 'db') ?? undefined,
    dataDir: stringFlag(flags, 'data-dir') ?? undefined,
  });
}

function requireProvider(runtime: AtlasRuntime) {
  if (!runtime.provider) {
    throw new AtlasError(
      'EMBEDDING_NOT_CONFIGURED',
      'this command requires an explicitly configured embedding provider',
    );
  }
  return runtime.provider;
}

function readDocumentFile(filePath: string): { content: string; mediaType: ReturnType<typeof mediaTypeForName>; resolvedPath: string } {
  const resolvedPath = path.resolve(filePath);
  const stat = fs.statSync(resolvedPath);
  if (!stat.isFile()) throw new AtlasError('INVALID_ARGUMENT', 'document source is not a regular file', { filePath });
  return {
    content: fs.readFileSync(resolvedPath, 'utf8'),
    mediaType: mediaTypeForName(resolvedPath),
    resolvedPath,
  };
}

function documentSummary(document: DocumentRecord) {
  return {
    id: document.id,
    collectionId: document.collectionId,
    title: document.title,
    sourcePath: document.sourcePath,
    mediaType: document.mediaType,
    contentHash: document.contentHash,
    contentVersion: document.contentVersion,
    status: document.status,
    updatedAt: document.updatedAt,
  };
}

function jobSummary(job: IndexJob | null) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    attempt: job.attempt,
    nativeTaskId: job.nativeTaskId,
    fingerprint: job.fingerprint,
    model: job.model,
    dimensions: job.dimensions,
    generationId: job.generationId,
    failureCode: job.failureCode,
    failureReason: job.failureReason,
  };
}

function usage(): void {
  process.stderr.write(
    `Atlas management CLI\n\n` +
      `Global: --db <path> | --data-dir <dir> (or ATLAS_DB_PATH / ATLAS_DATA_DIR)\n\n` +
      `  init\n` +
      `  smoke\n` +
      `  stats\n` +
      `  collections list [--include-disabled]\n` +
      `  collections create --name <name> [--id <id>] [--description <text>] [--tags a,b]\n` +
      `  collections update --id <id> [--name <name>] [--description <text>] [--tags a,b] [--status active|disabled]\n` +
      `  collections disable|enable|delete --id <id>\n` +
      `  documents list [--collection <id>] [--include-deleted] [--query <text>] [--index-status indexed|pending|excluded] [--limit <n>] [--cursor <cursor>]\n` +
      `  documents import --collection <id> --file <path> [--id <id>] [--title <title>]\n` +
      `  documents edit --id <id> [--file <path>] [--title <title>]\n` +
      `  documents disable|enable|delete --id <id>\n` +
      `  documents show --id <id> [--version <n>]\n` +
      `  index request\n` +
      `  index run [--all]\n` +
      `  index retry --job <id>\n` +
      `  index status [--status queued|running|succeeded|failed]\n` +
      `  probe [--repeat <n>]\n`,
  );
}

async function main(): Promise<void> {
  const { command, flags } = parseArguments(process.argv.slice(2));
  const group = command[0];
  const action = command[1];
  if (!group) {
    usage();
    process.exitCode = 2;
    return;
  }

  if (group === 'init') {
    const database = new AtlasDatabase({
      dbPath: resolveDatabasePath({
        dbPath: stringFlag(flags, 'db') ?? undefined,
        dataDir: stringFlag(flags, 'data-dir') ?? undefined,
      }),
    });
    try {
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: true,
            command: 'init',
            database: {
              path: database.dbPath,
              databaseId: database.databaseId(),
              schemaVersion: database.schemaVersion(),
              applicationId: ATLAS_APPLICATION_ID,
              sqliteVersion: database.sqliteVersion(),
              integrity: database.integrityCheck(),
            },
            node: process.version,
          },
          null,
          2,
        )}\n`,
      );
    } finally {
      database.close();
    }
    return;
  }

  if (group === 'smoke') {
    const explicitDb = stringFlag(flags, 'db');
    const dataDir = stringFlag(flags, 'data-dir') ?? process.env.ATLAS_DATA_DIR ?? null;
    if (!explicitDb && !dataDir) {
      throw new AtlasError(
        'INVALID_ARGUMENT',
        'smoke requires --db <path> or --data-dir <dir>; it never targets an implicit database',
      );
    }
    const dbPath = explicitDb
      ? path.resolve(explicitDb)
      : path.resolve(dataDir!, 'smoke/atlas-smoke.sqlite');
    const report = runRuntimeSmoke({ dbPath });
    process.stdout.write(`${JSON.stringify({ command: 'smoke', ...report }, null, 2)}\n`);
    if (!report.ok) process.exitCode = 1;
    return;
  }

  const runtime = openRuntime(flags);
  try {
    if (group === 'stats') {
      process.stdout.write(`${JSON.stringify({ command: 'stats', ...runtime.store.stats() }, null, 2)}\n`);
      return;
    }

    if (group === 'collections') {
      if (action === 'list') {
        const collections = runtime.store.listCollections(Boolean(flags['include-disabled']));
        process.stdout.write(`${JSON.stringify({ command: 'collections list', collections }, null, 2)}\n`);
        return;
      }
      if (action === 'create') {
        const collection = runtime.manager.createCollection({
          id: stringFlag(flags, 'id') ?? undefined,
          name: requireFlag(flags, 'name'),
          description: stringFlag(flags, 'description') ?? undefined,
          tags: tagsFlag(flags),
        });
        process.stdout.write(`${JSON.stringify({ command: 'collections create', collection }, null, 2)}\n`);
        return;
      }
      if (action === 'update') {
        const statusFlag = stringFlag(flags, 'status');
        if (statusFlag && statusFlag !== 'active' && statusFlag !== 'disabled') {
          throw new AtlasError('INVALID_ARGUMENT', '--status must be active or disabled');
        }
        const collection = runtime.manager.updateCollection(requireFlag(flags, 'id'), {
          name: stringFlag(flags, 'name') ?? undefined,
          description: stringFlag(flags, 'description') ?? undefined,
          tags: tagsFlag(flags),
          status: statusFlag ? (statusFlag as 'active' | 'disabled') : undefined,
        });
        process.stdout.write(`${JSON.stringify({ command: 'collections update', collection }, null, 2)}\n`);
        return;
      }
      if (action === 'disable' || action === 'enable') {
        const collection = runtime.manager.setCollectionStatus(
          requireFlag(flags, 'id'),
          action === 'disable' ? 'disabled' : 'active',
        );
        process.stdout.write(`${JSON.stringify({ command: `collections ${action}`, collection }, null, 2)}\n`);
        return;
      }
      if (action === 'delete') {
        runtime.manager.deleteCollection(requireFlag(flags, 'id'));
        process.stdout.write(`${JSON.stringify({ command: 'collections delete', deleted: requireFlag(flags, 'id') }, null, 2)}\n`);
        return;
      }
    }

    if (group === 'documents') {
      if (action === 'list') {
        const indexStatus = stringFlag(flags, 'index-status') ?? undefined;
        if (
          indexStatus !== undefined &&
          indexStatus !== 'indexed' &&
          indexStatus !== 'pending' &&
          indexStatus !== 'excluded'
        ) {
          throw new AtlasError('INVALID_ARGUMENT', '--index-status must be indexed, pending or excluded');
        }
        const page = runtime.manager.listDocumentSummaries({
          collectionId: stringFlag(flags, 'collection') ?? undefined,
          includeDeleted: Boolean(flags['include-deleted']),
          q: stringFlag(flags, 'query') ?? undefined,
          indexStatus,
          limit: numberFlag(flags, 'limit'),
          cursor: stringFlag(flags, 'cursor') ?? undefined,
        });
        process.stdout.write(
          `${JSON.stringify(
            {
              command: 'documents list',
              documents: page.items,
              nextCursor: page.nextCursor,
              providerNote: runtime.providerNote,
            },
            null,
            2,
          )}\n`,
        );
        return;
      }
      if (action === 'show') {
        const document = runtime.store.getDocument(requireFlag(flags, 'id'));
        if (!document) throw new AtlasError('NOT_FOUND', 'document not found', { documentId: requireFlag(flags, 'id') });
        const versionNumber = numberFlag(flags, 'version');
        const version = versionNumber
          ? runtime.store.getDocumentVersion(document.id, versionNumber)
          : runtime.store.getDocumentVersion(document.id, document.contentVersion);
        process.stdout.write(
          `${JSON.stringify(
            {
              command: 'documents show',
              document: { ...documentSummary(document), normalizedTextLength: document.normalizedText.length },
              version,
              versions: runtime.store.documentVersions(document.id).map((item) => item.version),
              indexStatus: runtime.store.documentIndexStatus(document),
            },
            null,
            2,
          )}\n`,
        );
        return;
      }
      if (action === 'import') {
        const file = readDocumentFile(requireFlag(flags, 'file'));
        const id = stringFlag(flags, 'id') ?? undefined;
        const title = stringFlag(flags, 'title') ?? path.basename(file.resolvedPath);
        const outcome = runtime.manager.importDocument({
          id,
          collectionId: requireFlag(flags, 'collection'),
          title,
          sourcePath: file.resolvedPath,
          mediaType: file.mediaType,
          content: file.content,
        });
        process.stdout.write(
          `${JSON.stringify(
            {
              command: 'documents import',
              document: documentSummary(outcome.document),
              created: outcome.created,
              contentChanged: outcome.contentChanged,
              job: jobSummary(outcome.job),
              providerNote: runtime.providerNote,
            },
            null,
            2,
          )}\n`,
        );
        return;
      }
      if (action === 'edit') {
        const id = requireFlag(flags, 'id');
        const filePath = stringFlag(flags, 'file');
        const file = filePath ? readDocumentFile(filePath) : null;
        const outcome = runtime.manager.editDocument(id, {
          title: stringFlag(flags, 'title') ?? undefined,
          sourcePath: file?.resolvedPath,
          mediaType: file?.mediaType,
          content: file?.content,
        });
        process.stdout.write(
          `${JSON.stringify(
            {
              command: 'documents edit',
              document: documentSummary(outcome.document),
              contentChanged: outcome.contentChanged,
              job: jobSummary(outcome.job),
              providerNote: runtime.providerNote,
            },
            null,
            2,
          )}\n`,
        );
        return;
      }
      if (action === 'disable' || action === 'enable') {
        const id = requireFlag(flags, 'id');
        const outcome =
          action === 'disable' ? runtime.manager.disableDocument(id) : runtime.manager.enableDocument(id);
        process.stdout.write(
          `${JSON.stringify(
            {
              command: `documents ${action}`,
              document: documentSummary(outcome.document),
              job: jobSummary(outcome.job),
              providerNote: runtime.providerNote,
            },
            null,
            2,
          )}\n`,
        );
        return;
      }
      if (action === 'delete') {
        const id = requireFlag(flags, 'id');
        const outcome = runtime.manager.deleteDocument(id);
        process.stdout.write(
          `${JSON.stringify(
            {
              command: 'documents delete',
              document: documentSummary(outcome.document),
              job: jobSummary(outcome.job),
              providerNote: runtime.providerNote,
            },
            null,
            2,
          )}\n`,
        );
        return;
      }
    }

    if (group === 'index') {
      if (action === 'request') {
        const result = runtime.manager.requestIndex();
        process.stdout.write(
          `${JSON.stringify(
            { command: 'index request', job: jobSummary(result.job), created: result.created },
            null,
            2,
          )}\n`,
        );
        return;
      }
      if (action === 'run') {
        requireProvider(runtime);
        if (flags.owner || flags['lease-ms']) throw new AtlasError('INVALID_ARGUMENT','native index execution does not accept owner or lease options');
        const cancel = new AbortController();
        const onInterrupt = () => cancel.abort();
        process.once('SIGINT',onInterrupt);
        try {
          if (flags.all) {
            const runs: Array<Record<string, unknown>> = [];
            for (let iteration = 0; iteration < 100; iteration += 1) {
              const result = await runtime.manager.runNextJob({signal:cancel.signal});
              if (!result) break;
              runs.push({
                job: jobSummary(result.job),
                generation: {
                  id: result.generation.id,
                  fingerprint: result.generation.fingerprint,
                  model: result.generation.model,
                  dimensions: result.generation.dimensions,
                  corpusVersion: result.generation.corpusVersion,
                },
                embedding: result.embedding,
                nativeTask: result.nativeTask,
              });
            }
            process.stdout.write(`${JSON.stringify({ command: 'index run', runs }, null, 2)}\n`);
            return;
          }
          const result = await runtime.manager.runNextJob({signal:cancel.signal});
          process.stdout.write(
            `${JSON.stringify(
              {
                command: 'index run',
                ran: Boolean(result),
                job: result ? jobSummary(result.job) : null,
                generation: result
                  ? {
                      id: result.generation.id,
                      fingerprint: result.generation.fingerprint,
                      model: result.generation.model,
                      dimensions: result.generation.dimensions,
                      corpusVersion: result.generation.corpusVersion,
                    }
                  : null,
                embedding: result?.embedding ?? null,
                nativeTask: result?.nativeTask ?? null,
              },
              null,
              2,
            )}\n`,
          );
          return;
        } finally {process.removeListener('SIGINT',onInterrupt);}
      }
      if (action === 'retry') {
        requireProvider(runtime);
        const job = runtime.manager.retryJob(requireFlag(flags, 'job'));
        process.stdout.write(`${JSON.stringify({ command: 'index retry', job: jobSummary(job) }, null, 2)}\n`);
        return;
      }
      if (action === 'status') {
        const statusFlag = stringFlag(flags, 'status');
        if (
          statusFlag &&
          !['queued', 'dispatched', 'succeeded', 'failed'].includes(statusFlag)
        ) {
          throw new AtlasError('INVALID_ARGUMENT', '--status must be queued, dispatched, succeeded or failed');
        }
        process.stdout.write(
          `${JSON.stringify(
            {
              command: 'index status',
              ...runtime.store.stats(),
              jobs: await runtime.manager.inspectJobs(statusFlag as IndexJob['status'] | undefined),
              providerNote: runtime.providerNote,
            },
            null,
            2,
          )}\n`,
        );
        return;
      }
    }

    if (group === 'probe') {
      const provider = requireProvider(runtime);
      const repeats = Math.max(1, Math.min(5, numberFlag(flags, 'repeat') ?? 1));
      const samples = [
        '知屿本地知识检索：中文查询向量探测。',
        'Atlas local knowledge retrieval: English embedding probe.',
      ];
      const started = performance.now();
      const latencies: number[] = [];
      let vectors: Float32Array[] = [];
      for (let iteration = 0; iteration < repeats; iteration += 1) {
        const callStarted = performance.now();
        vectors = await provider.embed(samples);
        latencies.push(performance.now() - callStarted);
      }
      const observedDimensions = vectors[0]?.length ?? 0;
      process.stdout.write(
        `${JSON.stringify(
          {
            command: 'probe',
            ok: observedDimensions === provider.descriptor.dimensions,
            provider: provider.descriptor,
            observedDimensions,
            vectors: vectors.length,
            texts: samples.length,
            timing: {
              calls: latencies.length,
              latencyMs: latencies.map((value) => Number(value.toFixed(3))),
              totalMs: Number((performance.now() - started).toFixed(3)),
            },
            stats: provider.stats,
            note: 'Probe values never include credentials; provider configuration stays in the process environment.',
          },
          null,
          2,
        )}\n`,
      );
      if (observedDimensions !== provider.descriptor.dimensions) process.exitCode = 1;
      return;
    }

    usage();
    process.exitCode = 2;
  } finally {
    runtime.close();
  }
}

main().catch((error: unknown) => {
  const payload =
    error instanceof AtlasError
      ? { ok: false, error: error.toJSON() }
      : { ok: false, error: { code: 'INTERNAL', message: error instanceof Error ? error.message : String(error) } };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  process.exitCode = 1;
});
