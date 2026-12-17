#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { chunkText } from '../../src/chunker.ts';
import { buildEmbeddingFingerprint, sha256Hex, type EmbeddingProvider } from '../../src/embeddings.ts';
import type { RetrievalPolicy } from '../../src/retrieval-policy.ts';
import { openAtlas } from '../../src/runtime.ts';
import type { SearchScope } from '../../src/reader.ts';
import { DeterministicTestProvider } from './providers.ts';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const fixtureRoot = path.join(repoRoot, 'experiments/atlas-poc/fixtures');
const artifactRoot = path.join(repoRoot, '.test-artifact/atlas/retrieval-benchmark');

interface CorpusFixture {
  version: number;
  collections: Array<{ id: string; name: string; description?: string; tags?: string[] }>;
  documents: Array<{ id: string; collectionId: string; title: string; sourcePath?: string; content: string }>;
}

interface QueryLabel {
  documentId: string;
  snippet: string;
  grade: number;
}

interface QueryFixture {
  id: string;
  query: string;
  language: string;
  scope: SearchScope;
  labels: QueryLabel[];
}

interface RecordingBatch {
  model: string;
  dimensions: number;
  latencyMs: number;
  source: string;
  texts: string[];
  vectors: string[];
}

const { values } = parseArgs({
  options: {
    corpus: { type: 'string' },
    queries: { type: 'string' },
    recordings: { type: 'string' },
    repeats: { type: 'string' },
  },
  strict: true,
  allowPositionals: false,
});

const corpusPath = path.resolve(values.corpus ?? path.join(fixtureRoot, 'corpus.json'));
const queriesPath = path.resolve(values.queries ?? path.join(fixtureRoot, 'queries.json'));
const recordingsPath = values.recordings ? path.resolve(values.recordings) : null;
const repeats = values.repeats === undefined ? 5 : Number(values.repeats);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
  throw new Error('--repeats must be an integer from 1 to 20');
}

const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8')) as CorpusFixture;
const queries = (JSON.parse(fs.readFileSync(queriesPath, 'utf8')) as { queries: QueryFixture[] }).queries;
if (!Array.isArray(corpus.documents) || !Array.isArray(queries) || queries.length === 0) {
  throw new Error('fixture must contain documents and at least one query');
}

class RecordedFixtureProvider implements EmbeddingProvider {
  readonly descriptor;
  readonly stats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  private readonly vectors = new Map<string, Float32Array>();
  readonly recordingSha256: string;
  readonly recordingBatches: number;

  constructor(file: string, expectedTexts: string[]) {
    const raw = fs.readFileSync(file, 'utf8');
    this.recordingSha256 = sha256Hex(raw);
    const batches = raw
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as RecordingBatch);
    const first = batches[0];
    if (
      !first ||
      !/^@cf\/[\w.-]+\/[\w.-]+$/.test(first.model) ||
      !Number.isInteger(first.dimensions) ||
      first.dimensions < 1 ||
      first.dimensions > 8192
    ) {
      throw new Error('invalid recording model or dimensions');
    }
    const expected = new Set(expectedTexts);
    for (const batch of batches) {
      if (
        batch.model !== first.model ||
        batch.dimensions !== first.dimensions ||
        batch.source !== 'Cloudflare authorized connector' ||
        !Number.isFinite(batch.latencyMs) ||
        batch.latencyMs < 0 ||
        !Array.isArray(batch.texts) ||
        !Array.isArray(batch.vectors) ||
        batch.texts.length !== batch.vectors.length
      ) {
        throw new Error('invalid recorded batch');
      }
      for (const [index, text] of batch.texts.entries()) {
        if (!expected.has(text) || this.vectors.has(text)) {
          throw new Error('unexpected or duplicate recorded fixture text');
        }
        const bytes = Buffer.from(batch.vectors[index], 'base64');
        if (bytes.length !== 4 * first.dimensions) throw new Error('recorded vector dimension mismatch');
        const vector = Float32Array.from({ length: first.dimensions }, (_, offset) => bytes.readFloatLE(offset * 4));
        const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
        if (!vector.every(Number.isFinite) || !Number.isFinite(norm) || norm === 0) {
          throw new Error('invalid recorded vector');
        }
        for (let offset = 0; offset < vector.length; offset += 1) vector[offset] /= norm;
        this.vectors.set(text, vector);
      }
    }
    if (this.vectors.size !== expected.size) throw new Error('recording does not cover all fixture texts');
    this.recordingBatches = batches.length;
    this.descriptor = {
      id: 'recorded-cloudflare',
      model: first.model,
      dimensions: first.dimensions,
      fingerprint: buildEmbeddingFingerprint({
        id: 'recorded-cloudflare',
        model: first.model,
        dimensions: first.dimensions,
      }),
    };
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    this.stats.providerRequests += 1;
    this.stats.textsSent += texts.length;
    return texts.map((text) => {
      const vector = this.vectors.get(text);
      if (!vector) throw new Error('recorded fixture text not found; no live inference is performed');
      return vector.slice();
    });
  }
}

