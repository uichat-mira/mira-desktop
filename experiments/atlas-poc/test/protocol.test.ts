import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callToolJson, connectAtlasClient } from '../src/mcp/client-lib.ts';
import { appendEvidenceLog, prepareSeededDb, resetEvidenceLog } from './helpers.ts';

interface ListPayload {
  collections: Array<{ id: string; name: string; status: string; documentCount: number }>;
}

interface SearchPayload {
  results: Array<{
    chunkId: string;
    documentId: string;
    collectionId: string;
    startOffset: number;
    endOffset: number;
    text: string;
    truncated: boolean;
    score: number;
    ranks: { lexical: number | null; vector: number | null };
  }>;
  meta: {
    resolvedScope: { type: string; collectionIds: string[] };
    rerank: { configured: boolean; status: string };
    generation: { calls: number };
    fusion: { method: string; rrfK: number };
    embedding: { fingerprint: string; providerRequests: number; cacheHits: number };
  };
}

interface ReadPayload {
  document: { id: string; title: string; contentVersion: number };
  chunk: { id: string; startOffset: number; endOffset: number; text: string } | null;
  content: string | null;
  truncated: boolean;
  maxChars: number;
}

test('standard MCP client performs initialize, tools/list, list/search/read', async () => {
  resetEvidenceLog('mcp-call-log.jsonl');
  const { dbPath } = await prepareSeededDb('protocol');
  const handle = await connectAtlasClient({ dbPath, engine: 'fts5' });
  try {
    const serverInfo = handle.client.getServerVersion();
    assert.equal(serverInfo?.name, 'atlas-poc');
    assert.ok((handle.client.getServerCapabilities()?.tools));
    appendEvidenceLog('mcp-call-log.jsonl', {
      step: 'initialize',
      server: serverInfo,
      capabilities: handle.client.getServerCapabilities(),
    });

    const tools = await handle.client.listTools();
    assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
      'atlas_list',
      'atlas_read',
      'atlas_search',
    ]);
    appendEvidenceLog('mcp-call-log.jsonl', {
      step: 'tools/list',
      tools: tools.tools.map((tool) => tool.name),
    });

    const list = await callToolJson<ListPayload>(handle.client, 'atlas_list', {});
    assert.equal(list.collections.length, 3);
    assert.ok(list.collections.every((collection) => collection.status === 'active'));
    assert.ok(list.collections.every((collection) => collection.documentCount === 4));
    appendEvidenceLog('mcp-call-log.jsonl', {
      step: 'tools/call atlas_list',
      collections: list.collections.map((collection) => collection.id),
    });

    const search = await callToolJson<SearchPayload>(handle.client, 'atlas_search', {
      query: '备份保留多少天',
      scope: { type: 'collections', ids: ['zh-ops'] },
      limit: 3,
    });
    assert.ok(search.results.length > 0 && search.results.length <= 3);
    assert.equal(search.results[0].documentId, 'zh-ops-backup');
    assert.match(search.results[0].text, /保留 14 天/);
    assert.deepEqual(search.meta.rerank, { configured: false, status: 'not_configured' });
    assert.equal(search.meta.generation.calls, 0);
    assert.equal(search.meta.fusion.method, 'rrf');
    assert.ok(search.meta.embedding.fingerprint.startsWith('atlas-poc/deterministic/'));
    assert.ok(search.results.every((result) => result.text.length <= 600));
    assert.deepEqual(
      [...new Set(search.results.map((result) => result.collectionId))],
      ['zh-ops'],
    );
    appendEvidenceLog('mcp-call-log.jsonl', {
      step: 'tools/call atlas_search',
      scope: search.meta.resolvedScope,
      resultCount: search.results.length,
      topDocument: search.results[0].documentId,
      providerRequests: search.meta.embedding.providerRequests,
      cacheHits: search.meta.embedding.cacheHits,
      generationCalls: search.meta.generation.calls,
      rerank: search.meta.rerank,
    });

    const chunkId = search.results[0].chunkId;
    const readChunk = await callToolJson<ReadPayload>(handle.client, 'atlas_read', {
      document_id: 'zh-ops-backup',
      chunk_id: chunkId,
    });
    assert.equal(readChunk.chunk?.id, chunkId);
    assert.equal(readChunk.content, null);
    assert.ok(readChunk.chunk!.endOffset > readChunk.chunk!.startOffset);
    appendEvidenceLog('mcp-call-log.jsonl', {
      step: 'tools/call atlas_read chunk',
      documentId: readChunk.document.id,
      chunk: readChunk.chunk,
    });

    const full = await callToolJson<ReadPayload>(handle.client, 'atlas_read', {
      document_id: 'zh-ops-backup',
      max_chars: 12_000,
    });
    assert.ok(full.content && full.content.includes('保留 14 天'));
    const slice = full.content!.slice(
      readChunk.chunk!.startOffset,
      readChunk.chunk!.endOffset,
    );
    assert.equal(slice, readChunk.chunk!.text, 'chunk offsets must locate the original text');

    const bounded = await callToolJson<ReadPayload>(handle.client, 'atlas_read', {
      document_id: 'zh-ops-backup',
      max_chars: 40,
    });
    assert.equal(bounded.content?.length, 40);
    assert.equal(bounded.truncated, true);
    appendEvidenceLog('mcp-call-log.jsonl', {
      step: 'tools/call atlas_read bounds',
      maxChars: bounded.maxChars,
      contentLength: bounded.content?.length,
      truncated: bounded.truncated,
    });

    const overLimit = (await handle.client.callTool({
      name: 'atlas_search',
      arguments: { query: 'backup', limit: 50 },
    })) as { isError?: boolean };
    assert.equal(overLimit.isError, true, 'limit above the schema maximum must be rejected');
    const emptyDocument = (await handle.client.callTool({
      name: 'atlas_read',
      arguments: { document_id: '' },
    })) as { isError?: boolean };
    assert.equal(emptyDocument.isError, true, 'empty document_id must be rejected');
  } finally {
    await handle.close();
  }
});
