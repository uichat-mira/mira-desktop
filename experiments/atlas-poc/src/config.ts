import path from 'node:path';

/** Repository root, resolved from experiments/atlas-poc/src. */
export const repoRoot = path.resolve(import.meta.dirname, '../../..');
export const pocRoot = path.resolve(import.meta.dirname, '..');

/** Local POC artifacts live outside business data, per repository AGENTS.md. */
export function resolveDataDir(): string {
  return process.env.ATLAS_POC_DATA_DIR ?? path.join(repoRoot, '.test-artifact/atlas-poc');
}

export function resolveDbPath(): string {
  return process.env.ATLAS_POC_DB ?? path.join(resolveDataDir(), 'atlas.sqlite');
}

/**
 * Fixed chunking contract. The strategy id is part of the embedding/index
 * fingerprint so a changed chunker cannot silently reuse an existing index.
 */
export const CHUNK_STRATEGY = {
  id: 'sentence-window-v1',
  maxChars: 240,
  overlapChars: 48,
} as const;

/** Hard caps that keep MCP responses bounded. */
export const SEARCH_LIMITS = {
  defaultResults: 8,
  maxResults: 20,
  defaultCandidates: 40,
  maxReadChars: 12_000,
  defaultReadChars: 4_000,
} as const;
