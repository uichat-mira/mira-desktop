import fs from 'node:fs';
import path from 'node:path';
import { pocRoot, resolveDataDir } from '../src/config.ts';
import { DeterministicEmbeddingProvider } from '../src/embeddings.ts';
import { loadCorpus, seedCorpus } from '../src/fixtures.ts';
import { openRuntime, type LexicalEngine } from '../src/runtime.ts';

export const evidenceDir = path.join(pocRoot, 'evidence');

export function freshDir(name: string): string {
  const dir = path.join(resolveDataDir(), 'tests', name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function prepareSeededDb(
  name: string,
  options: { engine?: LexicalEngine; layout?: 'shared' | 'per-collection' } = {},
): Promise<{ dbPath: string; dir: string }> {
  const dir = freshDir(name);
  const dbPath = path.join(dir, 'atlas.sqlite');
  const runtime = openRuntime({
    dbPath,
    engine: options.engine ?? 'fts5',
    layout: options.layout ?? 'shared',
    provider: new DeterministicEmbeddingProvider(256),
  });
  try {
    await seedCorpus(runtime.service, loadCorpus());
  } finally {
    runtime.close();
  }
  return { dbPath, dir };
}

export function writeEvidence(name: string, payload: unknown): void {
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, name), `${JSON.stringify(payload, null, 2)}\n`);
}

export function appendEvidenceLog(name: string, entry: Record<string, unknown>): void {
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.appendFileSync(path.join(evidenceDir, name), `${JSON.stringify(entry)}\n`);
}

export function resetEvidenceLog(name: string): void {
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(evidenceDir, name), '');
}
