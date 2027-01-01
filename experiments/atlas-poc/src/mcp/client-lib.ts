import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { AtlasError } from '../errors.ts';

export interface AtlasClientHandle {
  client: Client;
  close(): Promise<void>;
}

export interface ConnectOptions {
  dbPath: string;
  engine?: string;
  /** Extra environment for the server process (credentials are inherited, not logged). */
  env?: Record<string, string>;
}

export async function connectAtlasClient(options: ConnectOptions): Promise<AtlasClientHandle> {
  const serverPath = path.join(import.meta.dirname, 'server.ts');
  const env: Record<string, string> = {};
  // Pass the process essentials and explicit Atlas configuration, not unrelated
  // application/provider credentials in the caller's environment.
  const essentials = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']);
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string' && (essentials.has(key.toUpperCase()) || key.startsWith('ATLAS_'))) env[key] = value;
  }
  env.ATLAS_POC_DB = options.dbPath;
  if (options.engine) env.ATLAS_POC_ENGINE = options.engine;
  Object.assign(env, options.env ?? {});

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env,
    stderr: 'inherit',
  });
  const client = new Client({ name: 'atlas-poc-client', version: '0.1.0' });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
    },
  };
}

interface TextContent {
  type: string;
  text?: string;
}

/** Call a tool and decode the JSON payload; MCP-level tool errors become AtlasError. */
export async function callToolJson<T>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content?: TextContent[];
  };
  const text = result.content?.find((item) => item.type === 'text')?.text;
  if (!text) throw new AtlasError('NOT_FOUND', `tool ${name} returned no text content`);
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AtlasError('NOT_FOUND', `tool ${name} returned non-JSON payload`, {
      preview: text.slice(0, 200),
    });
  }
  if (result.isError) {
    const error = payload as { code?: string; message?: string; details?: Record<string, unknown> };
    throw new AtlasError(
      (error.code as AtlasError['code']) ?? 'INVALID_ARGUMENT',
      error.message ?? 'tool call failed',
      error.details ?? {},
    );
  }
  return payload as T;
}
