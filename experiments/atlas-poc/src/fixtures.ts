import fs from 'node:fs';
import path from 'node:path';
import { pocRoot } from './config.ts';
import type { AtlasService, DocumentInput } from './service.ts';
import type { SearchScope } from './service.ts';

export interface CorpusCollection {
  id: string;
  name: string;
  description?: string;
  tags?: string[];
}

export interface CorpusDocument extends DocumentInput {}

export interface CorpusFixture {
  version: number;
  collections: CorpusCollection[];
  documents: CorpusDocument[];
}

export interface QueryLabel {
  documentId: string;
  snippet: string;
  grade: number;
}

export interface QueryFixture {
  id: string;
  query: string;
  language: 'zh' | 'en' | 'mixed';
  scope: SearchScope;
  labels: QueryLabel[];
}

export interface QueriesFixture {
  version: number;
  queries: QueryFixture[];
}

const fixturesDir = path.join(pocRoot, 'fixtures');

export function loadCorpus(file = path.join(fixturesDir, 'corpus.json')): CorpusFixture {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as CorpusFixture;
}

export function loadQueries(file = path.join(fixturesDir, 'queries.json')): QueriesFixture {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as QueriesFixture;
}

export async function seedCorpus(service: AtlasService, corpus: CorpusFixture): Promise<{
  collections: number;
  documents: number;
  chunks: number;
  corpusVersion: number;
  providerRequests: number;
  textsSent: number;
  cacheHits: number;
  embeddingMs: number;
}> {
  for (const collection of corpus.collections) {
    service.ensureCollection(collection);
  }
  const result = await service.importDocuments(corpus.documents);
  return { collections: corpus.collections.length, ...result };
}
