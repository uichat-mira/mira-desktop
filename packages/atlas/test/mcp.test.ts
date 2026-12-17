import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import readline from 'node:readline';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ATLAS_MCP_CONTRACT_VERSION, ATLAS_MCP_SERVER, atlasSearchInputSchema } from '../src/mcp.ts';
import { DEFAULT_RETRIEVAL_POLICY } from '../src/retrieval-policy.ts';
import { openAtlas, type AtlasRuntime } from '../src/runtime.ts';
import {
  runAllJobs,
  seedFixtureAtlas,
} from './helpers.ts';

const MCP_TEST_SERVER = path.resolve(import.meta.dirname, 'support/mcp-test-server.ts');
const MCP_PRODUCTION_SERVER = path.resolve(import.meta.dirname, '../src/mcp-bin.ts');

function cleanEnvironment(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith('ATLAS_')) env[key] = value;
  }
  return { ...env, ...extra };
}

interface ConnectedClient {
  client: Client;
  stderr(): string;
  close(): Promise<void>;
}

async function connect(
  serverPath: string,
  dbPath: string,
  extraEnv: Record<string, string> = {},
): Promise<ConnectedClient> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath, '--db', dbPath],
    env: cleanEnvironment(extraEnv),
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (chunk: Buffer | string) => {
    stderr += chunk.toString();
  });
  const client = new Client({ name: 'atlas-independent-client', version: '1.0.0' }, { capabilities: {} });
  await client.connect(transport);
  return {
    client,
    stderr: () => stderr,
    close: () => client.close(),
  };
}

interface ParsedToolResult {
  ok?: boolean;
  isError?: boolean;
  [key: string]: unknown;
}

async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ raw: { isError?: boolean }; payload: ParsedToolResult }> {
  const raw = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: Array<{ type: string; text?: string }>;
  };
  const text = raw.content.find((item) => item.type === 'text')?.text;
  assert.ok(text, `${name} must return one JSON text content block`);
  return { raw, payload: JSON.parse(text) as ParsedToolResult };
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  assert.ok(value && typeof value === 'object', `${label} must be an object`);
  return value as Record<string, unknown>;
}

function asArray(value: unknown, label: string): Array<Record<string, unknown>> {
  assert.ok(Array.isArray(value), `${label} must be an array`);
  return value as Array<Record<string, unknown>>;
}

function assertOffsets(runtime: AtlasRuntime, result: Record<string, unknown>): void {
  const document = runtime.store.getDocument(String(result.documentId));
  assert.ok(document, `document ${String(result.documentId)} exists in the shared database`);
  assert.equal(document.contentVersion, result.documentVersion);
  assert.equal(
    document.content.slice(Number(result.startOffset), Number(result.endOffset)),
    result.text,
    'returned snippet must exactly address the original document content',
  );
}

