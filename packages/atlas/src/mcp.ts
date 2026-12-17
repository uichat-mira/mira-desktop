import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { arr, compile, int, lit, obj, opt, str, union, type Static } from '@earendil-works/pi-schema';
import { SEARCH_LIMITS } from './config.ts';
import { AtlasError, failureDetail } from './errors.ts';
import type { ReadResponse, SearchScope } from './reader.ts';
import type { AtlasRuntime } from './runtime.ts';

/** Bump when a tool name, argument, result or error field changes incompatibly. */
export const ATLAS_MCP_CONTRACT_VERSION = 'atlas-mcp/v1';
export const ATLAS_MCP_SERVER = { name: 'atlas-mcp', version: '0.1.0' } as const;

export const ATLAS_MCP_BOUNDARY = {
  mode: 'local-single-user',
  acl: 'none',
  note: 'Access is limited to active collections and documents in the explicitly configured local Atlas database. There is no multi-user ACL model.',
} as const;

export const atlasListInputSchema = obj({
  // Discovery takes no arguments. A closed object keeps accidental filters visible.
});

const atlasScopeSchema = union([
  obj({ type: lit('global') }, { description: 'Search every active collection.' }),
  obj(
    {
      type: lit('collections'),
      ids: arr(str({ minLength: 1, maxLength: 200 }), {
        minItems: 1,
        maxItems: 50,
        uniqueItems: true,
        description: 'Explicit collection ids. Any missing or disabled id fails the call; the scope is never widened.',
      }),
    },
    { description: 'Search one or more explicitly named collections.' },
  ),
]);

export const atlasSearchInputSchema = obj({
  query: str({
    minLength: 1,
    maxLength: 2_000,
    description: 'Keyword or natural-language query. Vector and hybrid searches send the query to the authorized embedding provider. Lexical search is local.',
  }),
  scope: opt(atlasScopeSchema),
  limit: opt(
    int({
      minimum: 1,
      maximum: SEARCH_LIMITS.maxResults,
      description: `Maximum returned results (defaults to the configured Atlas retrieval default, initial ${SEARCH_LIMITS.defaultResults}; max ${SEARCH_LIMITS.maxResults}).`,
    }),
  ),
});

export const atlasReadInputSchema = obj({
  document_id: str({ minLength: 1, maxLength: 200, description: 'Document id returned by atlas_search.' }),
  document_version: opt(
    int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER,
      description: 'Expected document version from atlas_search or a prior read. Required for a nonzero start_offset; changed versions fail with SOURCE_CHANGED.' }),
  ),
  chunk_id: opt(
    str({
      minLength: 1,
      maxLength: 400,
      description: 'Chunk id returned by atlas_search. Must still belong to the current document version.',
    }),
  ),
  start_offset: opt(
    int({
      minimum: 0,
      description: 'Absolute UTF-16 offset into the original document content. A nonzero offset requires document_version. Do not combine with chunk_id.',
    }),
  ),
  max_chars: opt(
    int({
      minimum: 1,
      maximum: SEARCH_LIMITS.maxReadChars,
      default: SEARCH_LIMITS.defaultReadChars,
      description: `Character budget (default ${SEARCH_LIMITS.defaultReadChars}, max ${SEARCH_LIMITS.maxReadChars}).`,
    }),
  ),
});

export type AtlasListInput = Static<typeof atlasListInputSchema>;
export type AtlasSearchInput = Static<typeof atlasSearchInputSchema>;
export type AtlasReadInput = Static<typeof atlasReadInputSchema>;

const listValidator = compile(atlasListInputSchema);
const searchValidator = compile(atlasSearchInputSchema);
const readValidator = compile(atlasReadInputSchema);

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

function tool(
  name: string,
  title: string,
  description: string,
  inputSchema: object,
): Tool {
  return {
    name,
    title,
    description,
    inputSchema: inputSchema as Tool['inputSchema'],
    annotations: READ_ONLY_ANNOTATIONS,
    _meta: {
      contractVersion: ATLAS_MCP_CONTRACT_VERSION,
      boundary: ATLAS_MCP_BOUNDARY.mode,
      acl: ATLAS_MCP_BOUNDARY.acl,
    },
  };
}

