#!/usr/bin/env node
import { resolveDbPath } from '../config.ts';
import { callToolJson, connectAtlasClient } from './client-lib.ts';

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

function scopeFromFlags(flags: Record<string, string | boolean>): Record<string, unknown> | undefined {
  const scope = flags.scope;
  if (!scope || scope === 'global') return { type: 'global' };
  if (typeof scope === 'string') {
    const ids = scope.split(',').map((id) => id.trim()).filter(Boolean);
    if (ids.length > 0) return { type: 'collections', ids };
  }
  return undefined;
}

const [command, ...rest] = process.argv.slice(2);
if (!command) {
  console.error('usage: client.ts <tools|list|search|read> [flags]');
  process.exit(2);
}
const flags = parseFlags(rest);
const handle = await connectAtlasClient({ dbPath: resolveDbPath() });

try {
  if (command === 'tools') {
    const tools = await handle.client.listTools();
    console.log(JSON.stringify(tools, null, 2));
  } else if (command === 'list') {
    console.log(JSON.stringify(await callToolJson(handle.client, 'atlas_list', {}), null, 2));
  } else if (command === 'search') {
    const query = typeof flags.query === 'string' ? flags.query : '';
    if (!query) throw new Error('--query is required');
    const limit = typeof flags.limit === 'string' ? Number(flags.limit) : undefined;
    console.log(
      JSON.stringify(
        await callToolJson(handle.client, 'atlas_search', {
          query,
          scope: scopeFromFlags(flags),
          ...(limit ? { limit } : {}),
        }),
        null,
        2,
      ),
    );
  } else if (command === 'read') {
    const documentId = typeof flags.document === 'string' ? flags.document : '';
    if (!documentId) throw new Error('--document is required');
    console.log(
      JSON.stringify(
        await callToolJson(handle.client, 'atlas_read', {
          document_id: documentId,
          ...(typeof flags.chunk === 'string' ? { chunk_id: flags.chunk } : {}),
          ...(typeof flags.max === 'string' ? { max_chars: Number(flags.max) } : {}),
        }),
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
  await handle.close();
}
