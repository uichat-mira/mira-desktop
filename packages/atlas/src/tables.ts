import { sha256Hex } from './embeddings.ts';

function suffix(generationId: string): string {
  return sha256Hex(generationId).slice(0, 16);
}

/** Physical FTS5 table owned by one index generation. */
export function ftsTableName(generationId: string): string {
  return `fts_g_${suffix(generationId)}`;
}

/** Physical sqlite-vec table owned by one index generation. */
export function vectorTableName(generationId: string): string {
  return `vec_g_${suffix(generationId)}`;
}