export const ATLAS_MCP_TOOLS: Tool[] = [
  tool(
    'atlas_list',
    'List Atlas knowledge collections',
    'Discover active knowledge collections in the configured local Atlas database, with document counts, tags and status. Read-only; disabled collections are not returned. Lists collections only, not individual documents.',
    atlasListInputSchema,
  ),
  tool(
    'atlas_search',
    'Search Atlas knowledge',
    'Run the shared Atlas retrieval strategy (pure lexical, pure vector or weighted hybrid RRF with configured K/candidate/limit defaults) across all active collections by default or an explicit subset. Vector and hybrid modes require an authorized embedding provider and matching index. No hits returns an empty results array. Management search and MCP use the same persisted strategy. Returns bounded snippets with collection/document ids, document version, chunk ids, absolute UTF-16 source offsets and effective parameters/ranking/timing metadata. An explicit unavailable scope fails instead of widening. No answer is generated. Rerank is reported as not_configured unless a real provider is configured.',
    atlasSearchInputSchema,
  ),
  tool(
    'atlas_read',
    'Read Atlas original content',
    'Read the original document content or one search chunk from the current document version. Disabled or deleted material is not readable. Use document_version from search for citations and all nonzero UTF-16 start offsets. Output is bounded by max_chars; a truncated document read returns nextOffset and a version-bound continuation call for the next segment. A changed source returns SOURCE_CHANGED; truncated chunk reads return the complete same-version chunk on continuation.',
    atlasReadInputSchema,
  ),
];

function jsonResult(payload: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function errorResult(toolName: string, error: unknown): CallToolResult {
  let code: string;
  let message: string;
  let details: Record<string, unknown>;
  if (error instanceof AtlasError) {
    code = error.code;
    message = error.message;
    details = error.details;
  } else {
    const bounded = failureDetail(error);
    code = bounded.code;
    message = bounded.message;
    details = {};
    process.stderr.write(`[atlas-mcp] ${toolName} failed: ${code} ${message}\n`);
  }
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          contractVersion: ATLAS_MCP_CONTRACT_VERSION,
          tool: toolName,
          ok: false,
          error: { code, message, details },
        }),
      },
    ],
  };
}

function validate<T>(
  validator: { validate(value: unknown): { ok: true; value: T } | { ok: false; errors: unknown[] } },
  value: unknown,
  toolName: string,
): T {
  const result = validator.validate(value);
  if (!result.ok) {
    throw new AtlasError('INVALID_ARGUMENT', 'tool arguments do not match the published JSON Schema', {
      tool: toolName,
      errors: result.errors.slice(0, 10),
    });
  }
  return result.value;
}

function readContinuation(response: ReadResponse): Record<string, unknown> | null {
  if (!response.truncated || response.nextOffset === null) return null;
  if (response.chunk) {
    return {
      tool: 'atlas_read',
      arguments: {
        document_id: response.document.id,
        document_version: response.document.contentVersion,
        chunk_id: response.chunk.id,
        max_chars: SEARCH_LIMITS.maxReadChars,
      },
    };
  }
  return {
    tool: 'atlas_read',
    arguments: {
      document_id: response.document.id,
      document_version: response.document.contentVersion,
      start_offset: response.nextOffset,
      max_chars: SEARCH_LIMITS.maxReadChars,
    },
  };
}

const CONTRACT_LIMITS = {
  maxResults: SEARCH_LIMITS.maxResults,
  snippetChars: SEARCH_LIMITS.snippetChars,
  defaultReadChars: SEARCH_LIMITS.defaultReadChars,
  maxReadChars: SEARCH_LIMITS.maxReadChars,
} as const;

export interface CreateAtlasMcpServerOptions {
  /** Provider configuration failure captured at startup; search fails with this error while list/read remain usable. */
  providerError?: AtlasError | null;
}

/**
 * Build the read-only Atlas MCP server on top of the official MCP SDK.
 * Tool schemas are Pi Schema (plain JSON Schema) and are validated locally;
 * the server never exposes the management write surface.
 */
