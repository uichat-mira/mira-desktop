#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AtlasError } from './errors.ts';
import { ATLAS_MCP_CONTRACT_VERSION, ATLAS_MCP_SERVER, createAtlasMcpServer } from './mcp.ts';
import type { EmbeddingProvider } from './embeddings.ts';
import { openAtlas, type AtlasRuntime } from './runtime.ts';

export interface AtlasMcpMainOptions {
  /** Test-only injection. Omit in production so the explicit environment configuration is used. */
  provider?: EmbeddingProvider | null;
  env?: NodeJS.ProcessEnv;
}

interface McpArguments {
  dbPath?: string;
  dataDir?: string;
  help: boolean;
}

function parseMcpArguments(argv: string[]): McpArguments {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        db: { type: 'string' },
        'data-dir': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: false,
    });
    return {
      dbPath: values.db,
      dataDir: values['data-dir'],
      help: values.help ?? false,
    };
  } catch (error) {
    throw new AtlasError('INVALID_ARGUMENT', error instanceof Error ? error.message : String(error));
  }
}

function usage(): string {
  return (
    `${ATLAS_MCP_SERVER.name} ${ATLAS_MCP_SERVER.version} (${ATLAS_MCP_CONTRACT_VERSION})\n\n` +
    'Read-only Atlas MCP server over stdio. stdout carries MCP JSON-RPC only; diagnostics go to stderr.\n\n' +
    'Usage: atlas-mcp --db <path> | --data-dir <dir>\n' +
    '  --db <path>       explicit SQLite database path (or ATLAS_DB_PATH)\n' +
    '  --data-dir <dir>  directory containing atlas.sqlite (or ATLAS_DATA_DIR)\n\n' +
    'Search uses the persisted Atlas retrieval strategy; vector and hybrid modes require explicit embedding provider configuration in the process environment.\n' +
    'Pure lexical search, list and read work without a model. No database path has an implicit default.\n'
  );
}

/**
 * Open the shared Atlas database, attach the official stdio transport and serve
 * the read-only tool contract until stdin closes or a termination signal arrives.
 *
 * A malformed embedding configuration degrades only atlas_search: startup keeps
 * list/read available and returns the original configuration error instead of
 * silently substituting a model.
 */
export async function runAtlasMcpMain(options: AtlasMcpMainOptions = {}): Promise<void> {
  const args = parseMcpArguments(process.argv.slice(2));
  if (args.help) {
    process.stderr.write(usage());
    return;
  }

  const env = options.env ?? process.env;
  const common = { dbPath: args.dbPath, dataDir: args.dataDir, env };
  let runtime: AtlasRuntime;
  let providerError: AtlasError | null = null;
  try {
    runtime = openAtlas({ ...common, provider: options.provider });
  } catch (error) {
    if (
      options.provider === undefined &&
      error instanceof AtlasError &&
      error.code === 'EMBEDDING_NOT_CONFIGURED'
    ) {
      providerError = error;
      runtime = openAtlas({ ...common, provider: null });
    } else {
      throw error;
    }
  }

  const server = createAtlasMcpServer(runtime, { providerError });
  const transport = new StdioServerTransport();
  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    try {
      await server.close();
    } finally {
      runtime.close();
    }
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());

  try {
    await server.connect(transport);
    process.stderr.write(
      `[atlas-mcp] ready contract=${ATLAS_MCP_CONTRACT_VERSION} db=${runtime.store.dbPath} provider=${
        providerError ? 'unavailable' : runtime.provider ? 'configured' : 'absent'
      }\n`,
    );
  } catch (error) {
    await server.close().catch(() => undefined);
    runtime.close();
    throw error;
  }
}
