import { z } from "zod";
import type { ToolAnnotations } from "@ui-chat-mira/core/tool-risk";
import { getSqlite } from "@/db";
import { mcpBadRequest, mcpInternalError, mcpNotFound } from "../tools/core/errors.js";
import type { ToolDefinition, ToolImplementation } from "../tools/core/definitions.js";
import {
  getToolImplementation,
  listToolDefinitions,
  registerTool,
  unregisterTool,
} from "../harness/registry.js";
import { McpClient, StdioTransport, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { isDeepStrictEqual } from "node:util";
import { oauthConfig, readOAuthOptions } from "./oauth-options.js";
import { assertOwner, cancelSignIn, oauthOwner, oauthProvider, validateOAuthUrl } from "./oauth.js";
import { createHash, randomUUID } from "node:crypto";
import { redactSensitiveValue } from "../tools/core/redaction.js";
import { deriveProjectedToolId } from "./external-tool-adapter.js";

import { callFailure, connectorSummary, createClient, negotiate, normalizeDiscoveredTools, projectTool, toolResult } from "./client.js";
import { builtinBinding, eligibleBuiltins, type BuiltinScope } from "./builtin.js";
const DISCLAIMER_TEXT_HASH = "external-mcp-disclaimer-v1";

export type ExternalMcpTransportKind = "streamable-http" | "stdio";
export type ExternalMcpServerStatus = "configured" | "connected" | "failed";
export type ExternalMcpAuthType = "none" | "bearer";

export type ExternalMcpTransportConfig =
  | {
      kind: "streamable-http";
      url: string;
    }
  | {
      kind: "stdio";
      command: string;
      args?: string[];
    };

export interface CreateExternalMcpServerInput {
  id?: string;
  registryUrl?: string;
  packageName?: string;
  documentationUrl?: string;
  repositoryUrl?: string;
  displayName: string;
  description?: string;
  version?: string;
  transport: ExternalMcpTransportConfig;
  disclaimerAccepted: boolean;
  disclaimerTextHash?: string;
}

export interface ExternalMcpDiscoveredTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  projectedCapabilityId: string;
}

export interface ExternalMcpConfigField {
  key: string;
  label: string;
  type: "text" | "password" | "url" | "number" | "json";
  required: boolean;
  secret?: boolean;
  placeholder?: string;
  description?: string;
  defaultValue?: unknown;
}

export interface ExternalMcpConfigSchemaResolution {
  fields: ExternalMcpConfigField[];
  completeness: "known-partial" | "known-good" | "unknown";
  sources: Array<"preset" | "server-self-describe" | "manual">;
  notes?: string[];
}

export interface ExternalMcpServerConfigRecord {
  endpointUrl?: string;
  command?: string;
  argsText?: string;
  packageName?: string;
  cwd?: string;
  envJson?: string;
  authType: ExternalMcpAuthType;
  timeoutMs: number;
  customHeadersJson: string;
  hasBearerToken: boolean;
}

export interface ExternalMcpRemoteServerInfo {
  summary?: string;
  name?: string;
  title?: string;
  version?: string;
}

export interface ExternalMcpRemoteCapabilitiesSummary {
  hasTools: boolean;
  hasResources: boolean;
  hasPrompts: boolean;
}

export interface UpdateExternalMcpServerConfigInput {
  endpointUrl?: string;
  command?: string;
  argsText?: string;
  cwd?: string;
  envJson?: string;
  authType: ExternalMcpAuthType;
  timeoutMs: number;
  customHeadersJson: string;
  bearerToken?: string | null;
}

export interface ExternalMcpServerRecord {
  oauth?: "required" | "authorized";
  id: string;
  source: "registry" | "manual";
  registryUrl?: string;
  packageName?: string;
  documentationUrl?: string;
  repositoryUrl?: string;
  displayName: string;
  description?: string;
  version?: string;
  transport: ExternalMcpTransportConfig;
  status: ExternalMcpServerStatus;
  enabled: boolean;
  agentEnabled: boolean;
  disclaimerAcceptedAt?: string;
  disclaimerTextHash?: string;
  createdAt: string;
  updatedAt: string;
  lastConnectedAt?: string;
  lastError?: string;
  sessionId?: string;
  protocolVersion?: string;
  remoteServerInfo?: ExternalMcpRemoteServerInfo;
  remoteCapabilities?: ExternalMcpRemoteCapabilitiesSummary;
  discoveredTools: ExternalMcpDiscoveredTool[];
}

interface ExternalMcpRuntimeConfig {
  endpointUrl?: string;
  command?: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  authType: ExternalMcpAuthType;
  timeoutMs: number;
  customHeaders: Record<string, string>;
  bearerToken?: string;
}

interface ExternalMcpServerRow {
  id: string;
  source: "registry" | "manual";
  registry_url: string | null;
  package_name: string | null;
  documentation_url: string | null;
  repository_url: string | null;
  display_name: string;
  description: string | null;
  version: string | null;
  transport_kind: ExternalMcpTransportKind;
  endpoint_url: string | null;
  command: string | null;
  args_json: string | null;
  cwd: string | null;
  env_json: string;
  status: ExternalMcpServerStatus;
  enabled: number;
  agent_enabled: number;
  disclaimer_accepted_at: string | null;
  disclaimer_text_hash: string | null;
  created_at: string;
  updated_at: string;
  last_connected_at: string | null;
  last_error: string | null;
  session_id: string | null;
  protocol_version: string | null;
  remote_server_info_json: string;
  remote_capabilities_json: string;
  discovered_tools_json: string;
  config_json: string;
  secret_json: string;
}

const nowIso = () => new Date().toISOString();

const slugifyServerId = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

const sanitizeServerId = (input: CreateExternalMcpServerInput) => {
  const candidate =
    input.id ??
    input.packageName ??
    input.displayName ??
    (input.transport.kind === "streamable-http"
      ? new URL(input.transport.url).hostname
      : input.transport.command);
  const id = slugifyServerId(candidate);
  if (!id) {
    throw mcpBadRequest("External MCP server id is required");
  }
  return id;
};

const parseDiscoveredTools = (value: string): ExternalMcpDiscoveredTool[] => {
  try {
    const parsed = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? (parsed as ExternalMcpDiscoveredTool[]) : [];
  } catch {
    return [];
  }
};

