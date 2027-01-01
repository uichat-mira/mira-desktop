/** Subset of Pi OAuth settings supported by the connector import dialog. */
export interface ConnectorOAuth {
  flow?: "device" | "authorization_code";
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  callbackUrl?: string;
  callbackPort?: number;
  scope?: string;
  clientName?: string;
  clientRegistration?: "auto" | "cimd" | "dcr";
  clientMetadataBaseUrl?: string;
}

const fields = new Set([
  "flow", "issuer", "clientId", "clientSecret", "callbackUrl", "callbackPort", "scope",
  "clientName", "clientRegistration", "clientMetadataBaseUrl",
]);

export function isConnectorOAuth(value: unknown): value is ConnectorOAuth {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const [key, item] of Object.entries(value)) {
    if (!fields.has(key)) return false;
    if (key === "callbackPort") {
      if (!Number.isInteger(item) || item < 1 || item > 65535) return false;
    } else if (typeof item !== "string" || !item.trim() || /[\r\n\0]/.test(item)) return false;
  }
  const {
    flow, issuer, clientRegistration: mode, clientId, clientSecret, clientName,
    callbackUrl, callbackPort, clientMetadataBaseUrl: base,
  } = value as ConnectorOAuth;
  if (flow && flow !== "device" && flow !== "authorization_code") return false;
  if (flow === "device") {
    if (!clientId || clientSecret || callbackUrl || callbackPort || base || clientName || mode) return false;
  } else if (issuer) return false;
  if (mode && !["auto", "dcr", "cimd"].includes(mode)) return false;
  if (clientSecret && !clientId) return false;
  if (clientId && (clientName || base || mode === "dcr" || mode === "cimd")) return false;
  if (mode === "cimd" && (!base || clientName)) return false;
  if (base && (mode === "dcr" || clientName)) return false;
  try {
    if (issuer) {
      const url = new URL(issuer);
      if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
          url.username || url.password || /[?#]/.test(issuer)) return false;
    }
    if (callbackUrl) {
      const url = new URL(callbackUrl);
      if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
          url.username || url.password || /[?#]/.test(callbackUrl) || url.port === "0" ||
          (url.port && callbackPort && Number(url.port) !== callbackPort)) return false;
    }
    if (base) {
      const url = new URL(base);
      if (url.protocol !== "https:" || url.username || url.password || /[?#]/.test(base)) return false;
    }
  } catch {
    return false;
  }
  return true;
}

// HTTP transport, session, authentication and per-call metadata belong to Pi.
const reserved = new Set([
  "authorization", "cookie", "cookie2", "host", "origin", "referer", "accept", "accept-encoding",
  "content-type", "content-length", "content-encoding", "connection", "keep-alive", "transfer-encoding",
  "upgrade", "expect", "trailer", "te", "last-event-id",
]);
const reservedPrefix = /^(?:mcp-|proxy-|sec-|access-control-)/;
const credentialName = /(?:^|[-_])(?:authorization|token|secret|password|api[-_]?key)$/;

export function validOAuthHeaders(headers: Record<string, string>) {
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (reserved.has(key) || reservedPrefix.test(key) || credentialName.test(key) || seen.has(key)) return false;
    if (!/^[A-Za-z0-9!#$%&'*+.^_|~-]+$/.test(name) || typeof value !== "string" || /[^\t\x20-\x7e]/.test(value)) return false;
    seen.add(key);
  }
  return true;
}