test('independent stdio MCP client completes initialize, tools/list and all three tools', { timeout: 30_000 }, async () => {
  const seeded = await seedFixtureAtlas('mcp-basic');
  const connection = await connect(MCP_TEST_SERVER, seeded.dbPath);
  try {
    const server = connection.client.getServerVersion();
    assert.equal(server?.name, ATLAS_MCP_SERVER.name);
    assert.ok(connection.client.getServerCapabilities()?.tools);

    const listed = await connection.client.listTools();
    assert.deepEqual(
      listed.tools.map((item) => item.name).sort(),
      ['atlas_list', 'atlas_read', 'atlas_search'],
    );
    const searchTool = listed.tools.find((item) => item.name === 'atlas_search')!;
    assert.equal(searchTool.inputSchema.type, 'object');
    assert.deepEqual(searchTool.inputSchema.required, ['query']);
    assert.deepEqual(searchTool.inputSchema, atlasSearchInputSchema);
    assert.equal(asRecord(searchTool._meta, 'search meta').contractVersion, ATLAS_MCP_CONTRACT_VERSION);
    for (const item of listed.tools) {
      assert.equal(asRecord(item.annotations, 'annotations').readOnlyHint, true);
      assert.equal(asRecord(item._meta, 'tool meta').acl, 'none');
    }

    const discovery = await callTool(connection.client, 'atlas_list');
    assert.equal(discovery.raw.isError, undefined);
    assert.equal(discovery.payload.ok, true);
    assert.equal(discovery.payload.contractVersion, ATLAS_MCP_CONTRACT_VERSION);
    assert.deepEqual(discovery.payload.boundary, {
      mode: 'local-single-user',
      acl: 'none',
      note: 'Access is limited to active collections and documents in the explicitly configured local Atlas database. There is no multi-user ACL model.',
    });
    const collections = asArray(discovery.payload.collections, 'collections');
    assert.deepEqual(collections.map((item) => item.id).sort(), ['en-api', 'zh-ops']);
    assert.ok(collections.every((item) => item.documentCount === 2));

    const chinese = await callTool(connection.client, 'atlas_search', { query: '备份保留多少天' });
    assert.equal(chinese.raw.isError, undefined);
    const chineseResults = asArray(chinese.payload.results, 'results');
    assert.ok(chineseResults.some((item) => item.documentId === 'zh-backup'));
    for (const result of chineseResults) assertOffsets(seeded.runtime, result);
    const meta = asRecord(chinese.payload.meta, 'meta');
    assert.equal(meta.mode, 'hybrid');
    assert.equal(meta.limitSource, 'setting');
    assert.equal(asRecord(meta.index, 'index').stale, false);
    assert.deepEqual(meta.fusion, {
      method: 'rrf',
      rrfK: 60,
      candidateLimit: 40,
      weights: { lexical: 50, vector: 50 },
    });
    assert.deepEqual(meta.policy, {
      mode: 'hybrid',
      lexicalWeight: 50,
      vectorWeight: 50,
      rrfK: 60,
      candidateLimit: 40,
      defaultLimit: 8,
    });
    assert.deepEqual(meta.rerank, { configured: false, status: 'not_configured' });
    assert.deepEqual(meta.generation, { calls: 0 });
    assert.equal(typeof asRecord(meta.timings, 'timings').totalMs, 'number');
    assert.equal(asRecord(meta.limits, 'limits').snippetChars, 600);
    assert.ok(chineseResults.every((item) => typeof item.score === 'number'));

    const english = await callTool(connection.client, 'atlas_search', {
      query: 'webhook retry signing secret',
      scope: { type: 'collections', ids: ['en-api'] },
    });
    const englishResults = asArray(english.payload.results, 'results');
    assert.ok(englishResults.length > 0);
    assert.ok(englishResults.every((item) => item.collectionId === 'en-api'));
    assert.ok(englishResults.some((item) => item.documentId === 'en-webhook'));

    const mixed = await callTool(connection.client, 'atlas_search', { query: 'Webhook 429 备份' });
    const mixedResults = asArray(mixed.payload.results, 'results');
    assert.ok(mixedResults.some((item) => item.collectionId === 'zh-ops'));
    assert.ok(mixedResults.some((item) => item.collectionId === 'en-api'));
    for (let index = 1; index < mixedResults.length; index += 1) {
      assert.ok(Number(mixedResults[index - 1].score) >= Number(mixedResults[index].score));
    }

    const multi = await callTool(connection.client, 'atlas_search', {
      query: '备份 429',
      scope: { type: 'collections', ids: ['zh-ops', 'en-api'] },
      limit: 2,
    });
    const multiResults = asArray(multi.payload.results, 'results');
    assert.ok(multiResults.length <= 2);
    assert.ok(multiResults.every((item) => ['zh-ops', 'en-api'].includes(String(item.collectionId))));

    const top = chineseResults[0];
    const chunkRead = await callTool(connection.client, 'atlas_read', {
      document_id: top.documentId,
      chunk_id: top.chunkId,
      max_chars: 4_000,
    });
    assert.equal(chunkRead.payload.ok, true);
    const chunk = asRecord(chunkRead.payload.chunk, 'chunk');
    assert.equal(chunk.text, top.text);
    assert.deepEqual(asRecord(chunkRead.payload.range, 'range'), {
      startOffset: top.startOffset,
      endOffset: top.endOffset,
    });
    assert.equal(chunkRead.payload.nextOffset, null);
    assert.equal(chunkRead.payload.content, null);

    const documentRead = await callTool(connection.client, 'atlas_read', {
      document_id: 'zh-backup',
      max_chars: 5,
    });
    const originalContent = seeded.runtime.store.getDocument('zh-backup')!.content;
    assert.equal(documentRead.payload.content, originalContent.slice(0, 5));
    assert.equal(documentRead.payload.truncated, true);
    assert.deepEqual(asRecord(documentRead.payload.range, 'range'), { startOffset: 0, endOffset: 5 });
    const continuation = asRecord(documentRead.payload.continuation, 'continuation');
    assert.equal(continuation.tool, 'atlas_read');
    const continuationArgs = asRecord(continuation.arguments, 'continuation arguments');
    assert.equal(continuationArgs.start_offset, 5);
    assert.equal(continuationArgs.document_version, documentRead.payload.document && asRecord(documentRead.payload.document, 'document').contentVersion);
    const nextSegment = await callTool(connection.client, 'atlas_read', continuationArgs);
    assert.deepEqual(asRecord(nextSegment.payload.range, 'range'), {
      startOffset: 5,
      endOffset: originalContent.length,
    });
    assert.equal(nextSegment.payload.content, originalContent.slice(5));

    const firstReuse = await callTool(connection.client, 'atlas_search', {
      query: 'query-vector-reuse-unique-token',
      limit: 1,
    });
    const firstEmbedding = asRecord(asRecord(firstReuse.payload.meta, 'meta').embedding, 'embedding');
    assert.equal(firstEmbedding.providerRequests, 1);
    assert.equal(firstEmbedding.cacheHits, 0);
    const secondReuse = await callTool(connection.client, 'atlas_search', {
      query: 'query-vector-reuse-unique-token',
      limit: 1,
    });
    const secondEmbedding = asRecord(asRecord(secondReuse.payload.meta, 'meta').embedding, 'embedding');
    assert.equal(secondEmbedding.providerRequests, 0);
    assert.equal(secondEmbedding.textsSent, 0);
    assert.equal(secondEmbedding.cacheHits, 1);
  } finally {
    await connection.close();
    seeded.runtime.close();
  }
});

