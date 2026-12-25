import { isConnectorOAuth, validOAuthHeaders } from "@ui-chat-mira/core";
import type { ManualMcpServer } from "@/shared/api/tools";

export type CustomMcpMode = "local" | "cloud";

type CustomMcpParseError =
  | "invalidJson"
  | "serversRequired"
  | "serverConfigInvalid"
  | "mixedTransport"
  | "modeMismatch"
  | "localCommandRequired"
  | "localArgsInvalid"
  | "localEnvInvalid"
  | "cloudUrlRequired"
  | "cloudUrlInvalid"
  | "cloudKeyRequired"
  | "cloudPlaceholderRequired"
  | "cloudHeadersInvalid"
  | "oauthInvalid"
  | "oauthHeadersInvalid"
  | "unsupportedProperty";

type ParseResult =
  | { ok: true; servers: ManualMcpServer[] }
  | { ok: false; error: CustomMcpParseError };

type ServerConfigResult =
  | { ok: true; server: ManualMcpServer }
  | { ok: false; error: CustomMcpParseError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

const placeholder = /<[A-Z][A-Z0-9_]+>/;

function parseServerConfig(name: string, value: unknown, mode: CustomMcpMode): ServerConfigResult {
  if (!isRecord(value) || !name.trim()) return { ok: false, error: "serverConfigInvalid" };
  const hasCommand = Object.hasOwn(value, "command");
  const hasUrl = Object.hasOwn(value, "url");
  if (hasCommand && hasUrl) return { ok: false, error: "mixedTransport" };
  const supported = mode === "local" ? ["command", "args", "env"] : ["url", "headers", "auth", "oauth"];
  if (Object.keys(value).some((key) => !supported.includes(key))) {
    return { ok: false, error: hasCommand || hasUrl ? "modeMismatch" : "unsupportedProperty" };
  }
  if (mode === "local") {
    if (hasUrl) return { ok: false, error: "modeMismatch" };
    if (typeof value.command !== "string" || !value.command.trim()) return { ok: false, error: "localCommandRequired" };
    if (Object.hasOwn(value, "args") && (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== "string"))) {
      return { ok: false, error: "localArgsInvalid" };
    }
    if (Object.hasOwn(value, "env") && !isStringRecord(value.env)) return { ok: false, error: "localEnvInvalid" };
    return {
      ok: true,
      server: {
        name,
        config: {
          command: value.command,
          ...(Object.hasOwn(value, "args") ? { args: value.args as string[] } : {}),
          ...(Object.hasOwn(value, "env") ? { env: value.env as Record<string, string> } : {}),
        },
      },
    };
  }

  if (hasCommand) return { ok: false, error: "modeMismatch" };
  if (typeof value.url !== "string" || !value.url.trim()) return { ok: false, error: "cloudUrlRequired" };
  let url: URL;
  try {
    url = new URL(value.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: "cloudUrlInvalid" };
  } catch {
    return { ok: false, error: "cloudUrlInvalid" };
  }
  if (placeholder.test(value.url) ||
      (isStringRecord(value.headers) && Object.values(value.headers).some(header => placeholder.test(header)))) {
    return { ok: false, error: "cloudPlaceholderRequired" };
  }
  if (url.searchParams.getAll("key").some(key => !key.trim())) return { ok: false, error: "cloudKeyRequired" };
  if ("auth" in value && value.auth !== "oauth") return { ok: false, error: "serverConfigInvalid" };
  if (Object.hasOwn(value, "headers") && !isStringRecord(value.headers)) return { ok: false, error: "cloudHeadersInvalid" };
  const oauth = value.auth === "oauth" || "oauth" in value;
  if (value.oauth !== undefined && !isConnectorOAuth(value.oauth)) return { ok: false, error: "oauthInvalid" };
  if (oauth && isStringRecord(value.headers) && !validOAuthHeaders(value.headers)) {
    return { ok: false, error: "oauthHeadersInvalid" };
  }
  return {
    ok: true,
    server: {
      name,
      config: {
        url: value.url,
        ...(oauth ? { auth: "oauth" as const } : {}),
        ...(value.oauth !== undefined ? { oauth: value.oauth } : {}),
        ...(Object.hasOwn(value, "headers") ? { headers: value.headers as Record<string, string> } : {}),
      },
    },
  };
}

export function parseCustomMcpConfig(raw: string, mode: CustomMcpMode): ParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "invalidJson" };
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers) || Object.keys(parsed.mcpServers).length === 0) {
    return { ok: false, error: "serversRequired" };
  }

  const servers: ManualMcpServer[] = [];
  for (const [name, value] of Object.entries(parsed.mcpServers)) {
    const result = parseServerConfig(name, value, mode);
    if (!result.ok) return result;
    servers.push(result.server);
  }
  return { ok: true, servers };
}

export function formatCustomMcpConfig(raw: string, mode: CustomMcpMode):
  | { ok: true; value: string }
  | { ok: false; error: CustomMcpParseError } {
  const result = parseCustomMcpConfig(raw, mode);
  if (!result.ok) return result;
  return { ok: true, value: JSON.stringify({ mcpServers: Object.fromEntries(result.servers.map(({ name, config }) => [name, config])) }, null, 2) };
}