const parseRemoteServerInfo = (
  value: string | null | undefined,
): ExternalMcpRemoteServerInfo | undefined => {
  try {
    const parsed = JSON.parse(value || "null") as ExternalMcpRemoteServerInfo | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    return {
      ...(typeof parsed.summary === "string" && parsed.summary ? { summary: parsed.summary } : {}),
      ...(typeof parsed.name === "string" && parsed.name.trim() ? { name: parsed.name.trim() } : {}),
      ...(typeof parsed.title === "string" && parsed.title.trim() ? { title: parsed.title.trim() } : {}),
      ...(typeof parsed.version === "string" && parsed.version.trim() ? { version: parsed.version.trim() } : {}),
    };
  } catch {
    return undefined;
  }
};

const parseRemoteCapabilities = (
  value: string | null | undefined,
): ExternalMcpRemoteCapabilitiesSummary | undefined => {
  try {
    const parsed = JSON.parse(value || "null") as ExternalMcpRemoteCapabilitiesSummary | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    return {
      hasTools: Boolean(parsed.hasTools),
      hasResources: Boolean(parsed.hasResources),
      hasPrompts: Boolean(parsed.hasPrompts),
    };
  } catch {
    return undefined;
  }
};

const parseConfigJson = (
  value: string | null | undefined,
): {
  authType?: ExternalMcpAuthType;
  timeoutMs?: number;
  customHeaders?: Record<string, string>;
} => {
  try {
    const parsed = JSON.parse(value || "{}") as {
      authType?: ExternalMcpAuthType;
      timeoutMs?: number;
      customHeaders?: Record<string, string>;
    };
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const parseSecretJson = (
  value: string | null | undefined,
): {
  bearerToken?: string;
} => {
  try {
    const parsed = JSON.parse(value || "{}") as {
      bearerToken?: string;
    };
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const DEFAULT_TIMEOUT_MS = 30000;
type LiveMcp = {
  client: McpClient;
  transport: StdioTransport | StreamableHttpTransport;
  ready: Promise<void>;
};
const sessions = new Map<string, LiveMcp>();

const secretsFor = (row?: ExternalMcpServerRow) => {
  if (!row) return [];
  const config = toRuntimeConfig(row);
  // Ordinary OAuth application values (e.g. "1" or "issues") also occur in legitimate results.
  const { oauth } = readOAuthOptions(row);
  return [oauth.clientSecret ?? "", config.bearerToken ?? "", ...Object.values(config.customHeaders), ...Object.values(config.env ?? {})].filter(Boolean);
};
const redactExternalMcpText = (value: string, row?: ExternalMcpServerRow) =>
  String(redactSensitiveValue(value, secretsFor(row)));
const externalMcpFailure = (error: unknown, row?: ExternalMcpServerRow) => {
  const message = error instanceof Error ? error.message : String(error);
  if (/^MCP server (selected unsupported protocol version|supports none of this client's protocol versions)/.test(message)
      || message === "No common MCP protocol version") return new Error("No common MCP protocol version");
  return new Error(row && oauthOwner(row) !== undefined ? "OAuth connector request failed" : redactExternalMcpText(message, row));
};

const toRuntimeConfig = (row: ExternalMcpServerRow): ExternalMcpRuntimeConfig => {
  const config = parseConfigJson(row.config_json);
  const secret = parseSecretJson(row.secret_json);
  const args = (() => {
    try {
      const parsed = JSON.parse(row.args_json || "[]");
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
    } catch {
      return [];
    }
  })();
  const env = (() => {
    try {
      const parsed = JSON.parse(row.env_json || "{}") as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {};
      }
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") {
          result[key] = value;
        }
      }
      return result;
    } catch {
      return {};
    }
  })();
  return {
    ...(row.endpoint_url ? { endpointUrl: row.endpoint_url } : {}),
    ...(row.command ? { command: row.command } : {}),
    args,
    ...(row.cwd ? { cwd: row.cwd } : {}),
    env,
    authType: config.authType === "bearer" ? "bearer" : "none",
    timeoutMs:
      typeof config.timeoutMs === "number" && Number.isFinite(config.timeoutMs) && config.timeoutMs > 0
        ? Math.round(config.timeoutMs)
        : DEFAULT_TIMEOUT_MS,
    customHeaders:
      config.customHeaders && typeof config.customHeaders === "object" ? config.customHeaders : {},
    ...(secret.bearerToken ? { bearerToken: secret.bearerToken } : {}),
  };
};

const formatConnectFailureMessage = (row: ExternalMcpServerRow, error: unknown) => {
  const raw = error instanceof Error ? error.message : String(error);
  const command = row.command?.trim() ?? "";

  if (raw.includes("spawn npx ENOENT") || raw.includes("spawn npx.cmd ENOENT")) {
    return "连接失败：当前系统环境里找不到 npx。请确认 Node.js / npm 已正确安装，或把启动命令改成可执行的完整路径。";
  }

  if (raw.includes("spawn uvx ENOENT") || raw.includes("spawn uvx.cmd ENOENT")) {
    return "连接失败：当前系统环境里找不到 uvx。请确认 uv 已安装，或把启动命令改成可执行的完整路径。";
  }

  if (raw.includes("timeout") || raw.includes("timed out")) {
    return `连接失败：请求超时。${raw}`;
  }

  if (raw.includes("response did not include result")) {
    return "连接失败：本地 MCP 进程启动了，但没有返回有效的初始化结果。请检查该 MCP 包是否兼容当前协议。";
  }

  if (raw.includes("Content-Length")) {
    return "连接失败：本地 MCP 进程输出格式不符合 stdio MCP 协议。";
  }

  return command
    ? `连接失败：启动 ${command} 时出错。${raw}`
    : `连接失败：${raw}`;
};

const serializeHeadersJson = (headers: Record<string, string>) =>
  Object.keys(headers).length === 0 ? "" : JSON.stringify(headers, null, 2);

const toRecord = (row: ExternalMcpServerRow): ExternalMcpServerRecord => ({
  id: row.id,
  source: row.source,
  ...(oauthOwner(row) !== undefined && { oauth: JSON.parse(row.secret_json).grant ? "authorized" : "required" }),
  ...(row.registry_url ? { registryUrl: row.registry_url } : {}),
  ...(row.package_name ? { packageName: row.package_name } : {}),
  ...(row.documentation_url ? { documentationUrl: row.documentation_url } : {}),
  ...(row.repository_url ? { repositoryUrl: row.repository_url } : {}),
  displayName: row.display_name,
  ...(row.description ? { description: row.description } : {}),
  ...(row.version ? { version: row.version } : {}),
  transport:
    row.transport_kind === "stdio"
      ? {
          kind: "stdio",
          command: row.command ?? "",
          args: (() => {
            try {
              const parsed = JSON.parse(row.args_json || "[]");
              return Array.isArray(parsed)
                ? parsed.filter((item): item is string => typeof item === "string")
                : [];
            } catch {
              return [];
            }
          })(),
        }
      : {
          kind: "streamable-http",
          url: row.endpoint_url ?? "",
        },
  status: row.status,
  enabled: Boolean(row.enabled),
  agentEnabled: Boolean(row.agent_enabled),
  ...(row.disclaimer_accepted_at ? { disclaimerAcceptedAt: row.disclaimer_accepted_at } : {}),
  ...(row.disclaimer_text_hash ? { disclaimerTextHash: row.disclaimer_text_hash } : {}),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...(row.last_connected_at ? { lastConnectedAt: row.last_connected_at } : {}),
  ...(row.last_error ? { lastError: row.last_error } : {}),
  ...(row.session_id ? { sessionId: row.session_id } : {}),
  ...(row.protocol_version ? { protocolVersion: row.protocol_version } : {}),
  ...(parseRemoteServerInfo(row.remote_server_info_json)
    ? { remoteServerInfo: parseRemoteServerInfo(row.remote_server_info_json) }
    : {}),
  ...(parseRemoteCapabilities(row.remote_capabilities_json)
    ? { remoteCapabilities: parseRemoteCapabilities(row.remote_capabilities_json) }
    : {}),
  discoveredTools: parseDiscoveredTools(row.discovered_tools_json),
});

export const initializeExternalMcpDatabase = () => {
  const sqlite = getSqlite();
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS external_mcp_servers (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL CHECK(source IN ('registry', 'manual')),
      registry_url TEXT,
      package_name TEXT,
      documentation_url TEXT,
      repository_url TEXT,
      display_name TEXT NOT NULL,
      description TEXT,
      version TEXT,
      transport_kind TEXT NOT NULL CHECK(transport_kind IN ('streamable-http', 'stdio')),
      endpoint_url TEXT,
      command TEXT,
      args_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK(status IN ('configured', 'connected', 'failed')) DEFAULT 'configured',
      enabled INTEGER NOT NULL DEFAULT 1,
      agent_enabled INTEGER NOT NULL DEFAULT 0,
      disclaimer_accepted_at TEXT,
      disclaimer_text_hash TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_connected_at TEXT,
      last_error TEXT,
      session_id TEXT,
      protocol_version TEXT,
      remote_server_info_json TEXT NOT NULL DEFAULT 'null',
      remote_capabilities_json TEXT NOT NULL DEFAULT 'null',
      discovered_tools_json TEXT NOT NULL DEFAULT '[]',
      config_json TEXT NOT NULL DEFAULT '{}',
      secret_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_external_mcp_servers_status
      ON external_mcp_servers(status);
  `);

  const tableSql = (
    sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'external_mcp_servers'")
      .get() as { sql?: string } | undefined
  )?.sql;

  const requiresLegacyTableMigration =
    typeof tableSql === "string" &&
    (tableSql.includes("CHECK(transport_kind IN ('streamable-http'))") ||
      tableSql.includes("endpoint_url TEXT NOT NULL"));

  if (requiresLegacyTableMigration) {
    sqlite.exec(`
      BEGIN;

      ALTER TABLE external_mcp_servers RENAME TO external_mcp_servers_legacy;

      CREATE TABLE external_mcp_servers (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL CHECK(source IN ('registry', 'manual')),
        registry_url TEXT,
        package_name TEXT,
        documentation_url TEXT,
        repository_url TEXT,
        display_name TEXT NOT NULL,
        description TEXT,
        version TEXT,
        transport_kind TEXT NOT NULL CHECK(transport_kind IN ('streamable-http', 'stdio')),
        endpoint_url TEXT,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        cwd TEXT,
        env_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL CHECK(status IN ('configured', 'connected', 'failed')) DEFAULT 'configured',
        enabled INTEGER NOT NULL DEFAULT 1,
        agent_enabled INTEGER NOT NULL DEFAULT 0,
        disclaimer_accepted_at TEXT,
        disclaimer_text_hash TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_connected_at TEXT,
        last_error TEXT,
        session_id TEXT,
        protocol_version TEXT,
        remote_server_info_json TEXT NOT NULL DEFAULT 'null',
        remote_capabilities_json TEXT NOT NULL DEFAULT 'null',
        discovered_tools_json TEXT NOT NULL DEFAULT '[]',
        config_json TEXT NOT NULL DEFAULT '{}',
        secret_json TEXT NOT NULL DEFAULT '{}'
      );

      INSERT INTO external_mcp_servers (
        id,
        source,
        registry_url,
        package_name,
        documentation_url,
        repository_url,
        display_name,
        description,
        version,
        transport_kind,
        endpoint_url,
        command,
        args_json,
        status,
        enabled,
        agent_enabled,
        disclaimer_accepted_at,
        disclaimer_text_hash,
        created_at,
        updated_at,
        last_connected_at,
        last_error,
        session_id,
        protocol_version,
        remote_server_info_json,
        remote_capabilities_json,
        discovered_tools_json,
        config_json,
        secret_json
      )
      SELECT
        id,
        source,
        registry_url,
        package_name,
        NULL,
        NULL,
        display_name,
        description,
        version,
        transport_kind,
        endpoint_url,
        command,
        COALESCE(args_json, '[]'),
        status,
        enabled,
        0,
        disclaimer_accepted_at,
        disclaimer_text_hash,
        created_at,
        updated_at,
        last_connected_at,
        last_error,
        session_id,
        protocol_version,
        COALESCE(remote_server_info_json, 'null'),
        COALESCE(remote_capabilities_json, 'null'),
        COALESCE(discovered_tools_json, '[]'),
        COALESCE(config_json, '{}'),
        COALESCE(secret_json, '{}')
      FROM external_mcp_servers_legacy;

      DROP TABLE external_mcp_servers_legacy;

      CREATE INDEX IF NOT EXISTS idx_external_mcp_servers_status
        ON external_mcp_servers(status);

      COMMIT;
    `);
  }

  const columns = (
    sqlite.prepare("PRAGMA table_info(external_mcp_servers)").all() as Array<{ name: string }>
  ).map((column) => column.name);

  if (!columns.includes("config_json")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}'",
    );
  }

  if (!columns.includes("secret_json")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN secret_json TEXT NOT NULL DEFAULT '{}'",
    );
  }

  if (!columns.includes("remote_server_info_json")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN remote_server_info_json TEXT NOT NULL DEFAULT 'null'",
    );
  }

  if (!columns.includes("remote_capabilities_json")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN remote_capabilities_json TEXT NOT NULL DEFAULT 'null'",
    );
  }

  if (!columns.includes("command")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN command TEXT",
    );
  }

  if (!columns.includes("args_json")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN args_json TEXT NOT NULL DEFAULT '[]'",
    );
  }

  if (!columns.includes("cwd")) {
    sqlite.exec("ALTER TABLE external_mcp_servers ADD COLUMN cwd TEXT");
  }

  if (!columns.includes("env_json")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN env_json TEXT NOT NULL DEFAULT '{}'",
    );
  }

  if (!columns.includes("documentation_url")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN documentation_url TEXT",
    );
  }

  if (!columns.includes("repository_url")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN repository_url TEXT",
    );
  }

  if (!columns.includes("agent_enabled")) {
    sqlite.exec(
      "ALTER TABLE external_mcp_servers ADD COLUMN agent_enabled INTEGER NOT NULL DEFAULT 0",
    );
  }
};

const getServerRow = (serverId: string): ExternalMcpServerRow | undefined => {
  initializeExternalMcpDatabase();
  return getSqlite()
    .prepare("SELECT * FROM external_mcp_servers WHERE id = ?")
    .get(serverId) as ExternalMcpServerRow | undefined;
};

const getRequiredServer = (serverId: string): ExternalMcpServerRecord => {
  const row = getServerRow(serverId);
  if (!row) {
    throw mcpNotFound(`External MCP server not found: ${serverId}`);
  }
  return toRecord(row);
};

export const getExternalMcpServer = (serverId: string): ExternalMcpServerRecord =>
  getRequiredServer(serverId);

export function checkedServerRow(id: string, userId?: number) {
  const row = getServerRow(id);
  if (!row) throw mcpNotFound("Connector unavailable");
  assertOwner(row, userId);
  return row;
}

export function revokeOAuth(id: string, userId: number) {
  const row = checkedServerRow(id, userId);
  if (oauthOwner(row) === undefined) throw mcpBadRequest("Not an OAuth connector");
  cancelSignIn(id);
  unregisterExternalMcpServerCapabilities(toRecord(row));
  disposeExternalMcpServerSession(id);
  getSqlite().prepare(`UPDATE external_mcp_servers SET secret_json='{}', enabled=0,
    agent_enabled=0, status='configured', discovered_tools_json='[]', session_id=NULL,
    remote_capabilities_json='null', remote_server_info_json='null', protocol_version=NULL,
    last_error=NULL, last_connected_at=NULL, updated_at=? WHERE id=?`).run(nowIso(), id);
}

export const listExternalMcpServers = (userId?: number) => listServerRecords(userId);

function listServerRecords(userId?: number | "all"): ExternalMcpServerRecord[] {
  initializeExternalMcpDatabase();
  return (
    getSqlite()
      .prepare("SELECT * FROM external_mcp_servers ORDER BY updated_at DESC")
      .all() as ExternalMcpServerRow[]
  ).filter(row => {
    const owner = oauthOwner(row);
    return userId === "all" || owner === undefined || owner === userId;
  }).map(toRecord);
}

export type UpdateExternalMcpAccessInput = {
  agentEnabled: boolean;
};

export const updateExternalMcpAccess = (
  serverId: string,
  input: UpdateExternalMcpAccessInput,
): ExternalMcpServerRecord => {
  if (typeof input.agentEnabled !== "boolean") {
    throw mcpBadRequest("agentEnabled must be a boolean");
  }
  const existing = getRequiredServer(serverId);
  initializeExternalMcpDatabase();
  getSqlite()
    .prepare(
      `UPDATE external_mcp_servers
       SET agent_enabled = @agentEnabled, updated_at = @updatedAt
       WHERE id = @id`,
    )
    .run({
      id: serverId,
      agentEnabled: input.agentEnabled ? 1 : 0,
      updatedAt: nowIso(),
    });
  return getRequiredServer(existing.id);
};

export const updateExternalMcpEnabled = (
  serverId: string,
  enabled: boolean,
): ExternalMcpServerRecord => {
  if (typeof enabled !== "boolean") {
    throw mcpBadRequest("enabled must be a boolean");
  }
  const existing = getRequiredServer(serverId);
  initializeExternalMcpDatabase();
  getSqlite()
    .prepare(
      `UPDATE external_mcp_servers
       SET enabled = @enabled, updated_at = @updatedAt
       WHERE id = @id`,
    )
    .run({ id: serverId, enabled: enabled ? 1 : 0, updatedAt: nowIso() });
  if (!enabled) {
    unregisterExternalMcpServerCapabilities(existing);
    disposeExternalMcpServerSession(serverId);
  }
  const updated = getRequiredServer(serverId);
  if (enabled) {
    registerExternalMcpServerCapabilities(updated);
  }
  return updated;
};

export const clearExternalMcpServers = () => {
  initializeExternalMcpDatabase();
  for (const server of listServerRecords("all")) {
    cancelSignIn(server.id);
    unregisterExternalMcpServerCapabilities(server);
    disposeExternalMcpServerSession(server.id);
  }
  getSqlite().prepare("DELETE FROM external_mcp_servers").run();
};

export const deleteExternalMcpServer = (serverId: string): ExternalMcpServerRecord => {
  const existing = getRequiredServer(serverId);
  cancelSignIn(serverId);
  unregisterExternalMcpServerCapabilities(existing);
  disposeExternalMcpServerSession(serverId);
  initializeExternalMcpDatabase();
  getSqlite()
    .prepare("DELETE FROM external_mcp_servers WHERE id = ?")
    .run(serverId);
  return existing;
};

const validateCustomHeadersJson = (input: string): Record<string, string> => {
  const trimmed = input.trim();
  if (!trimmed) {
    return {};
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw mcpBadRequest("Custom headers must be a JSON object");
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") {
      throw mcpBadRequest("Custom header values must be strings");
    }
    headers[key] = value;
  }
  return headers;
};

const validateArgsText = (input: string | undefined): string[] => {
  const trimmed = (input ?? "").trim();
  if (!trimmed) {
    return [];
  }

  const parsed = JSON.parse(trimmed) as unknown;
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw mcpBadRequest("Args must be a JSON string array");
  }

  return parsed;
};

const ensureStdioCommand = (command: string | undefined) => {
  const normalized = command?.trim();
  if (!normalized) {
    throw mcpBadRequest("External stdio MCP command is required");
  }
  return normalized;
};

const importSchema = z.object({
  disclaimerAccepted: z.literal(true),
  servers: z.array(z.object({
    name: z.string().trim().min(1),
    config: z.union([
      z.object({
        command: z.string().trim().min(1),
        args: z.array(z.string()).optional(),
        env: z.record(z.string()).optional(),
      }).strict(),
      z.object({
        url: z.string().url(),
        auth: z.literal("oauth").optional(),
        oauth: z.unknown().optional(),
        headers: z.record(z.string()).optional(),
      }).strict(),
    ]),
  })).min(1),
});

// Never inherit an existing Agent grant, even on a normalized ID collision.
export const importExternalMcpServers = (input: unknown, userId?: number) => {
  const parsed = importSchema.safeParse(input);
  if (!parsed.success) throw mcpBadRequest("Invalid MCP configuration or missing consent");
  initializeExternalMcpDatabase();
  return getSqlite().transaction(() => parsed.data.servers.map(({ name, config }) => {
    const oauth = "url" in config && (config.auth === "oauth" || config.oauth !== undefined);
    if (oauth) {
      if (!userId) throw mcpBadRequest("OAuth requires a local account");
      validateOAuthUrl(config.url);
    }
    const id = oauth ? "oauth-" + randomUUID() : slugifyServerId(name) || "manual-" + createHash("sha256").update(name).digest("hex").slice(0, 24);
    const local = "command" in config;
    createExternalMcpServer({
      id,
      displayName: name,
      disclaimerAccepted: true,
      transport: local
        ? { kind: "stdio", command: config.command, args: config.args }
        : { kind: "streamable-http", url: config.url },
    });
    if (oauth) {
      getSqlite().prepare("UPDATE external_mcp_servers SET config_json=?, enabled=0 WHERE id=?")
        .run(oauthConfig(userId!, id, config.url, config.oauth, config.headers), id);
    } else if (local ? config.env : config.headers) {
      updateExternalMcpServerConfig(id, {
        endpointUrl: local ? undefined : config.url,
        envJson: local ? JSON.stringify(config.env) : undefined,
        authType: "none",
        timeoutMs: DEFAULT_TIMEOUT_MS,
        customHeadersJson: local ? "{}" : JSON.stringify(config.headers),
      });
    }
    return id;
  }))();
};

export const createExternalMcpServer = (
  input: CreateExternalMcpServerInput,
): ExternalMcpServerRecord => {
  if (!input.disclaimerAccepted) {
    throw mcpBadRequest("External MCP server disclaimer must be accepted before install");
  }
  const id = sanitizeServerId(input);
  const createdAt = nowIso();
  let endpointUrl: string | null = null;
  let command: string | null = null;
  let args: string[] = [];

  if (input.transport.kind === "streamable-http") {
    const url = new URL(input.transport.url);
    if (!["http:", "https:"].includes(url.protocol)) {
      throw mcpBadRequest("External MCP endpoint must be http or https");
    }
    endpointUrl = url.toString();
  } else {
    command = ensureStdioCommand(input.transport.command);
    args = Array.isArray(input.transport.args)
      ? input.transport.args.filter((item): item is string => typeof item === "string")
      : [];
  }

  initializeExternalMcpDatabase();
  if (getServerRow(id)) throw mcpBadRequest("MCP server already exists: " + input.displayName);
  const nextRecord = {
    id,
    source: input.registryUrl ? "registry" : "manual",
    registryUrl: input.registryUrl ?? null,
    packageName: input.packageName ?? null,
    documentationUrl: input.documentationUrl ?? null,
    repositoryUrl: input.repositoryUrl ?? null,
    displayName: input.displayName.trim(),
    description: input.description ?? null,
    version: input.version ?? null,
    transportKind: input.transport.kind,
    endpointUrl,
    command,
    argsJson: JSON.stringify(args),
    status: "configured" as const,
    enabled: 1,
    agentEnabled: 0,
    disclaimerAcceptedAt: createdAt,
    disclaimerTextHash: input.disclaimerTextHash ?? DISCLAIMER_TEXT_HASH,
    createdAt: createdAt,
    updatedAt: createdAt,
    lastConnectedAt: null,
    lastError: null,
    sessionId: null,
    protocolVersion: null,
    remoteServerInfoJson: "null",
    remoteCapabilitiesJson: "null",
    discoveredToolsJson: "[]",
    configJson: "{}",
    secretJson: "{}",
  };

  getSqlite()
    .prepare(
      `
        INSERT INTO external_mcp_servers (
          id, source, registry_url, package_name, documentation_url, repository_url, display_name, description, version,
          transport_kind, endpoint_url, command, args_json, status, enabled, agent_enabled, disclaimer_accepted_at,
          disclaimer_text_hash, created_at, updated_at, remote_server_info_json,
          remote_capabilities_json, discovered_tools_json, config_json, secret_json
        )
        VALUES (@id, @source, @registryUrl, @packageName, @documentationUrl, @repositoryUrl, @displayName, @description, @version,
          @transportKind, @endpointUrl, @command, @argsJson, @status, @enabled, @agentEnabled, @disclaimerAcceptedAt,
          @disclaimerTextHash, @createdAt, @updatedAt, @remoteServerInfoJson,
          @remoteCapabilitiesJson, @discoveredToolsJson, @configJson, @secretJson)
      `,
    )
    .run(nextRecord);
  return getRequiredServer(id);
};

export const getExternalMcpServerConfigSchema = (
  serverId: string,
): ExternalMcpConfigSchemaResolution => {
  const server = getRequiredServer(serverId);
  if (server.transport.kind === "stdio") {
    return {
      fields: [
        {
          key: "command",
          label: "Command",
          type: "text",
          required: true,
          defaultValue: server.transport.command,
        },
        {
          key: "argsText",
          label: "Args JSON",
          type: "json",
          required: false,
          defaultValue: JSON.stringify(server.transport.args ?? [], null, 2),
        },
        {
          key: "timeoutMs",
          label: "Timeout (ms)",
          type: "number",
          required: true,
          defaultValue: DEFAULT_TIMEOUT_MS,
        },
        {
          key: "cwd",
          label: "Working Directory",
          type: "text",
          required: false,
          placeholder: "D:\\workspace\\rag-demo",
        },
        {
          key: "envJson",
          label: "Env JSON",
          type: "json",
          required: false,
          placeholder: '{\n  "HTTP_PROXY": "http://127.0.0.1:7890"\n}',
        },
      ],
      completeness: "known-partial",
      sources: ["manual"],
      notes: [
        "This schema is a known configuration draft for stdio MCP servers and may be incomplete.",
        "Args must be entered as a JSON string array.",
        ...(server.packageName
          ? [`Installed package hint: ${server.packageName}`]
          : []),
      ],
    };
  }
  return {
    fields: [
      {
        key: "endpointUrl",
        label: "Endpoint URL",
        type: "url",
        required: true,
        defaultValue: server.transport.url,
      },
      {
        key: "bearerToken",
        label: "Bearer Token",
        type: "password",
        required: false,
        secret: true,
        placeholder: "sk-...",
        description: "Optional token used as Authorization: Bearer <token>.",
      },
      {
        key: "customHeadersJson",
        label: "Custom Headers JSON",
        type: "json",
        required: false,
        placeholder: '{\n  "X-Org-Id": "demo"\n}',
      },
      {
        key: "timeoutMs",
        label: "Timeout (ms)",
        type: "number",
        required: true,
        defaultValue: DEFAULT_TIMEOUT_MS,
      },
    ],
    completeness: "known-partial",
    sources: ["manual"],
    notes: [
      "This schema is a known configuration draft for streamable-http MCP servers and may be incomplete.",
    ],
  };
};

export const getExternalMcpServerConfig = (
  serverId: string,
): ExternalMcpServerConfigRecord => {
  const row = getServerRow(serverId);
  if (!row) {
    throw mcpNotFound(`External MCP server not found: ${serverId}`);
  }
  const runtimeConfig = toRuntimeConfig(row);
  return {
    ...(runtimeConfig.endpointUrl ? { endpointUrl: runtimeConfig.endpointUrl } : {}),
    ...(runtimeConfig.command ? { command: runtimeConfig.command } : {}),
    ...(row.transport_kind === "stdio"
      ? { argsText: JSON.stringify(runtimeConfig.args, null, 2) }
      : {}),
    ...(row.package_name ? { packageName: row.package_name } : {}),
    ...(runtimeConfig.cwd ? { cwd: runtimeConfig.cwd } : {}),
    envJson: JSON.stringify(runtimeConfig.env ?? {}, null, 2),
    authType: runtimeConfig.authType,
    timeoutMs: runtimeConfig.timeoutMs,
    customHeadersJson: serializeHeadersJson(runtimeConfig.customHeaders),
    hasBearerToken: Boolean(runtimeConfig.bearerToken),
  };
};

export const updateExternalMcpServerConfig = (
  serverId: string,
  input: UpdateExternalMcpServerConfigInput,
): ExternalMcpServerConfigRecord => {
  const row = getServerRow(serverId);
  if (!row) {
    throw mcpNotFound(`External MCP server not found: ${serverId}`);
  }

  if (oauthOwner(row) !== undefined) throw mcpBadRequest("Recreate OAuth connector to change endpoint");
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
    throw mcpBadRequest("Timeout must be a positive number");
  }

  const customHeaders =
    row.transport_kind === "streamable-http" ? validateCustomHeadersJson(input.customHeadersJson) : {};
  const previousSecret = parseSecretJson(row.secret_json);
  const nextBearerToken =
    input.bearerToken === undefined
      ? previousSecret.bearerToken
      : input.bearerToken === null || input.bearerToken.trim() === ""
        ? undefined
        : input.bearerToken.trim();
  const nextAuthType =
    row.transport_kind === "streamable-http" && input.authType === "bearer" && nextBearerToken
      ? "bearer"
      : "none";
  const at = nowIso();
  const endpointUrl =
    row.transport_kind === "streamable-http"
      ? (() => {
          const url = new URL(input.endpointUrl ?? "");
          if (!["http:", "https:"].includes(url.protocol)) {
            throw mcpBadRequest("External MCP endpoint must be http or https");
          }
          return url.toString();
        })()
      : row.endpoint_url;
  const command =
    row.transport_kind === "stdio"
      ? ensureStdioCommand(input.command ?? row.command ?? undefined)
      : row.command;
  const args =
    row.transport_kind === "stdio"
      ? validateArgsText(input.argsText ?? JSON.stringify(toRuntimeConfig(row).args))
      : [];
  const cwd =
    row.transport_kind === "stdio"
      ? (() => {
          const normalized = input.cwd?.trim();
          return normalized ? normalized : null;
        })()
      : null;
  const env =
    row.transport_kind === "stdio"
      ? (() => {
          const trimmed = (input.envJson ?? "{}").trim();
          if (!trimmed) {
            return {};
          }
          const parsed = JSON.parse(trimmed) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw mcpBadRequest("Env JSON must be a JSON object");
          }
          const result: Record<string, string> = {};
          for (const [key, value] of Object.entries(parsed)) {
            if (typeof value !== "string") {
              throw mcpBadRequest("Env JSON values must be strings");
            }
            result[key] = value;
          }
          return result;
        })()
      : {};

  disposeExternalMcpServerSession(serverId);

  getSqlite()
    .prepare(
      `
        UPDATE external_mcp_servers
        SET endpoint_url = @endpointUrl,
            command = @command,
            args_json = @argsJson,
            cwd = @cwd,
            env_json = @envJson,
            config_json = @configJson,
            secret_json = @secretJson,
            status = 'configured',
            session_id = NULL,
            protocol_version = NULL,
            remote_server_info_json = 'null',
            remote_capabilities_json = 'null',
            last_error = NULL,
            discovered_tools_json = '[]',
            updated_at = @at
        WHERE id = @id
      `,
    )
    .run({
      id: serverId,
      endpointUrl,
      command,
      argsJson: JSON.stringify(args),
      cwd,
      envJson: JSON.stringify(env),
      configJson: JSON.stringify({
        authType: nextAuthType,
        timeoutMs: Math.round(input.timeoutMs),
        customHeaders,
      }),
      secretJson: JSON.stringify({
        ...(nextBearerToken ? { bearerToken: nextBearerToken } : {}),
      }),
      at,
    });

  unregisterExternalMcpServerCapabilities(toRecord(row));
  return getExternalMcpServerConfig(serverId);
};

const summarizeRemoteCapabilities = (
  capabilities: Record<string, unknown> | undefined,
): ExternalMcpRemoteCapabilitiesSummary | undefined => {
  if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)) {
    return undefined;
  }
  return {
    hasTools: Object.prototype.hasOwnProperty.call(capabilities, "tools"),
    hasResources: Object.prototype.hasOwnProperty.call(capabilities, "resources"),
    hasPrompts: Object.prototype.hasOwnProperty.call(capabilities, "prompts"),
  };
};

// Only Pi owns framing, request correlation, negotiated protocol and I/O.
// This map owns live clients for the existing persisted connector records.
const disposeExternalMcpServerSession = (serverId: string) => {
  const live = sessions.get(serverId);
  if (!live) return;
  sessions.delete(serverId);
  void live.client.close().catch(() => {});
};

const markConnectionFailed = (serverId: string, error: unknown, row: ExternalMcpServerRow) => {
  getSqlite().prepare(
    "UPDATE external_mcp_servers SET status='failed', last_error=?, session_id=NULL, updated_at=? WHERE id=?"
  ).run(externalMcpFailure(error,row).message, nowIso(), serverId);
};

async function acquireClient(row: ExternalMcpServerRow, userId?: number): Promise<LiveMcp> {
  assertOwner(row, userId);
  let live = sessions.get(row.id);
  if (live) {
    await live.ready;
    if (sessions.get(row.id) !== live || live.client.connectionState !== "connected")
      throw new Error("MCP connection is no longer available");
    return live;
  }
  const config = toRuntimeConfig(row);
  const oauth = oauthOwner(row) === undefined ? undefined : readOAuthOptions(row);
  const headers = new Headers(oauth ? oauth.headers : config.customHeaders);
  if (config.authType === "bearer" && config.bearerToken)
    headers.set("Authorization", "Bearer " + config.bearerToken);
  const transport = row.transport_kind === "stdio"
    ? new StdioTransport({
        command: config.command!, args: config.args, cwd: config.cwd,
        env: config.env, inheritEnv: true,
      })
    : new StreamableHttpTransport({
        url: config.endpointUrl!,
        authProvider: oauth && oauthProvider(row, oauth),
        headers: Object.fromEntries(headers.entries()),
        // Existing connector contract uses request-scoped POST/SSE, not a
        // background notification subscription. Pi still owns SSE framing.
        openGetStream: false,
        fetch: (url, init) => fetch(url, {...init, redirect:"error",
          signal: AbortSignal.any([...(init?.signal ? [init.signal] : []),AbortSignal.timeout(config.timeoutMs)])}),
      });

  const client = createClient(config.timeoutMs);
  const entry: LiveMcp = {client,transport,ready:Promise.resolve()};
  sessions.set(row.id,entry);
  let established=false;
  client.onClose(() => {
    if (!established || sessions.get(row.id) !== entry) return;
    sessions.delete(row.id);
    markConnectionFailed(row.id,new Error("External MCP connection closed"),row);
  });
  entry.ready = (async () => {
    await negotiate(client, transport);
    if (sessions.get(row.id) !== entry) throw new Error("MCP configuration changed while connecting");
    const at=nowIso();
    // Persist only the bounded, redacted initialize hint for registry restoration.
    const summary = connectorSummary(undefined, redactExternalMcpText(client.instructions ?? "", row));
    const sessionId=transport instanceof StreamableHttpTransport ? transport.sessionId : "stdio:"+row.id;
    getSqlite().prepare(`
      UPDATE external_mcp_servers SET status='connected',last_connected_at=@at,
      last_error=NULL,session_id=@sessionId,protocol_version=@protocolVersion,
      remote_server_info_json=@info,remote_capabilities_json=@capabilities,updated_at=@at WHERE id=@id
    `).run({id:row.id,at,sessionId:oauthOwner(row) === undefined ? sessionId ?? null : null,protocolVersion:client.protocolVersion??null,
      info:JSON.stringify({ ...client.serverInfo, summary: summary || undefined }),
      capabilities:JSON.stringify(summarizeRemoteCapabilities(client.serverCapabilities as Record<string,unknown>)??null)});
    established=true;
  })();
  try {
    await entry.ready;
    if (sessions.get(row.id)!==entry || client.connectionState!=="connected")
      throw new Error("MCP connection is no longer available");
    return entry;
  } catch (error) {
    if(sessions.get(row.id)===entry){
      disposeExternalMcpServerSession(row.id);
      markConnectionFailed(row.id,error,row);
    }
    throw externalMcpFailure(error,row);
  }
}

export const connectExternalMcpServer = async (serverId: string, userId?: number): Promise<ExternalMcpServerRecord> => {
  const row=getServerRow(serverId);
  if(!row) throw mcpNotFound(`External MCP server not found: ${serverId}`);
  try { await acquireClient(row, userId); }
  catch(error) { throw mcpInternalError(formatConnectFailureMessage(row,externalMcpFailure(error,row))); }
  return getRequiredServer(serverId);
};

const registerProjectedTool = (
  server: ExternalMcpServerRecord,
  tool: ExternalMcpDiscoveredTool,
  summary: string,
) => {
  const projected = projectTool(server, tool, summary);
  const implementation: ToolImplementation = {
    definition: projected,
    execute: async (context) => {
      context.pushEvent({
        type: "invocation:progress",
        message: `Calling MCP capability ${tool.name} on ${server.displayName}`,
      });
      const assertCurrent = () => {
        const current=getRequiredServer(server.id);
        const discovered=current.discoveredTools.find(item=>item.projectedCapabilityId===projected.id);
        const registered=getToolImplementation(projected.id);
        if(!current.enabled || !current.agentEnabled || !isExternalMcpRuntimeEligible(current) ||
           !discovered || !isDeepStrictEqual(discovered,tool) || registered!==implementation)
          throw new Error("External MCP capability is no longer eligible for Agent execution");
        return current;
      };
      assertCurrent();
      context.signal.throwIfAborted();
      const row=getServerRow(server.id)!;
      const recoveryOccurred=!sessions.has(server.id);
      // Reconnect BEFORE dispatch only. A process restart may leave a
      // persisted connected record, but never a live client.
      const live=await acquireClient(row, context.userId);
      if(recoveryOccurred){
        const fresh=normalizeDiscoveredTools(server.id,await live.client.listTools({signal:context.signal}));
        if(new Set(fresh.map(t=>t.projectedCapabilityId)).size!==fresh.length || !fresh.some(item=>isDeepStrictEqual(item,tool)))
          throw new Error("External MCP discovery changed; rediscover before invoking");
      }
      assertCurrent();
      if(sessions.get(server.id)!==live) throw new Error("MCP connection changed before dispatch");
      context.signal.throwIfAborted();
      let remote;
      try {
        remote=await live.client.callTool(tool.name,context.args,{signal:context.signal});
      }catch(error){
        const failure = callFailure(error);
        if (failure.code !== "external_mcp_outcome_uncertain")
          throw Object.assign(new Error(failure.reason), { code: failure.code, retryable: false });
        // Only Pi handles protocol continuations. Never replay after a missing reply.
        if(sessions.get(server.id)===live){
          disposeExternalMcpServerSession(server.id);
          markConnectionFailed(server.id,error,row);
        }
        throw Object.assign(new Error("External MCP outcome uncertain; reconcile before retrying. "+failure.reason+". "+externalMcpFailure(error,row).message),
          {code:"external_mcp_outcome_uncertain",retryable:false,suggestedAction:"Reconcile external effects before another invocation."});
      }
      const safe=redactSensitiveValue(remote,secretsFor(row)) as typeof remote;
      return toolResult(server.id, tool.name, safe, recoveryOccurred);
    },
  };
  registerTool(implementation);
};

const unregisterExternalMcpServerCapabilities = (
  server: Pick<ExternalMcpServerRecord, "id" | "discoveredTools">,
) => {
  const canonicalPrefix = `mcp:${server.id}:tool:`;
  for (const definition of listToolDefinitions()) {
    if (
      definition.source === "external" &&
      definition.id.startsWith(canonicalPrefix) &&
      definition.tags.includes(server.id)
    ) {
      unregisterTool(definition.id);
    }
  }
  for (const tool of server.discoveredTools) {
    const canonicalId = deriveProjectedToolId(server.id, tool.name);
    unregisterTool(canonicalId);
  }
};

export const registerExternalMcpServerCapabilities = (
  server: ExternalMcpServerRecord,
) => {
  unregisterExternalMcpServerCapabilities(server);
  if (!isExternalMcpRuntimeEligible(server)) {
    return;
  }
  if(new Set(server.discoveredTools.map(t=>t.projectedCapabilityId)).size!==server.discoveredTools.length)return;
  const summary = connectorSummary(
    server.description && redactExternalMcpText(server.description, getServerRow(server.id)),
    server.remoteServerInfo?.summary,
  );
  for (const tool of server.discoveredTools) {
    if (tool.projectedCapabilityId !== deriveProjectedToolId(server.id, tool.name)) {
      continue;
    }
    registerProjectedTool(server, tool, summary);
  }
};

export const registerAllExternalMcpCapabilities = () => {
  for (const server of listServerRecords("all")) {
    registerExternalMcpServerCapabilities(server);
  }
};

const isExternalMcpTransportConfigured = (server: ExternalMcpServerRecord) => {
  if (server.transport.kind === "streamable-http") {
    try {
      const url = new URL(server.transport.url);
      return ["http:", "https:"].includes(url.protocol);
    } catch {
      return false;
    }
  }
  return Boolean(server.transport.command.trim());
};

const isExternalMcpRuntimeEligible = (server: ExternalMcpServerRecord) =>
  server.enabled &&
  server.oauth !== "required" &&
  server.status === "connected" &&
  Boolean(server.disclaimerAcceptedAt && server.disclaimerTextHash) &&
  server.discoveredTools.length > 0 &&
  isExternalMcpTransportConfigured(server);

export const externalMcpBindingFingerprint = (id:string, scope?: BuiltinScope):string|undefined => {
  if (id.startsWith("mcp:builtin~")) return builtinBinding(id, scope);
  const matches=listServerRecords("all").flatMap(server=>server.discoveredTools
    .filter(tool=>tool.projectedCapabilityId===id).map(tool=>({server,tool})));
  if(matches.length!==1)return undefined;
  const {server,tool}=matches[0]!;
  const row=getServerRow(server.id);
  if(!row || !server.agentEnabled || !isExternalMcpRuntimeEligible(server))return undefined;
  const binding = server.oauth ? JSON.parse(row.secret_json).grant : row.secret_json;
  return createHash("sha256").update(JSON.stringify([server.id,tool.name,row.transport_kind,
    row.endpoint_url,row.command,row.args_json,row.cwd,row.env_json,row.config_json,binding,...(tool.annotations ? [tool.annotations] : [])])).digest("hex");
};

export const resolveAgentEligibleExternalMcpCapabilities = (userId?: number, scope?: BuiltinScope): ToolDefinition[] => {
  const eligible: ToolDefinition[] = eligibleBuiltins(scope?.userId === userId ? scope : undefined);
  for (const server of listExternalMcpServers(userId)) {
    if (!isExternalMcpRuntimeEligible(server) || !server.agentEnabled) {
      continue;
    }
    for (const tool of server.discoveredTools) {
      const canonicalId = deriveProjectedToolId(server.id, tool.name);
      if (tool.projectedCapabilityId !== canonicalId) {
        continue;
      }
      const implementation = getToolImplementation(canonicalId);
      if (!implementation || implementation.definition.source !== "external") {
        continue;
      }
      if (implementation.definition.id !== canonicalId) {
        continue;
      }
      eligible.push(implementation.definition);
    }
  }
  return eligible;
};

export const discoverExternalMcpServer = async (
  serverId: string, userId?: number,
): Promise<ExternalMcpServerRecord> => {
  const row=getServerRow(serverId);
  if(!row) throw mcpNotFound(`External MCP server not found: ${serverId}`);
  const live=await acquireClient(row, userId);
  const server=getRequiredServer(serverId);
  const discoveredTools=normalizeDiscoveredTools(server.id,await live.client.listTools().catch(error=>{throw externalMcpFailure(error,row)}));
  if(sessions.get(serverId)!==live) throw new Error("MCP configuration changed during discovery");
  if(new Set(discoveredTools.map(t=>t.projectedCapabilityId)).size!==discoveredTools.length){
    unregisterExternalMcpServerCapabilities(server);
    disposeExternalMcpServerSession(serverId);
    markConnectionFailed(serverId,new Error("External MCP canonical identity collision"),row);
    throw mcpBadRequest("External MCP tool names collide in the existing canonical identity; discovery rejected");
  }
  const at = nowIso();
  unregisterExternalMcpServerCapabilities(server);
  getSqlite()
    .prepare(
      `
        UPDATE external_mcp_servers
        SET discovered_tools_json = @discoveredToolsJson,
            last_error = NULL,
            updated_at = @at
        WHERE id = @id
      `,
    )
    .run({
      id: server.id,
      discoveredToolsJson: JSON.stringify(discoveredTools),
      at,
    });
  const updated = getRequiredServer(server.id);
  registerExternalMcpServerCapabilities(updated);
  return updated;
};