test('MCP returns structured errors for invalid scopes, arguments, ids and access states', { timeout: 30_000 }, async () => {
  const seeded = await seedFixtureAtlas('mcp-errors');
  const connection = await connect(MCP_TEST_SERVER, seeded.dbPath);
  try {
    const missingScope = await callTool(connection.client, 'atlas_search', {
      query: '备份',
      scope: { type: 'collections', ids: ['missing'] },
    });
    assert.equal(missingScope.raw.isError, true);
    assert.equal(missingScope.payload.ok, false);
    const missingError = asRecord(missingScope.payload.error, 'error');
    assert.equal(missingError.code, 'SCOPE_NOT_ACCESSIBLE');
    assert.deepEqual(asRecord(missingError.details, 'details').unavailable, [
      { id: 'missing', reason: 'not_found' },
    ]);

    const emptyScope = await callTool(connection.client, 'atlas_search', {
      query: '备份',
      scope: { type: 'collections', ids: [] },
    });
    assert.equal(emptyScope.raw.isError, true);
    assert.equal(asRecord(emptyScope.payload.error, 'error').code, 'INVALID_ARGUMENT');

    const badLimit = await callTool(connection.client, 'atlas_search', { query: '备份', limit: 0 });
    assert.equal(badLimit.raw.isError, true);
    assert.equal(asRecord(badLimit.payload.error, 'error').code, 'INVALID_ARGUMENT');

    const extraArgument = await callTool(connection.client, 'atlas_search', {
      query: '备份',
      collection: 'zh-ops',
    });
    assert.equal(extraArgument.raw.isError, true);
    assert.equal(asRecord(extraArgument.payload.error, 'error').code, 'INVALID_ARGUMENT');

    const unknownTool = await callTool(connection.client, 'atlas_write');
    assert.equal(unknownTool.raw.isError, true);
    assert.equal(asRecord(unknownTool.payload.error, 'error').code, 'INVALID_ARGUMENT');

    const missingDocument = await callTool(connection.client, 'atlas_read', { document_id: 'no-such-document' });
    assert.equal(missingDocument.raw.isError, true);
    assert.equal(asRecord(missingDocument.payload.error, 'error').code, 'NOT_FOUND');

    const conflictingOffset = await callTool(connection.client, 'atlas_read', {
      document_id: 'zh-backup',
      chunk_id: 'zh-backup#v1#c0',
      start_offset: 0,
    });
    assert.equal(conflictingOffset.raw.isError, true);
    assert.equal(asRecord(conflictingOffset.payload.error, 'error').code, 'INVALID_ARGUMENT');

    const outOfRangeOffset = await callTool(connection.client, 'atlas_read', {
      document_id: 'zh-backup',
      start_offset: 999_999,
      document_version: 1,
    });
    assert.equal(outOfRangeOffset.raw.isError, true);
    assert.equal(asRecord(outOfRangeOffset.payload.error, 'error').code, 'INVALID_ARGUMENT');

    seeded.runtime.manager.disableCollection('en-api');
    await runAllJobs(seeded.runtime);
    const disabledScope = await callTool(connection.client, 'atlas_search', {
      query: 'webhook',
      scope: { type: 'collections', ids: ['en-api'] },
    });
    assert.equal(disabledScope.raw.isError, true);
    assert.equal(asRecord(disabledScope.payload.error, 'error').code, 'SCOPE_NOT_ACCESSIBLE');
    assert.deepEqual(asRecord(asRecord(disabledScope.payload.error, 'error').details, 'details').unavailable, [
      { id: 'en-api', reason: 'disabled' },
    ]);
    const disabledGlobal = await callTool(connection.client, 'atlas_search', { query: 'webhook' });
    assert.ok(
      asArray(disabledGlobal.payload.results, 'results').every((item) => item.collectionId !== 'en-api'),
    );
    const discovery = await callTool(connection.client, 'atlas_list');
    assert.ok(asArray(discovery.payload.collections, 'collections').every((item) => item.id !== 'en-api'));
    seeded.runtime.manager.enableCollection('en-api');
    await runAllJobs(seeded.runtime);

    seeded.runtime.manager.disableDocument('en-rate');
    await runAllJobs(seeded.runtime);
    const disabledRead = await callTool(connection.client, 'atlas_read', { document_id: 'en-rate' });
    assert.equal(disabledRead.raw.isError, true);
    assert.equal(asRecord(disabledRead.payload.error, 'error').code, 'NOT_FOUND');
    const disabledSearch = await callTool(connection.client, 'atlas_search', { query: 'Retry-After 429' });
    assert.ok(asArray(disabledSearch.payload.results, 'results').every((item) => item.documentId !== 'en-rate'));
    seeded.runtime.manager.enableDocument('en-rate');
    await runAllJobs(seeded.runtime);
    assert.match(
      String((await callTool(connection.client, 'atlas_read', { document_id: 'en-rate' })).payload.content),
      /429/,
    );

    seeded.runtime.manager.deleteDocument('en-webhook');
    await runAllJobs(seeded.runtime);
    const deletedRead = await callTool(connection.client, 'atlas_read', { document_id: 'en-webhook' });
    assert.equal(deletedRead.raw.isError, true);
    assert.equal(asRecord(deletedRead.payload.error, 'error').code, 'NOT_FOUND');
    const deletedSearch = await callTool(connection.client, 'atlas_search', { query: 'Webhook signing secret' });
    assert.ok(asArray(deletedSearch.payload.results, 'results').every((item) => item.documentId !== 'en-webhook'));
  } finally {
    await connection.close();
    seeded.runtime.close();
  }
});