const expectedTexts = [
  ...corpus.documents.flatMap((document) => chunkText(document.content).map((chunk) => chunk.text)),
  ...queries.map((query) => query.query),
];
const provider = recordingsPath
  ? new RecordedFixtureProvider(recordingsPath, expectedTexts)
  : new DeterministicTestProvider(Number(process.env.ATLAS_BENCH_DIM ?? '256'));
const recordedProvider = provider instanceof RecordedFixtureProvider ? provider : null;

const catalogRoot = path.join(artifactRoot, `run-${Date.now()}-${process.pid}`);
fs.mkdirSync(catalogRoot, { recursive: true });
const dbPath = path.join(catalogRoot, 'atlas.sqlite');
const runtime = openAtlas({ dbPath, provider });
const outputPath = path.join(artifactRoot, 'latest.json');
const markdownPath = path.join(artifactRoot, 'latest.md');

interface QueryMetrics {
  top1: number;
  top3: number;
  hit10: number;
  recall10: number;
  mrr: number;
  firstRelevantRank: number | null;
}

interface ConfigResult {
  name: string;
  policy: RetrievalPolicy;
  overall: Omit<QueryMetrics, 'firstRelevantRank'> & { p95Ms: number; p50Ms: number };
  byLanguage: Record<string, Omit<QueryMetrics, 'firstRelevantRank'>>;
  queryRequests: number;
  queries: Array<{
    id: string;
    query: string;
    language: string;
    metrics: QueryMetrics;
    chunkIds: string[];
    latencySamplesMs: number[];
  }>;
  fallbackExamples: Array<{
    queryId: string;
    query: string;
    baselineRank: number | null;
    currentRank: number | null;
  }>;
}

const CONFIGS: Array<{ name: string; policy: RetrievalPolicy }> = [
  {
    name: 'baseline-equal-k60',
    policy: {
      mode: 'hybrid',
      lexicalWeight: 50,
      vectorWeight: 50,
      rrfK: 60,
      candidateLimit: 50,
      defaultLimit: 10,
    },
  },
  {
    name: 'pure-vector',
    policy: {
      mode: 'vector',
      lexicalWeight: 50,
      vectorWeight: 50,
      rrfK: 60,
      candidateLimit: 50,
      defaultLimit: 10,
    },
  },
  {
    name: 'candidate-30-70-k5',
    policy: {
      mode: 'hybrid',
      lexicalWeight: 30,
      vectorWeight: 70,
      rrfK: 5,
      candidateLimit: 50,
      defaultLimit: 10,
    },
  },
];

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[index].toFixed(3));
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(4));
}

function rate(flags: boolean[]): number {
  if (flags.length === 0) return 0;
  return Number((flags.filter(Boolean).length / flags.length).toFixed(4));
}

function metricsFor(ranked: string[], relevant: Set<string>): QueryMetrics {
  const firstIndex = ranked.findIndex((chunkId) => relevant.has(chunkId));
  const top = ranked.slice(0, 10);
  const retrieved = top.filter((chunkId) => relevant.has(chunkId)).length;
  return {
    top1: ranked.length > 0 && relevant.has(ranked[0]) ? 1 : 0,
    top3: ranked.slice(0, 3).some((chunkId) => relevant.has(chunkId)) ? 1 : 0,
    hit10: firstIndex >= 0 && firstIndex < 10 ? 1 : 0,
    recall10: relevant.size === 0 ? 1 : retrieved / relevant.size,
    mrr: firstIndex >= 0 && firstIndex < 10 ? 1 / (firstIndex + 1) : 0,
    firstRelevantRank: firstIndex >= 0 ? firstIndex + 1 : null,
  };
}

function aggregate(metrics: QueryMetrics[]): Omit<QueryMetrics, 'firstRelevantRank'> {
  return {
    top1: rate(metrics.map((item) => item.top1 === 1)),
    top3: rate(metrics.map((item) => item.top3 === 1)),
    hit10: rate(metrics.map((item) => item.hit10 === 1)),
    recall10: mean(metrics.map((item) => item.recall10)),
    mrr: mean(metrics.map((item) => item.mrr)),
  };
}

const startedAt = new Date().toISOString();
const results: ConfigResult[] = [];
const baselineRanks = new Map<string, number | null>();
let chunkCount = 0;

