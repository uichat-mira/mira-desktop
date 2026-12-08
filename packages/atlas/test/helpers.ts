import fs from 'node:fs';
import path from 'node:path';
import { openAtlas, type AtlasRuntime } from '../src/runtime.ts';
import type { EmbeddingProvider } from '../src/embeddings.ts';
import { DeterministicTestProvider } from './support/providers.ts';

export const repoRoot = path.resolve(import.meta.dirname, '../../..');
export const testArtifactRoot = path.join(repoRoot, '.test-artifact/atlas/tests');

export function freshDir(name: string): string {
  const dir = path.join(testArtifactRoot, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function freshDatabasePath(name: string): string {
  return path.join(freshDir(name), 'atlas.sqlite');
}

export function openTestAtlas(
  name: string,
  options: { provider?: EmbeddingProvider | null; dimensions?: number } = {},
): { runtime: AtlasRuntime; dbPath: string; provider: EmbeddingProvider } {
  const dbPath = freshDatabasePath(name);
  const provider =
    options.provider === undefined ? new DeterministicTestProvider(options.dimensions ?? 256) : options.provider;
  const runtime = openAtlas({ dbPath, provider });
  return {
    runtime,
    dbPath,
    provider: provider ?? new DeterministicTestProvider(options.dimensions ?? 256),
  };
}

export const FIXTURE_DOCUMENTS = [
  {
    id: 'zh-backup',
    collectionId: 'zh-ops',
    title: '数据库备份与恢复',
    sourcePath: 'fixtures/zh-backup.md',
    mediaType: 'text/markdown',
    content:
      '# 备份策略\r\n\r\n数据库备份保留 14 天。\r\n每周进行一次恢复演练。\r\n\r\n离线副本保存三十天。',
  },
  {
    id: 'zh-incident',
    collectionId: 'zh-ops',
    title: 'P1 告警响应',
    sourcePath: 'fixtures/zh-incident.txt',
    mediaType: 'text/plain',
    content: 'P1 告警响应：五分钟内确认，三十分钟内恢复。\r\n值班负责人需要通知业务方。',
  },
  {
    id: 'en-webhook',
    collectionId: 'en-api',
    title: 'Webhook delivery',
    sourcePath: 'fixtures/en-webhook.md',
    mediaType: 'text/markdown',
    content:
      '# Webhook delivery\n\nWebhook retry attempts: up to 5 attempts with exponential backoff.\nThe signing secret is rotated every 90 days.',
  },
  {
    id: 'en-rate',
    collectionId: 'en-api',
    title: 'Rate limiting',
    sourcePath: 'fixtures/en-rate.txt',
    mediaType: 'text/plain',
    content: 'Rate limit is 429. Clients must retry after the value in the Retry-After header.\nBurst traffic is capped per tenant.',
  },
] as const;

export function createFixtureCollections(runtime: AtlasRuntime): void {
  runtime.manager.createCollection({ id: 'zh-ops', name: '中文运维', tags: ['ops'], description: '中文运维资料' });
  runtime.manager.createCollection({ id: 'en-api', name: 'API Docs', tags: ['api'] });
}

export function importFixtureDocuments(runtime: AtlasRuntime): void {
  for (const document of FIXTURE_DOCUMENTS) {
    runtime.manager.importDocument({ ...document });
  }
}

export async function runAllJobs(runtime: AtlasRuntime): Promise<number> {
  let count = 0;
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const result = await runtime.manager.runNextJob({ owner: `test-${process.pid}-${iteration}` });
    if (!result) break;
    count += 1;
  }
  return count;
}

export async function seedFixtureAtlas(
  name: string,
  options: { dimensions?: number } = {},
): Promise<{ runtime: AtlasRuntime; dbPath: string; provider: EmbeddingProvider; jobs: number }> {
  const opened = openTestAtlas(name, options);
  createFixtureCollections(opened.runtime);
  importFixtureDocuments(opened.runtime);
  const jobs = await runAllJobs(opened.runtime);
  return { ...opened, jobs };
}

export function tableNames(runtime: AtlasRuntime): string[] {
  return (
    runtime.database.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

/** Virtual tables only; FTS5/vec0 shadow tables are implementation detail. */
export function virtualTableNames(runtime: AtlasRuntime): string[] {
  return (
    runtime.database.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}