test('edited and stale chunks are not served; model mismatch fails only search', { timeout: 30_000 }, async () => {
  const seeded = await seedFixtureAtlas('mcp-stale');
  const original = await seeded.runtime.reader.search({ query: '备份保留多少天' });
  const hit = original.results.find((item) => item.documentId === 'zh-backup');
  assert.ok(hit);
  const staleChunkId = hit.chunkId;

  const connection = await connect(MCP_TEST_SERVER, seeded.dbPath);
  try {
    seeded.runtime.manager.editDocument('zh-backup', {
      content: '# 新备份策略\n\n数据库备份保留 60 天，离线副本保存四十五天。',
    });
    const staleSearch = await callTool(connection.client, 'atlas_search', { query: '备份 保留 天' });
    const staleMeta = asRecord(staleSearch.payload.meta, 'meta');
    assert.equal(asRecord(staleMeta.index, 'index').stale, true);
    assert.ok(asArray(staleSearch.payload.results, 'results').every((item) => item.documentId !== 'zh-backup'));
    const staleRead = await callTool(connection.client, 'atlas_read', {
      document_id: 'zh-backup',
      chunk_id: staleChunkId,
    });
    assert.equal(staleRead.raw.isError, true);
    assert.equal(asRecord(staleRead.payload.error, 'error').code, 'NOT_FOUND');

    await runAllJobs(seeded.runtime);
    const refreshed = await callTool(connection.client, 'atlas_search', { query: '备份保留 60 天' });
    const refreshedHit = asArray(refreshed.payload.results, 'results').find(
      (item) => item.documentId === 'zh-backup',
    );
    assert.ok(refreshedHit);
    assert.equal(refreshedHit.documentVersion, 2);
    assertOffsets(seeded.runtime, refreshedHit);
    const oldChunkRead = await callTool(connection.client, 'atlas_read', {
      document_id: 'zh-backup',
      chunk_id: staleChunkId,
    });
    assert.equal(oldChunkRead.raw.isError, true);
    assert.equal(asRecord(oldChunkRead.payload.error, 'error').code, 'NOT_FOUND');
  } finally {
    await connection.close();
  }

  const mismatched = await connect(MCP_PRODUCTION_SERVER, seeded.dbPath, {
    ATLAS_EMBED_PROVIDER: 'openai-compatible',
    ATLAS_ALLOW_CLOUD_TEXT_EGRESS: '1',
    ATLAS_OPENAI_BASE_URL: 'https://127.0.0.1:1/v1',
    ATLAS_OPENAI_API_KEY: 'sk-test-not-a-real-credential',
    ATLAS_OPENAI_EMBED_MODEL: 'mismatch-model',
    ATLAS_OPENAI_EMBED_DIM: '256',
  });
  try {
    const discovery = await callTool(mismatched.client, 'atlas_list');
    assert.equal(discovery.payload.ok, true);
    const read = await callTool(mismatched.client, 'atlas_read', { document_id: 'zh-backup' });
    assert.equal(read.payload.ok, true);
    const search = await callTool(mismatched.client, 'atlas_search', { query: '备份' });
    assert.equal(search.raw.isError, true);
    const error = asRecord(search.payload.error, 'error');
    assert.equal(error.code, 'INDEX_FINGERPRINT_MISMATCH');
    assert.equal(JSON.stringify(error).includes('sk-test'), false);
  } finally {
    await mismatched.close();
  }

  const noProvider = await connect(MCP_PRODUCTION_SERVER, seeded.dbPath);
  try {
    assert.equal((await callTool(noProvider.client, 'atlas_list')).payload.ok, true);
    assert.equal((await callTool(noProvider.client, 'atlas_read', { document_id: 'zh-backup' })).payload.ok, true);
    const denied = await callTool(noProvider.client, 'atlas_search', { query: '备份' });
    assert.equal(denied.raw.isError, true);
    assert.equal(asRecord(denied.payload.error, 'error').code, 'EMBEDDING_NOT_CONFIGURED');
  } finally {
    await noProvider.close();
  }

  const noEgress = await connect(MCP_PRODUCTION_SERVER, seeded.dbPath, {
    ATLAS_EMBED_PROVIDER: 'cloudflare',
    ATLAS_CF_ACCOUNT_ID: 'account',
    ATLAS_CF_API_TOKEN: 'token-value',
  });
  try {
    assert.equal((await callTool(noEgress.client, 'atlas_list')).payload.ok, true);
    assert.match(
      String((await callTool(noEgress.client, 'atlas_read', { document_id: 'zh-backup' })).payload.content),
      /60 天/,
    );
    const denied = await callTool(noEgress.client, 'atlas_search', { query: '备份' });
    assert.equal(denied.raw.isError, true);
    const error = asRecord(denied.payload.error, 'error');
    assert.equal(error.code, 'EMBEDDING_NOT_CONFIGURED');
    assert.match(String(error.message), /ATLAS_ALLOW_CLOUD_TEXT_EGRESS/);
    assert.equal(JSON.stringify(error).includes('token-value'), false);
  } finally {
    await noEgress.close();
    seeded.runtime.close();
  }
});