try {
  for (const collection of corpus.collections) {
    runtime.manager.createCollection({
      id: collection.id,
      name: collection.name,
      description: collection.description,
      tags: collection.tags,
    });
  }
  for (const document of corpus.documents) {
    runtime.manager.importDocument({
      id: document.id,
      collectionId: document.collectionId,
      title: document.title,
      sourcePath: document.sourcePath ?? '',
      origin: 'upload',
      mediaType: (document.sourcePath ?? '').toLowerCase().endsWith('.txt') ? 'text/plain' : 'text/markdown',
      content: document.content,
    });
  }
  for (let iteration = 0; iteration < 1_000; iteration += 1) {
    const job = await runtime.manager.runNextJob();
    if (!job) break;
  }
  const generation = runtime.store.getActiveGeneration();
  if (!generation) throw new Error('benchmark index was not published');
  const chunkRows = runtime.database.db
    .prepare(
      `SELECT id, document_id, text FROM chunks WHERE generation_id = ? ORDER BY id`,
    )
    .all(generation.id) as Array<{ id: string; document_id: string; text: string }>;
  chunkCount = chunkRows.length;

  const relevantByQuery = new Map<string, Set<string>>();
  for (const query of queries) {
    const relevant = new Set<string>();
    for (const label of query.labels) {
      let matched = false;
      for (const chunk of chunkRows) {
        if (chunk.document_id === label.documentId && chunk.text.includes(label.snippet)) {
          relevant.add(chunk.id);
          matched = true;
        }
      }
      if (!matched) {
        throw new Error(`label snippet not found for ${query.id}: ${label.documentId} / ${label.snippet}`);
      }
    }
    relevantByQuery.set(query.id, relevant);
  }

  // Warm statement preparation / query-vector cache once before timed runs.
  runtime.manager.updateRetrievalPolicy(CONFIGS[0].policy);
  for (const query of queries) {
    await runtime.reader.search({ query: query.query, scope: query.scope, limit: 10 });
  }

  for (const config of CONFIGS) {
    runtime.manager.updateRetrievalPolicy(config.policy);
    const queryRuns: ConfigResult['queries'] = [];
    let queryRequests = 0;
    for (const query of queries) {
      const relevant = relevantByQuery.get(query.id)!;
      const latencySamples: number[] = [];
      let ranked: string[] = [];
      let firstRank: number | null = null;
      for (let repeat = 0; repeat < repeats; repeat += 1) {
        const statsBefore = runtime.provider!.stats;
        const started = performance.now();
        const response = await runtime.reader.search({
          query: query.query,
          scope: query.scope,
          limit: 10,
        });
        latencySamples.push(Number((performance.now() - started).toFixed(3)));
        const statsAfter = runtime.provider!.stats;
        queryRequests += statsAfter.providerRequests - statsBefore.providerRequests;
        if (repeat === 0) {
          ranked = response.results.map((result) => result.chunkId);
          const metrics = metricsFor(ranked, relevant);
          firstRank = metrics.firstRelevantRank;
        }
      }
      const metrics = metricsFor(ranked, relevant);
      if (config.name === CONFIGS[0].name) baselineRanks.set(query.id, firstRank);
      queryRuns.push({
        id: query.id,
        query: query.query,
        language: query.language,
        metrics,
        chunkIds: ranked,
        latencySamplesMs: latencySamples,
      });
    }
    const allMetrics = queryRuns.map((run) => run.metrics);
    const allSamples = queryRuns.flatMap((run) => run.latencySamplesMs);
    const languages = [...new Set(queryRuns.map((run) => run.language))];
    const byLanguage: ConfigResult['byLanguage'] = {};
    for (const language of languages) {
      byLanguage[language] = aggregate(
        queryRuns.filter((run) => run.language === language).map((run) => run.metrics),
      );
    }
    const fallbackExamples =
      config.name === CONFIGS[0].name
        ? []
        : queryRuns
            .filter((run) => {
              const baseline = baselineRanks.get(run.id) ?? null;
              const current = run.metrics.firstRelevantRank;
              if (baseline === current) return false;
              if (baseline === null) return false;
              return current === null || current > baseline;
            })
            .map((run) => ({
              queryId: run.id,
              query: run.query,
              baselineRank: baselineRanks.get(run.id) ?? null,
              currentRank: run.metrics.firstRelevantRank,
            }));
    results.push({
      name: config.name,
      policy: config.policy,
      overall: {
        ...aggregate(allMetrics),
        p50Ms: percentile(allSamples, 50),
        p95Ms: percentile(allSamples, 95),
      },
      byLanguage,
      queryRequests,
      queries: queryRuns,
      fallbackExamples,
    });
  }
} finally {
  runtime.close();
  fs.rmSync(catalogRoot, { recursive: true, force: true });
}