export function createAtlasMcpServer(
  source: AtlasRuntime | { access<T>(fn: (runtime: AtlasRuntime) => Promise<T>): Promise<T> },
  options: CreateAtlasMcpServerOptions = {},
): Server {
  const providerError = options.providerError ?? null;
  const server = new Server(ATLAS_MCP_SERVER, {
    capabilities: { tools: {} },
    instructions:
      'Atlas exposes read-only local knowledge discovery, configured lexical/vector/hybrid retrieval and original-content reading. It never creates, edits or deletes knowledge and never generates answers.',
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: ATLAS_MCP_TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const name = request.params.name;
    const args = request.params.arguments ?? {};
    const invoke = async (runtime: AtlasRuntime) => {
      signal.throwIfAborted();
      if (name === 'atlas_list') {
        validate(listValidator, args, name);
        const collections = runtime.reader.listCollections().map((collection) => ({
          id: collection.id,
          name: collection.name,
          description: collection.description,
          tags: collection.tags,
          status: collection.status,
          createdAt: collection.createdAt,
          updatedAt: collection.updatedAt,
          documentCount: collection.documentCount,
        }));
        return jsonResult({
          contractVersion: ATLAS_MCP_CONTRACT_VERSION,
          tool: name,
          ok: true,
          boundary: ATLAS_MCP_BOUNDARY,
          limits: CONTRACT_LIMITS,
          collections,
        });
      }

      if (name === 'atlas_search') {
        const input = validate<AtlasSearchInput>(searchValidator, args, name);
        if (providerError) {
          // Pure lexical retrieval makes no model request. Vector/hybrid still
          // fail with the original provider/egress admission error.
          const policy = runtime.store.read(() => runtime.store.getRetrievalPolicy());
          if (policy.mode !== 'lexical') throw providerError;
        }
        const response = await runtime.reader.search({
          signal,
          query: input.query,
          scope: input.scope as SearchScope | undefined,
          limit: input.limit,
        });
        const results = response.results.map((result) => ({
          ...result,
          continuation: result.truncated
            ? {
                tool: 'atlas_read',
                arguments: {
                  document_id: result.documentId,
                  document_version: result.documentVersion,
                  chunk_id: result.chunkId,
                  max_chars: SEARCH_LIMITS.maxReadChars,
                },
              }
            : null,
        }));
        return jsonResult({
          contractVersion: ATLAS_MCP_CONTRACT_VERSION,
          tool: name,
          ok: true,
          boundary: ATLAS_MCP_BOUNDARY,
          results,
          meta: { ...response.meta, limits: CONTRACT_LIMITS },
        });
      }

      if (name === 'atlas_read') {
        const input = validate<AtlasReadInput>(readValidator, args, name);
        const response = runtime.reader.read({
          documentId: input.document_id,
          documentVersion: input.document_version,
          chunkId: input.chunk_id,
          startOffset: input.start_offset,
          maxChars: input.max_chars,
        });
        return jsonResult({
          contractVersion: ATLAS_MCP_CONTRACT_VERSION,
          tool: name,
          ok: true,
          boundary: ATLAS_MCP_BOUNDARY,
          limits: CONTRACT_LIMITS,
          ...response,
          continuation: readContinuation(response),
        });
      }

      throw new AtlasError('INVALID_ARGUMENT', 'unknown Atlas MCP tool', { tool: name });
    };
    try {
      return await ('access' in source ? source.access(invoke) : invoke(source));
    } catch (error) {
      if ('access' in source && (!(error instanceof AtlasError) ||
        !['INVALID_ARGUMENT', 'SCOPE_NOT_ACCESSIBLE', 'SOURCE_CHANGED', 'NOT_FOUND'].includes(error.code))) {
        return errorResult(name, new AtlasError(error instanceof AtlasError ? error.code : 'INTERNAL', 'Atlas unavailable'));
      }
      return errorResult(name, error);
    }
  });

  return server;
}

export async function connectAtlasMcp(source: Parameters<typeof createAtlasMcpServer>[0]) {
  const [client, peer] = InMemoryTransport.createLinkedPair();
  const server = createAtlasMcpServer(source);
  await server.connect(peer);
  return client;
}