test('shared database supports concurrent stdio clients, management changes and reopen', { timeout: 30_000 }, async () => {
  const seeded = await seedFixtureAtlas('mcp-shared');
  const first = await connect(MCP_TEST_SERVER, seeded.dbPath);
  const second = await connect(MCP_TEST_SERVER, seeded.dbPath);
  try {
    const queries = ['备份 保留', 'webhook retry', 'rate limit 429', 'P1 告警', 'signing secret'];
    const runs = await Promise.all(
      queries.flatMap((query) => [
        callTool(first.client, 'atlas_search', { query }),
        callTool(second.client, 'atlas_search', { query }),
      ]),
    );
    assert.ok(runs.every((run) => run.raw.isError === undefined));
    const firstChinese = await callTool(first.client, 'atlas_search', { query: '备份 保留' });
    const secondChinese = await callTool(second.client, 'atlas_search', { query: '备份 保留' });
    assert.deepEqual(
      asArray(firstChinese.payload.results, 'results').map((item) => item.chunkId),
      asArray(secondChinese.payload.results, 'results').map((item) => item.chunkId),
    );

    const previousVersion = seeded.runtime.store.getDocument('en-rate')!.contentVersion;
    seeded.runtime.manager.editDocument('en-rate', {
      content: 'Rate limit is 429. Retry with header Retry-After. shared-reopen-token marks the new version.\nNew policy applies.',
    });
    await runAllJobs(seeded.runtime);

    for (const connection of [first, second]) {
      const hit = await callTool(connection.client, 'atlas_search', { query: 'shared-reopen-token' });
      const result = asArray(hit.payload.results, 'results').find((item) => item.documentId === 'en-rate');
      assert.ok(result);
      assert.equal(result.documentVersion, previousVersion + 1);
    }
  } finally {
    await first.close();
    await second.close();
    seeded.runtime.close();
  }

  const reopened = openAtlas({ dbPath: seeded.dbPath, provider: null });
  try {
    const rate = reopened.reader.read({ documentId: 'en-rate' });
    assert.match(String(rate.content), /shared-reopen-token/);
    assert.equal(reopened.reader.listCollections().length, 2);
  } finally {
    reopened.close();
  }

  const restarted = await connect(MCP_TEST_SERVER, seeded.dbPath);
  try {
    const hit = await callTool(restarted.client, 'atlas_search', { query: 'shared-reopen-token' });
    assert.ok(asArray(hit.payload.results, 'results').some((item) => item.documentId === 'en-rate'));
  } finally {
    await restarted.close();
  }
});