const header = {
  generatedAt: startedAt,
  baselineSha: execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  fixture: {
    corpusPath,
    queriesPath,
    corpusVersion: corpus.version,
    collections: corpus.collections.length,
    documents: corpus.documents.length,
    chunks: chunkCount,
    queries: queries.length,
    languages: queries.reduce<Record<string, number>>((counts, query) => {
      counts[query.language] = (counts[query.language] ?? 0) + 1;
      return counts;
    }, {}),
    note: 'Synthetic repository fixture; not the pilot 1,000-chunk/100-query cache and not a production quality sample.',
  },
  embedding: recordedProvider
    ? {
        mode: 'recorded-real-vectors-on-synthetic-fixture',
        providerId: provider.descriptor.id,
        model: provider.descriptor.model,
        dimensions: provider.descriptor.dimensions,
        fingerprint: provider.descriptor.fingerprint,
        recordingPath: recordingsPath,
        recordingSha256: recordedProvider.recordingSha256,
        recordingBatches: recordedProvider.recordingBatches,
        externalRequests: 0,
        note: 'Recorded Cloudflare vectors are replayed offline on the synthetic fixture; they are not the pilot corpus cache.',
      }
    : {
        mode: 'deterministic-synthetic',
        providerId: provider.descriptor.id,
        model: provider.descriptor.model,
        dimensions: provider.descriptor.dimensions,
        fingerprint: provider.descriptor.fingerprint,
        externalRequests: 0,
        note: 'Deterministic hash vectors only prove mechanics; they are not a model quality claim.',
      },
  parameters: {
    resultLimit: 10,
    candidateLimitPerPath: 50,
    repeats,
    rerank: 'not_configured',
    generationCalls: 0,
    configs: CONFIGS,
  },
  results,
};

const lines: string[] = [];
lines.push('# Atlas retrieval strategy benchmark (synthetic fixture)');
lines.push('');
lines.push(`- generated: ${header.generatedAt}`);
lines.push(`- baseline sha: ${header.baselineSha}`);
lines.push(`- node: ${header.node}; platform: ${header.platform}`);
lines.push(
  `- fixture: ${header.fixture.documents} docs, ${header.fixture.chunks} chunks, ${header.fixture.queries} queries (${JSON.stringify(header.fixture.languages)})`,
);
lines.push(`- embedding: ${header.embedding.mode} · ${header.embedding.model} · d${header.embedding.dimensions}`);
lines.push(`- external requests during benchmark: ${header.embedding.externalRequests}`);
lines.push('- parameters: per path candidates 50, return 10, rerank not_configured, generation calls 0');
lines.push(`- fixture note: ${header.fixture.note}`);
lines.push(`- embedding note: ${header.embedding.note}`);
lines.push('');
lines.push('| config | mode | weights | K | candidates | returned | Top1 | Top3 | Hit@10 | Recall@10 | MRR | P50 ms | P95 ms | query embed requests |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const result of results) {
  lines.push(
    `| ${result.name} | ${result.policy.mode} | ${result.policy.lexicalWeight}/${result.policy.vectorWeight} | ${result.policy.rrfK} | ${result.policy.candidateLimit} | ${result.policy.defaultLimit} | ${result.overall.top1.toFixed(3)} | ${result.overall.top3.toFixed(3)} | ${result.overall.hit10.toFixed(3)} | ${result.overall.recall10.toFixed(4)} | ${result.overall.mrr.toFixed(4)} | ${result.overall.p50Ms.toFixed(2)} | ${result.overall.p95Ms.toFixed(2)} | ${result.queryRequests} |`,
  );
}
lines.push('');
lines.push('By language:');
lines.push('');
lines.push('| config | language | Top1 | Top3 | Hit@10 | Recall@10 | MRR |');
lines.push('|---|---|---|---|---|---|---|');
for (const result of results) {
  for (const [language, metrics] of Object.entries(result.byLanguage)) {
    lines.push(
      `| ${result.name} | ${language} | ${metrics.top1.toFixed(3)} | ${metrics.top3.toFixed(3)} | ${metrics.hit10.toFixed(3)} | ${metrics.recall10.toFixed(4)} | ${metrics.mrr.toFixed(4)} |`,
    );
  }
}
lines.push('');
for (const result of results) {
  if (result.name === results[0].name) continue;
  lines.push(`Fallback examples for ${result.name} vs ${results[0].name} (first relevant chunk rank):`);
  if (result.fallbackExamples.length === 0) {
    lines.push('- none');
  } else {
    for (const example of result.fallbackExamples.slice(0, 10)) {
      lines.push(
        `- ${example.queryId}: "${example.query}" baseline=${example.baselineRank ?? 'miss'} -> current=${example.currentRank ?? 'miss'}`,
      );
    }
  }
  lines.push('');
}
fs.mkdirSync(artifactRoot, { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(header, null, 2)}\n`);
fs.writeFileSync(markdownPath, `${lines.join('\n')}\n`);
console.log(lines.join('\n'));
console.log(`\nwrote ${outputPath}`);
console.log(`wrote ${markdownPath}`);
