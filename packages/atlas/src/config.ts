import path from 'node:path';
import { AtlasError } from './errors.ts';

/**
 * Fixed chunking contract. The strategy id participates in the embedding and
 * index fingerprint, so a change cannot silently reuse an existing index.
 */
export const CHUNK_STRATEGY = {
  id: 'sentence-window-v1',
  maxChars: 240,
  overlapChars: 48,
} as const;

/** Bounded response sizes for the read-only consumption interface. */
export const SEARCH_LIMITS = {
  defaultResults: 5,
  maxResults: 20,
  defaultCandidates: 40,
  maxCandidates: 200,
  defaultReadChars: 4_000,
  maxReadChars: 12_000,
  snippetChars: 600,
} as const;

export const SUPPORTED_MEDIA_TYPES = ['text/markdown', 'text/plain'] as const;
export type SupportedMediaType = (typeof SUPPORTED_MEDIA_TYPES)[number];

/**
 * Management-only default collection for sources without an explicit
 * category. The id is stable across databases and process restarts. The
 * management layer initializes it idempotently; core Atlas opens remain
 * neutral so standalone CLI/MCP databases are not rewritten on open.
 */
export const UNCATEGORIZED_COLLECTION = {
  id: 'atlas-uncategorized',
  name: '未分类',
} as const;

export function isUncategorizedCollectionId(id: string): boolean {
  return id === UNCATEGORIZED_COLLECTION.id;
}

/** Explicit management import bounds. Content is user-supplied text only. */
export const DOCUMENT_LIMITS = {
  maxContentBytes: 2 * 1024 * 1024,
  maxContentChars: 1_000_000,
  maxBatchItems: 50,
  maxTitleChars: 300,
  maxFileNameChars: 255,
} as const;

/** Bounds for cursor-paginated management document lists. */
export const DOCUMENT_PAGE_LIMITS = {
  defaultLimit: 50,
  maxLimit: 200,
  maxQueryChars: 200,
} as const;

export interface DatabasePathOptions {
  dbPath?: string;
  dataDir?: string;
}

/**
 * Resolve the database location from explicit configuration only.
 *
 * Order: explicit argument, ATLAS_DB_PATH, explicit data directory,
 * ATLAS_DATA_DIR (database name `atlas.sqlite`). There is deliberately no
 * repository-relative or home-directory default: two Atlas processes must be
 * pointed at the same explicit database to share it.
 */
export function resolveDatabasePath(options: DatabasePathOptions = {}): string {
  const explicitDb = options.dbPath ?? process.env.ATLAS_DB_PATH;
  if (explicitDb && explicitDb.trim()) return path.resolve(explicitDb);

  const dataDir = options.dataDir ?? process.env.ATLAS_DATA_DIR;
  if (dataDir && dataDir.trim()) return path.resolve(dataDir, 'atlas.sqlite');

  throw new AtlasError(
    'INVALID_ARGUMENT',
    'an explicit database location is required (--db, --data-dir, ATLAS_DB_PATH or ATLAS_DATA_DIR)',
  );
}

export function mediaTypeForName(fileName: string): SupportedMediaType {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.md' || extension === '.markdown') return 'text/markdown';
  if (extension === '.txt') return 'text/plain';
  throw new AtlasError('INVALID_ARGUMENT', 'only Markdown (.md/.markdown) and TXT (.txt) documents are supported', {
    extension,
  });
}