test('stdio stdout carries only MCP JSON-RPC and startup failures stay on stderr', { timeout: 30_000 }, async () => {
  const seeded = await seedFixtureAtlas('mcp-stdout');
  const child = spawn(process.execPath, [MCP_TEST_SERVER, '--db', seeded.dbPath], {
    env: cleanEnvironment(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdoutLines: string[] = [];
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const lines = readline.createInterface({ input: child.stdout });
  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for tools/list; stderr=${stderr}`)), 10_000);
    lines.on('line', (line) => {
      stdoutLines.push(line);
      try {
        const message = JSON.parse(line) as { id?: number };
        if (message.id === 2) {
          clearTimeout(timer);
          resolve();
        }
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'raw-stdio-client', version: '1.0.0' },
      },
    })}\n`,
  );
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
  try {
    await done;
    for (const line of stdoutLines) {
      const message = JSON.parse(line) as { jsonrpc?: string };
      assert.equal(message.jsonrpc, '2.0', `stdout line is a JSON-RPC frame: ${line}`);
    }
    const listMessage = JSON.parse(stdoutLines.at(-1)!) as {
      result: { tools: Array<{ name: string }> };
    };
    assert.deepEqual(
      listMessage.result.tools.map((item) => item.name).sort(),
      ['atlas_list', 'atlas_read', 'atlas_search'],
    );
    assert.match(stderr, /\[atlas-mcp\] ready/);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 3_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
    lines.close();
    seeded.runtime.close();
  }

  const missingDb = spawn(process.execPath, [MCP_PRODUCTION_SERVER], {
    env: cleanEnvironment(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let brokenStdout = '';
  let brokenStderr = '';
  missingDb.stdout.on('data', (chunk: Buffer) => {
    brokenStdout += chunk.toString();
  });
  missingDb.stderr.on('data', (chunk: Buffer) => {
    brokenStderr += chunk.toString();
  });
  const [code] = (await once(missingDb, 'exit')) as [number | null];
  assert.equal(code, 1);
  assert.equal(brokenStdout, '');
  assert.match(brokenStderr, /INVALID_ARGUMENT/);
  assert.match(brokenStderr, /explicit database location is required/);
});


test('MCP applies the shared persisted retrieval strategy and keeps model admission for vector/hybrid', { timeout: 30_000 }, async () => {
  const seeded = await seedFixtureAtlas('mcp-retrieval-policy');
  try {
    const lexicalPolicy = { ...DEFAULT_RETRIEVAL_POLICY, mode: 'lexical' as const, defaultLimit: 2 };
    seeded.runtime.manager.updateRetrievalPolicy(lexicalPolicy);

    const noProvider = await connect(MCP_PRODUCTION_SERVER, seeded.dbPath);
    try {
      const lexical = await callTool(noProvider.client, 'atlas_search', { query: '备份保留多少天' });
      assert.equal(lexical.raw.isError, undefined);
      const results = asArray(lexical.payload.results, 'results');
      assert.ok(results.length > 0 && results.length <= 2);
      const meta = asRecord(lexical.payload.meta, 'meta');
      assert.equal(meta.mode, 'lexical');
      assert.equal(meta.limit, 2);
      assert.equal(meta.limitSource, 'setting');
      assert.deepEqual(asRecord(meta.fusion, 'fusion').weights, { lexical: 100, vector: 0 });
      assert.equal(asRecord(meta.policy, 'policy').mode, 'lexical');
      const embedding = asRecord(meta.embedding, 'embedding');
      assert.equal(embedding.required, false);
      assert.equal(embedding.providerId, null);
      assert.equal(embedding.providerRequests, 0);
      assert.ok(results.every((item) => asRecord(item.ranks, 'ranks').vector === null));

      const explicit = await callTool(noProvider.client, 'atlas_search', {
        query: '备份保留多少天',
        limit: 1,
      });
      const explicitMeta = asRecord(explicit.payload.meta, 'meta');
      assert.equal(explicitMeta.limit, 1);
      assert.equal(explicitMeta.limitSource, 'caller');

      // Same stdio process observes a strategy change in the shared DB;
      // vector/hybrid still cannot bypass provider admission.
      seeded.runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'vector' });
      const deniedVector = await callTool(noProvider.client, 'atlas_search', { query: '备份保留多少天' });
      assert.equal(deniedVector.raw.isError, true);
      assert.equal(asRecord(deniedVector.payload.error, 'error').code, 'EMBEDDING_NOT_CONFIGURED');

      seeded.runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'hybrid' });
      const deniedHybrid = await callTool(noProvider.client, 'atlas_search', { query: '备份保留多少天' });
      assert.equal(deniedHybrid.raw.isError, true);
      assert.equal(asRecord(deniedHybrid.payload.error, 'error').code, 'EMBEDDING_NOT_CONFIGURED');
    } finally {
      await noProvider.close();
    }

    seeded.runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'lexical' });
    const missingEgress = await connect(MCP_PRODUCTION_SERVER, seeded.dbPath, {
      ATLAS_EMBED_PROVIDER: 'cloudflare',
      ATLAS_CF_ACCOUNT_ID: 'account',
      ATLAS_CF_API_TOKEN: 'token-value',
    });
    try {
      const lexical = await callTool(missingEgress.client, 'atlas_search', { query: '备份保留多少天' });
      assert.equal(lexical.raw.isError, undefined);
      seeded.runtime.manager.updateRetrievalPolicy({ ...DEFAULT_RETRIEVAL_POLICY, mode: 'hybrid' });
      const denied = await callTool(missingEgress.client, 'atlas_search', { query: '备份保留多少天' });
      assert.equal(denied.raw.isError, true);
      const error = asRecord(denied.payload.error, 'error');
      assert.equal(error.code, 'EMBEDDING_NOT_CONFIGURED');
      assert.match(String(error.message), /ATLAS_ALLOW_CLOUD_TEXT_EGRESS/);
      assert.equal(JSON.stringify(error).includes('token-value'), false);
    } finally {
      await missingEgress.close();
    }

    seeded.runtime.manager.updateRetrievalPolicy({
      ...DEFAULT_RETRIEVAL_POLICY,
      mode: 'vector',
      rrfK: 5,
      defaultLimit: 3,
    });
    const withProvider = await connect(MCP_TEST_SERVER, seeded.dbPath);
    try {
      const vector = await callTool(withProvider.client, 'atlas_search', { query: 'rate limit 429' });
      assert.equal(vector.raw.isError, undefined);
      const meta = asRecord(vector.payload.meta, 'meta');
      assert.equal(meta.mode, 'vector');
      assert.equal(meta.limit, 3);
      const fusion = asRecord(meta.fusion, 'fusion');
      assert.equal(fusion.rrfK, 5);
      assert.deepEqual(fusion.weights, { lexical: 0, vector: 100 });
      assert.ok(
        asArray(vector.payload.results, 'results').every(
          (item) => asRecord(item.ranks, 'ranks').lexical === null,
        ),
      );
    } finally {
      await withProvider.close();
    }
  } finally {
    seeded.runtime.close();
  }
});

