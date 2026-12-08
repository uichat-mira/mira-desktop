#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { resolveDbPath } from '../config.ts';
import { AtlasError } from '../errors.ts';
import { openRuntime } from '../runtime.ts';

const scopeSchema = z.union([
  z.object({ type: z.literal('global') }),
  z
    .object({
      type: z.literal('collections'),
      ids: z.array(z.string().min(1)).min(1),
    })
    .strict(),
]);

function jsonContent(payload: unknown): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function errorResult(error: unknown): {
  isError: true;
  content: Array<{ type: 'text'; text: string }>;
} {
  if (error instanceof AtlasError) {
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(error.toJSON()) }] };
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error('[atlas-poc] unexpected tool failure:', error);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ code: 'INTERNAL', message }) }],
  };
}

const runtime = openRuntime();
console.error(`[atlas-poc] MCP server ready engine=${runtime.engine} db=${resolveDbPath()}`);

const server = new McpServer({ name: 'atlas-poc', version: '0.1.0' });

server.registerTool(
  'atlas_list',
  {
    title: 'List Atlas knowledge collections',
    description:
      'Discover active knowledge collections available to this client. Disabled collections are not returned.',
    inputSchema: {},
  },
  async () => {
    try {
      return jsonContent({ collections: runtime.service.listCollections() });
    } catch (error) {
      return errorResult(error);
    }
  },
);

server.registerTool(
  'atlas_search',
  {
    title: 'Search Atlas knowledge',
    description:
      'Search one collection, several collections, or all accessible collections. An explicit scope with an unavailable collection fails instead of widening the scope. Returns chunks with source locators and no generated answer.',
    inputSchema: {
      query: z.string().min(1).max(2_000),
      scope: scopeSchema.optional(),
      limit: z.number().int().min(1).max(20).optional(),
    },
  },
  async (args) => {
    try {
      return jsonContent(
        await runtime.service.search({
          query: args.query,
          scope: args.scope,
          limit: args.limit,
        }),
      );
    } catch (error) {
      return errorResult(error);
    }
  },
);

server.registerTool(
  'atlas_read',
  {
    title: 'Read Atlas original content',
    description:
      'Read a document or a specific chunk with exact character offsets. Disabled or deleted material is not readable. Output is bounded by max_chars.',
    inputSchema: {
      document_id: z.string().min(1),
      chunk_id: z.string().min(1).optional(),
      max_chars: z.number().int().min(1).max(12_000).optional(),
    },
  },
  async (args) => {
    try {
      return jsonContent(
        runtime.service.read({
          documentId: args.document_id,
          chunkId: args.chunk_id,
          maxChars: args.max_chars,
        }),
      );
    } catch (error) {
      return errorResult(error);
    }
  },
);

async function shutdown(): Promise<void> {
  runtime.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

await server.connect(new StdioServerTransport());
