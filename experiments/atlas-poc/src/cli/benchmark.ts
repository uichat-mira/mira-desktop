#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot, resolveDataDir, SEARCH_LIMITS } from '../config.ts';
import { CachedEmbeddingProvider, DeterministicEmbeddingProvider, createEmbeddingFromEnv, sha256Hex } from '../embeddings.ts';
import { AtlasStore } from '../store.ts';
import { chunkText } from '../chunker.ts';
import { RecordedEmbeddingProvider } from './recorded-embeddings.ts';
import { loadCorpus, loadQueries, seedCorpus, type QueryFixture } from '../fixtures.ts';
import { openRuntime, type LexicalEngine } from '../runtime.ts';
import type { SearchMode, SearchScope } from '../service.ts';
import type { CandidateFilterTiming, VectorLayout } from '../vector-index.ts';

interface QueryMetrics {
  recall5: number;
  recall10: number;
  ndcg5: number;
  ndcg10: number;
}

interface QueryRun {
  id: string;
  language: string;
  latencyMs: number;
  latencySamples: number[];
  results: string[];
  providerRequests: number;
  cacheHits: number;
}

interface EvaluatedConfig {
  engine: LexicalEngine;
  layout: VectorLayout;
  mode: SearchMode;
  overall: QueryMetrics;
  byLanguage: Record<string, QueryMetrics>;
  latency: { p50: number; p95: number; samples: number };
  perQuery: QueryRun[];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[index].toFixed(3));
}

function recallAt(ranked: string[], relevant: Set<string>, k: number): number {
  if (relevant.size === 0) return 1;
  const top = ranked.slice(0, k);
  let hits = 0;
  for (const id of top) if (relevant.has(id)) hits += 1;
  return hits / relevant.size;
}

function ndcgAt(ranked: string[], grades: Map<string, number>, k: number): number {
  let dcg = 0;
  for (let index = 0; index < Math.min(k, ranked.length); index += 1) {
    const grade = grades.get(ranked[index]) ?? 0;
    dcg += (2 ** grade - 1) / Math.log2(index + 2);
  }
  const ideal = [...grades.values()].sort((left, right) => right - left).slice(0, k);
  let idcg = 0;
  ideal.forEach((grade, index) => {
    idcg += (2 ** grade - 1) / Math.log2(index + 2);
  });
  return idcg === 0 ? 0 : dcg / idcg;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(4));
}

function aggregate(runs: Array<{ metrics: QueryMetrics; latencySamples: number[] }>): {
  metrics: QueryMetrics;
  latency: { p50: number; p95: number; samples: number };
} {
  const samples = runs.flatMap(run => run.latencySamples);
  return {
    metrics: {
      recall5: mean(runs.map((run) => run.metrics.recall5)),
      recall10: mean(runs.map((run) => run.metrics.recall10)),
      ndcg5: mean(runs.map((run) => run.metrics.ndcg5)),
      ndcg10: mean(runs.map((run) => run.metrics.ndcg10)),
    },
    latency: {
      p50: percentile(samples, 50),
      p95: percentile(samples, 95),
      samples: samples.length,
    },
  };
}

function readVersion(name: string): string {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'experiments/atlas-poc/node_modules', name, 'package.json'), 'utf8'),
    ) as { version: string };
    return manifest.version;
  } catch {
    return 'unknown';
  }
}

function resetDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function fileBytes(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

const REPEATS = Number(process.env.ATLAS_BENCH_REPEATS ?? '4');
if (!Number.isInteger(REPEATS) || REPEATS < 1 || REPEATS > 20) throw new Error('ATLAS_BENCH_REPEATS must be in 1..20');
const live = process.env.ATLAS_BENCH_REAL === '1';
const recordedFile = process.env.ATLAS_BENCH_RECORDED_FILE;
if (live && recordedFile) throw new Error('live and recorded benchmarks are mutually exclusive');
const corpus = loadCorpus();
const queries = loadQueries().queries;
const recorded = recordedFile ? new RecordedEmbeddingProvider(recordedFile,
  [...corpus.documents.flatMap(doc => chunkText(doc.content).map(chunk => chunk.text)), ...queries.map(query => query.query)]) : null;
const real = live || recorded !== null;
const baseProvider = recorded ?? (live ? createEmbeddingFromEnv() : new DeterministicEmbeddingProvider(Number(process.env.ATLAS_BENCH_DIM ?? '256')));
if (real && baseProvider.descriptor.id === 'deterministic') throw new Error('ATLAS_BENCH_REAL=1 requires an explicitly configured real embedding provider');
const DIMENSIONS = baseProvider.descriptor.dimensions;
const engines: LexicalEngine[] = ['fts5', 'orama'];
const layouts: VectorLayout[] = ['shared', 'per-collection'];
const modess: SearchMode[] = ['hybrid', 'lexical', 'vector'];

const benchmarkDir = path.join(resolveDataDir(), real ? 'benchmark-real-' + sha256Hex(baseProvider.descriptor.fingerprint).slice(0, 12) : 'benchmark');
resetDir(benchmarkDir);
// Share the exact returned real vectors across all four comparisons. Each
// configuration retains its own storage/index; the common cache is only for
// this synthetic-fixture benchmark, not a second product knowledge engine.
const commonCache = real ? new AtlasStore(path.join(benchmarkDir, 'common-embedding-cache.sqlite')) : null;
const commonProvider = commonCache ? new CachedEmbeddingProvider(baseProvider, commonCache) : null;

const results: {
  configs: EvaluatedConfig[];
  filtering: Array<{
    engine: LexicalEngine;
    layout: VectorLayout;
    timing: CandidateFilterTiming;
    p50: number;
    p95: number;
  }>;
  builds: Array<{
    engine: LexicalEngine;
    layout: VectorLayout;
    buildMs: number;
    chunks: number;
    dbBytes: number;
    walBytes: number;
    oramaSnapshotBytes: number;
    oramaStats: Record<string, number>;
    seed: Record<string, number>;
  }>;
  warmups: Array<{
    engine: LexicalEngine;
    layout: VectorLayout;
    firstQueryMs: number;
    coldProviderRequests: number;
    coldCacheHits: number;
  }>;
  integrity: Record<string, string>;
} = { configs: [], filtering: [], builds: [], warmups: [], integrity: {} };

function relevantFor(fixture: QueryFixture, chunks: Array<{ id: string; document_id: string; text: string }>): {
  ids: Set<string>;
  grades: Map<string, number>;
} {
  const ids = new Set<string>();
  const grades = new Map<string, number>();
  for (const label of fixture.labels) {
    let matched = false;
    for (const chunk of chunks) {
      if (chunk.document_id !== label.documentId) continue;
      if (!chunk.text.includes(label.snippet)) continue;
      matched = true;
      ids.add(chunk.id);
      grades.set(chunk.id, Math.max(grades.get(chunk.id) ?? 0, label.grade));
    }
    if (!matched) {
      throw new Error(
        `label snippet not found for query ${fixture.id}: ${label.documentId} / ${label.snippet}`,
      );
    }
  }
  return { ids, grades };
}

const startedAt = new Date().toISOString();

for (const engine of engines) {
  for (const layout of layouts) {
    const dbPath = path.join(benchmarkDir, `${engine}-${layout}.sqlite`);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const runtime = openRuntime({
      dbPath,
      engine,
      layout,
      provider: commonProvider ?? new DeterministicEmbeddingProvider(DIMENSIONS),
    });
    try {
      const buildStarted = performance.now();
      const seed = await seedCorpus(runtime.service, corpus);
      const buildMs = performance.now() - buildStarted;
      const chunks = runtime.store.allChunks();

      // Warm-up loads Orama and fills the query-embedding cache.
      const coldBefore = runtime.provider.stats;
      const firstStarted = performance.now();
      for (const fixture of queries) {
        await runtime.service.search({
          query: fixture.query,
          scope: fixture.scope,
          limit: 10,
        });
      }
      const firstQueryMs = performance.now() - firstStarted;
      const coldAfter = runtime.provider.stats;
      results.warmups.push({
        engine,
        layout,
        firstQueryMs: Number(firstQueryMs.toFixed(3)),
        coldProviderRequests: coldAfter.providerRequests - coldBefore.providerRequests,
        coldCacheHits: coldAfter.cacheHits - coldBefore.cacheHits,
      });

      for (const mode of modess) {
        const runs: QueryRun[] = [];
        for (const fixture of queries) {
          const relevant = relevantFor(fixture, chunks);
          const evaluated: Array<{ latencyMs: number; results: string[]; providerRequests: number; cacheHits: number }> = [];
          for (let repeat = 0; repeat < REPEATS; repeat += 1) {
            const before = runtime.provider.stats;
            const started = performance.now();
            const response = await runtime.service.search({
              query: fixture.query,
              scope: fixture.scope as SearchScope,
              limit: 10,
              mode,
            });
            const latencyMs = performance.now() - started;
            const after = runtime.provider.stats;
            evaluated.push({
              latencyMs,
              results: response.results.map((result) => result.chunkId),
              providerRequests: after.providerRequests - before.providerRequests,
              cacheHits: after.cacheHits - before.cacheHits,
            });
          }
          const first = evaluated[0];
          runs.push({
            id: fixture.id,
            language: fixture.language,
            latencyMs: mean(evaluated.map((run) => run.latencyMs)),
            latencySamples: evaluated.map(run => Number(run.latencyMs.toFixed(3))),
            results: first.results,
            providerRequests: evaluated.reduce((sum, run) => sum + run.providerRequests, 0),
            cacheHits: evaluated.reduce((sum, run) => sum + run.cacheHits, 0),
          });
          // Stash per-query metrics via aggregate below.
          void relevant;
        }

        const withMetrics = runs.map((run) => {
          const fixture = queries.find((candidate) => candidate.id === run.id)!;
          const relevant = relevantFor(fixture, chunks);
          return {
            ...run,
            metrics: {
              recall5: recallAt(run.results, relevant.ids, 5),
              recall10: recallAt(run.results, relevant.ids, 10),
              ndcg5: ndcgAt(run.results, relevant.grades, 5),
              ndcg10: ndcgAt(run.results, relevant.grades, 10),
            },
          };
        });
        const overall = aggregate(withMetrics);
        const languages = [...new Set(withMetrics.map((run) => run.language))];
        const byLanguage: Record<string, QueryMetrics> = {};
        for (const language of languages) {
          byLanguage[language] = aggregate(withMetrics.filter((run) => run.language === language)).metrics;
        }
        results.configs.push({
          engine,
          layout,
          mode,
          overall: overall.metrics,
          byLanguage,
          latency: overall.latency,
          perQuery: withMetrics.map((run) => ({
            id: run.id,
            language: run.language,
            latencyMs: Number(run.latencyMs.toFixed(3)),
            latencySamples: run.latencySamples,
            results: run.results,
            providerRequests: run.providerRequests,
            cacheHits: run.cacheHits,
          })),
        });
      }

      for (const timing of ['prefilter', 'postfilter'] as CandidateFilterTiming[]) {
        const latencies: number[] = [];
        for (const fixture of queries) {
          const started = performance.now();
          await runtime.service.search({
            query: fixture.query,
            scope: fixture.scope,
            limit: 10,
            candidateTiming: timing,
          });
          latencies.push(performance.now() - started);
        }
        results.filtering.push({
          engine,
          layout,
          timing,
          p50: percentile(latencies, 50),
          p95: percentile(latencies, 95),
        });
      }

      runtime.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      results.builds.push({
        engine,
        layout,
        buildMs: Number(buildMs.toFixed(3)),
        chunks: chunks.length,
        dbBytes: fileBytes(dbPath),
        walBytes: fileBytes(`${dbPath}-wal`),
        oramaSnapshotBytes: fileBytes(`${dbPath}.orama-index.json`),
        oramaStats: runtime.lexicalIndex.stats(),
        seed: seed as unknown as Record<string, number>,
      });
      results.integrity[`${engine}-${layout}`] = runtime.store.integrityCheck();
    } finally {
      runtime.close();
    }
  }
}

commonCache?.close();

const sqliteVersion = (() => {
  const runtime = openRuntime({ dbPath: path.join(benchmarkDir, 'fts5-shared.sqlite'), engine: 'fts5', provider: baseProvider });
  const row = runtime.store.db.prepare('SELECT sqlite_version() AS v, vec_version() AS vec').get() as {
    v: string;
    vec: string;
  };
  runtime.close();
  return row;
})();

const evidence = {
  generatedAt: startedAt,
  baseline: {
    sha: execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim(),
    branch: execSync('git rev-parse --abbrev-ref HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    sqlite: sqliteVersion.v,
    sqliteVec: sqliteVersion.vec,
    packages: {
      '@modelcontextprotocol/sdk': readVersion('@modelcontextprotocol/sdk'),
      '@orama/orama': readVersion('@orama/orama'),
      'sqlite-vec': readVersion('sqlite-vec'),
      zod: readVersion('zod'),
    },
  },
  setup: {
    fixtureVersion: corpus.version,
    collections: corpus.collections.length,
    documents: corpus.documents.length,
    queries: queries.length,
    queryLanguages: queries.reduce<Record<string, number>>((accumulator, query) => {
      accumulator[query.language] = (accumulator[query.language] ?? 0) + 1;
      return accumulator;
    }, {}),
    embeddingProvider: real ? baseProvider.descriptor.id + '/' + baseProvider.descriptor.model + ' (real model on synthetic fixtures)' : 'deterministic/hash-token-v1 (synthetic; NOT a real model quality claim)',
    embeddingFingerprint: baseProvider.descriptor.fingerprint,
    sharedRealVectors: real,
    embeddingExecution: recorded ? 'recorded-provider-vectors' : live ? 'live-provider' : 'deterministic',
    collectionEvidence: recorded?.collectionEvidence ?? null,
    embeddingDimensions: DIMENSIONS,
    chunkStrategy: 'sentence-window-v1 max=240 overlap=48',
    fusion: 'RRF k=60',
    rerank: 'not_configured',
    generationCalls: 0,
    repeats: REPEATS,
    resultLimit: 10,
    candidateLimit: Math.min(Math.max(10 * 5, SEARCH_LIMITS.defaultCandidates), 200),
  },
  builds: results.builds,
  warmups: results.warmups,
  filtering: results.filtering,
  configs: results.configs,
  integrity: results.integrity,
  cost: {
    currency: null,
    basis: recorded ? 'Real vectors collected separately via authorized Cloudflare connector; local benchmark performs no external requests. Actual billing not available.' : live ? 'Real provider request and text counts; actual billing and token charges require provider usage evidence.' : 'Deterministic fixture run; no external requests or model charge.',
    actualExternalRequests: live ? baseProvider.stats.providerRequests : 0,
    actualExternalTexts: live ? baseProvider.stats.textsSent : 0,
    recordedCollectionRequests: recorded?.collectionEvidence.requests ?? 0,
    recordedCollectionTexts: recorded?.collectionEvidence.texts ?? 0,
    warmProviderRequests: results.configs.reduce(
      (sum, config) => sum + config.perQuery.reduce((inner, run) => inner + run.providerRequests, 0),
      0,
    ),
    generationCalls: 0,
  },
};

const evidenceDir = real ? path.join(benchmarkDir, 'evidence') : path.join(import.meta.dirname, '../../evidence');
fs.mkdirSync(evidenceDir, { recursive: true });
fs.writeFileSync(path.join(evidenceDir, 'benchmark.json'), `${JSON.stringify(evidence, null, 2)}\n`);

function formatMetrics(metrics: QueryMetrics): string {
  return `R@5=${metrics.recall5.toFixed(3)} R@10=${metrics.recall10.toFixed(3)} nDCG@5=${metrics.ndcg5.toFixed(3)} nDCG@10=${metrics.ndcg10.toFixed(3)}`;
}

const lines: string[] = [];
lines.push(real ? '# ATLAS-01 real-model benchmark on synthetic fixtures' : '# ATLAS-01 offline benchmark summary');
lines.push('');
lines.push(`- generated: ${startedAt}`);
lines.push(`- baseline sha: ${evidence.baseline.sha}`);
lines.push(`- node: ${evidence.baseline.node}; sqlite: ${sqliteVersion.v}; sqlite-vec: ${sqliteVersion.vec}`);
lines.push('- embedding: ' + evidence.setup.embeddingProvider);
lines.push('- external embedding requests during benchmark: ' + evidence.cost.actualExternalRequests + '; texts: ' + evidence.cost.actualExternalTexts);
if (recorded) lines.push('- recorded Cloudflare batches: ' + recorded.collectionEvidence.requests + '; texts: ' + recorded.collectionEvidence.texts + '; local timings exclude cloud inference');
lines.push('- rerank: not configured; generation calls: 0');
lines.push('');
lines.push('| engine | layout | mode | R@5 | R@10 | nDCG@5 | nDCG@10 | P50 ms | P95 ms |');
lines.push('|---|---|---|---|---|---|---|---|---|');
for (const config of evidence.configs) {
  lines.push(
    `| ${config.engine} | ${config.layout} | ${config.mode} | ${config.overall.recall5.toFixed(3)} | ${config.overall.recall10.toFixed(3)} | ${config.overall.ndcg5.toFixed(3)} | ${config.overall.ndcg10.toFixed(3)} | ${config.latency.p50.toFixed(2)} | ${config.latency.p95.toFixed(2)} |`,
  );
}
lines.push('');
lines.push('| engine | layout | build ms | db bytes | wal bytes | orama snapshot bytes |');
lines.push('|---|---|---|---|---|---|');
for (const build of evidence.builds) {
  lines.push(
    `| ${build.engine} | ${build.layout} | ${build.buildMs.toFixed(1)} | ${build.dbBytes} | ${build.walBytes} | ${build.oramaSnapshotBytes} |`,
  );
}
lines.push('');
lines.push('| engine | layout | filter timing | P50 ms | P95 ms |');
lines.push('|---|---|---|---|---|');
for (const filtering of evidence.filtering) {
  lines.push(
    `| ${filtering.engine} | ${filtering.layout} | ${filtering.timing} | ${filtering.p50.toFixed(2)} | ${filtering.p95.toFixed(2)} |`,
  );
}
lines.push('');
lines.push('Per-language hybrid results:');
for (const config of evidence.configs.filter((candidate) => candidate.mode === 'hybrid')) {
  for (const [language, metrics] of Object.entries(config.byLanguage)) {
    lines.push(`- ${config.engine}/${config.layout}/${language}: ${formatMetrics(metrics)}`);
  }
}
lines.push('');
fs.writeFileSync(path.join(evidenceDir, 'benchmark-summary.md'), lines.join('\n'));

console.log(lines.join('\n'));
console.log(`\nwrote ${path.join(evidenceDir, 'benchmark.json')}`);
