#!/usr/bin/env node
import { AtlasDatabase } from '../../src/db.ts';
import { AtlasStore } from '../../src/store.ts';

/**
 * Test-only helper: claim one index job in a separate process, then exit.
 * Used to prove that a claim made by another process can be recovered after
 * its lease expires without sharing in-process state.
 */
const args = process.argv.slice(2);
function flag(name: string): string {
  const index = args.indexOf(`--${name}`);
  const value = index >= 0 ? args[index + 1] : undefined;
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

const database = new AtlasDatabase({ dbPath: flag('db') });
try {
  const store = new AtlasStore(database);
  const job = store.claimNextJob({
    owner: flag('owner'),
    fingerprint: flag('fingerprint'),
    leaseMs: Number(flag('lease-ms')),
  });
  process.stdout.write(`${JSON.stringify({ jobId: job?.id ?? null, status: job?.status ?? null })}\n`);
} finally {
  database.close();
}
