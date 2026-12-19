#!/usr/bin/env node
import { runAtlasMcpMain } from '../../src/mcp-main.ts';
import { DeterministicTestProvider } from './providers.ts';

// Test-only launcher: production src/ has no deterministic model path. The
// server itself, stdio transport and SQLite index are the real implementation.
runAtlasMcpMain({ provider: new DeterministicTestProvider(256) }).catch((error: unknown) => {
  process.stderr.write(`[atlas-mcp-test] failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
