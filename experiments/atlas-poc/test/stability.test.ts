import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { pocRoot } from '../src/config.ts';
import { callToolJson, connectAtlasClient } from '../src/mcp/client-lib.ts';
import { AtlasStore } from '../src/store.ts';
import { prepareSeededDb, writeEvidence } from './helpers.ts';

const execFileAsync = promisify(execFile);

interface SearchPayload {
  results: Array<{ documentId: string; chunkId: string }>;
  meta: { embedding: { providerRequests: number } };
}

test('two MCP clients, one admin write, restart and crash recovery share one index', async () => {
  const { dbPath, dir } = await prepareSeededDb('stability', { engine: 'orama' });
  const clientA = await connectAtlasClient({ dbPath, engine: 'orama' });
  const clientB = await connectAtlasClient({ dbPath, engine: 'orama' });
  const evidence: Record<string, unknown> = { dbPath: path.relative(path.join(pocRoot, '../..'), dbPath) };

  try {
    const concurrentStarted = performance.now();
    const concurrent = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        (index % 2 === 0 ? clientA : clientB).client.callTool({
          name: 'atlas_search',
          arguments: {
            query: index % 2 === 0 ? 'how many webhook delivery attempts' : '备份保留多少天',
            limit: 5,
          },
        }),
      ),
    );
    const concurrentMs = performance.now() - concurrentStarted;
    assert.equal(concurrent.length, 12);
    const decoded = concurrent.map(
      (result) => JSON.parse((result as { content: Array<{ text: string }> }).content[0].text) as SearchPayload,
    );
    assert.ok(decoded.every((payload) => payload.results.length > 0));
    assert.equal(
      decoded.filter((payload) => payload.results.some((result) => result.documentId === 'en-api-webhook')).length,
      6,
    );
    assert.equal(
      decoded.filter((payload) => payload.results.some((result) => result.documentId === 'zh-ops-backup')).length,
      6,
    );
    evidence.concurrentSearches = {
      count: decoded.length,
      totalMs: Number(concurrentMs.toFixed(2)),
      errors: 0,
      consistent: true,
    };

    const newDocument = path.join(dir, 'live-import.md');
    fs.writeFileSync(
      newDocument,
      '新增的故障演练要求：每季度进行一次跨机房切换演练，演练记录保留两年。\n\n值班负责人需要在演练前确认依赖服务已经就绪。',
    );
    const adminPath = path.join(pocRoot, 'src/cli/admin.ts');
    const adminStarted = performance.now();
    const admin = await execFileAsync(
      process.execPath,
      [
        adminPath,
        'import',
        '--db',
        dbPath,
        '--collection',
        'zh-ops',
        '--id',
        'zh-ops-live-import',
        '--title',
        '故障演练新增要求',
        '--file',
        newDocument,
      ],
      { cwd: pocRoot, env: process.env },
    );
    const adminResult = JSON.parse(admin.stdout) as { corpusVersion: number; chunks: number };
    assert.ok(adminResult.chunks > 0);
    evidence.adminWrite = {
      process: 'separate node process (src/cli/admin.ts import)',
      exitCode: 0,
      corpusVersion: adminResult.corpusVersion,
      chunks: adminResult.chunks,
      totalMs: Number((performance.now() - adminStarted).toFixed(2)),
    };

    const visibilityStarted = performance.now();
    let seenByA = false;
    let seenByB = false;
    while (performance.now() - visibilityStarted < 5_000 && (!seenByA || !seenByB)) {
      if (!seenByA) {
        const response = await callToolJson<SearchPayload>(clientA.client, 'atlas_search', {
          query: '跨机房切换演练多久一次',
          limit: 5,
        });
        seenByA = response.results.some((result) => result.documentId === 'zh-ops-live-import');
      }
      if (!seenByB) {
        const response = await callToolJson<SearchPayload>(clientB.client, 'atlas_search', {
          query: '跨机房切换演练多久一次',
          limit: 5,
        });
        seenByB = response.results.some((result) => result.documentId === 'zh-ops-live-import');
      }
      if (!seenByA || !seenByB) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(seenByA, true, 'client A must see the admin write');
    assert.equal(seenByB, true, 'client B must see the admin write');
    evidence.writeVisibility = {
      seenByBothClients: true,
      ms: Number((performance.now() - visibilityStarted).toFixed(2)),
      mechanism: 'SQLite corpus_version checked before every Orama query; stale in-process index rebuilds',
    };

    await clientA.close();
    const restarted = await connectAtlasClient({ dbPath, engine: 'orama' });
    try {
      const afterRestart = await callToolJson<SearchPayload>(restarted.client, 'atlas_search', {
        query: '跨机房切换演练多久一次',
        limit: 5,
      });
      assert.ok(afterRestart.results.some((result) => result.documentId === 'zh-ops-live-import'));
      evidence.restart = { serverRestarted: true, newDocumentStillVisible: true };
    } finally {
      await restarted.close();
    }

    const crashWriter = path.join(pocRoot, 'test/helpers/crash-writer.ts');
    let crashSignal: string | null = null;
    try {
      await execFileAsync(process.execPath, [crashWriter], {
        cwd: pocRoot,
        env: { ...process.env, ATLAS_POC_DB: dbPath },
      });
    } catch (error) {
      crashSignal = (error as { signal?: string }).signal ?? null;
    }
    assert.equal(crashSignal, 'SIGKILL');

    const store = new AtlasStore(dbPath);
    try {
      assert.equal(store.getDocument('crash-partial-doc'), null, 'partial write must roll back');
      assert.equal(store.getChunk('crash-partial-chunk'), null);
      assert.equal(store.integrityCheck(), 'ok');
      const searchAfterCrash = await callToolJson<SearchPayload>(clientB.client, 'atlas_search', {
        query: '备份保留多少天',
        limit: 5,
      });
      assert.ok(searchAfterCrash.results.length > 0);
      evidence.crashRecovery = {
        writerSignal: crashSignal,
        partialDocumentVisible: false,
        integrityCheck: store.integrityCheck(),
        searchAfterCrash: true,
      };
    } finally {
      store.close();
    }
  } finally {
    await clientB.close().catch(() => undefined);
    await clientA.close().catch(() => undefined);
    writeEvidence('stability.json', evidence);
  }
});
