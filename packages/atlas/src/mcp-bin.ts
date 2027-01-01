#!/usr/bin/env node
import { failureDetail } from './errors.ts';
import { runAtlasMcpMain } from './mcp-main.ts';

runAtlasMcpMain().catch((error: unknown) => {
  // stdout is reserved for MCP JSON-RPC. Startup failures stay on stderr.
  const detail = failureDetail(error);
  process.stderr.write(`[atlas-mcp] startup failed: ${detail.code} ${detail.message}\n`);
  process.exitCode = 1;
});