test('version-bound MCP continuation refuses source edits, including chunk re-read and deletion', { timeout: 30_000 }, async () => {
  const seeded = await seedFixtureAtlas('mcp-continuation-version');
  const connection = await connect(MCP_TEST_SERVER, seeded.dbPath);
  try {
    const client = connection.client;
    const first = await callTool(client, 'atlas_read', { document_id: 'zh-backup', max_chars: 5 });
    const doc = asRecord(first.payload.document, 'document');
    const args = asRecord(asRecord(first.payload.continuation, 'continuation').arguments, 'arguments');
    assert.equal(args.document_version, doc.contentVersion);
    const next = await callTool(client, 'atlas_read', args);
    assert.equal(next.payload.ok, true);
    assert.equal(asRecord(next.payload.document, 'document').contentVersion, doc.contentVersion);
    const missingVersion = await callTool(client, 'atlas_read', { document_id: 'zh-backup', start_offset: 5 });
    assert.equal(missingVersion.raw.isError, true);
    assert.equal(asRecord(missingVersion.payload.error, 'error').code, 'INVALID_ARGUMENT');
    const search = await callTool(client, 'atlas_search', { query: '备份保留多少天' });
    const hit = asArray(search.payload.results, 'results').find(x => x.documentId === 'zh-backup')!;
    assert.ok(hit);
    const chunk = await callTool(client, 'atlas_read', {
      document_id: 'zh-backup', document_version: hit.documentVersion, chunk_id: hit.chunkId, max_chars: 1,
    });
    assert.equal(chunk.payload.truncated, true);
    const chunkArgs = asRecord(asRecord(chunk.payload.continuation, 'continuation').arguments, 'arguments');
    assert.equal(chunkArgs.document_version, hit.documentVersion);
    const fullChunk = await callTool(client, 'atlas_read', chunkArgs);
    assert.equal(fullChunk.payload.ok, true);
    assert.equal(fullChunk.payload.truncated, false);
    assert.equal(asRecord(fullChunk.payload.chunk, 'chunk').text, hit.text);
    seeded.runtime.manager.editDocument('zh-backup', { content: '更新后的备份策略，不得混入旧版本续读。' });
    for (const staleArgs of [args, chunkArgs, { document_id: 'zh-backup', document_version: doc.contentVersion }]) {
      const stale = await callTool(client, 'atlas_read', staleArgs);
      assert.equal(stale.raw.isError, true);
      assert.equal(asRecord(stale.payload.error, 'error').code, 'SOURCE_CHANGED');
      assert.equal(stale.payload.content, undefined);
      const details = asRecord(asRecord(stale.payload.error, 'error').details, 'details');
      assert.equal(details.expectedVersion, doc.contentVersion);
      assert.equal(details.currentVersion, Number(doc.contentVersion) + 1);
    }
    const current = await callTool(client, 'atlas_read', { document_id: 'zh-backup', max_chars: 5 });
    const currentArgs = asRecord(asRecord(current.payload.continuation, 'continuation').arguments, 'arguments');
    seeded.runtime.manager.deleteDocument('zh-backup');
    const deleted = await callTool(client, 'atlas_read', currentArgs);
    assert.equal(deleted.raw.isError, true);
    assert.equal(asRecord(deleted.payload.error, 'error').code, 'NOT_FOUND');
  } finally {
    await connection.close();
    seeded.runtime.close();
  }
});
