import { validateMcpServerConfig } from "@earendil-works/pi-mcp";
import type { McpClientMetadataDocuments, McpSignInRedirect } from "@earendil-works/pi-mcp/oauth";
import { isConnectorOAuth, validOAuthHeaders, type ConnectorOAuth } from "@ui-chat-mira/core";
import { sealSecret, unsealSecret } from "@/utils/credential-seal.js";
import { mcpBadRequest } from "../tools/core/errors.js";

type Options = { oauth: ConnectorOAuth; headers: Record<string, string> };

function binding(owner: number, id: string, url: string) {
  return Buffer.from(JSON.stringify(["mira.mcp/options/v1", owner, id, url]));
}

export function oauthConfig(ownerId: number, id: string, url: string, oauth: unknown = {}, headers: Record<string, string> = {}) {
  if (!isConnectorOAuth(oauth))
    throw mcpBadRequest("Invalid OAuth client or loopback callback. CIMD requires a public HTTPS clientMetadataBaseUrl.");
  if (!validOAuthHeaders(headers))
    throw mcpBadRequest("OAuth accepts only application headers. Remove authentication, reserved or duplicate headers.");
  const result = validateMcpServerConfig("connector", { url, oauth, headers }, {
    checkMetadataDocumentCallback: () => undefined, // Verify the actual document before opening the browser.
  });
  if (result.kind === "invalid") throw mcpBadRequest(result.error);
  const config = { authType: "oauth", ownerId };
  if (!Object.keys(oauth).length && !Object.keys(headers).length) return JSON.stringify(config);
  const options = sealSecret(JSON.stringify({ oauth, headers }), binding(ownerId, id, new URL(url).href));
  return JSON.stringify({ ...config, options });
}

export function readOAuthOptions(row: { id: string; endpoint_url: string | null; config_json: string }): Options {
  const { authType, ownerId, options } = JSON.parse(row.config_json);
  if (authType !== "oauth" || options === undefined) return { oauth: {}, headers: {} };
  return JSON.parse(unsealSecret(options, binding(ownerId, row.id, row.endpoint_url!)));
}

// RFC 8252 permits a different ephemeral port for a loopback redirect.
function callbackKey(uri: string) {
  const url = new URL(uri);
  url.port = "";
  return url.href;
}

export function clientOptions({ oauth }: Options) {
  const { clientMetadataBaseUrl, ...settings } = oauth;
  const clientMetadataDocuments: McpClientMetadataDocuments | undefined = clientMetadataBaseUrl ? {
    baseUrl: new URL(clientMetadataBaseUrl).href.replace(/\/+$/, ""),
    listsRedirectUrl: uri => callbackKey(uri) === callbackKey(settings.callbackUrl ?? "http://127.0.0.1/callback"),
  } : undefined;
  return { settings, clientMetadataDocuments, clientName: "Mira" };
}

export class MetadataError extends Error {}

// Pi selects the shared or server-specific document. Check the URL it selected,
// including its actual callback path, without sending any connector credentials.
export async function verifyPublishedClient(
  docs: McpClientMetadataDocuments | undefined, authorization: McpSignInRedirect, signal: AbortSignal,
) {
  if (!docs) return;
  const id = new URL(authorization.authorizationUrl).searchParams.get("client_id");
  if (!id?.startsWith(docs.baseUrl + "/")) throw new MetadataError();
  const suffix = id.slice(docs.baseUrl.length + 1);
  if (!/^(?:[A-Za-z0-9_-]+\/)?client\.json$/.test(suffix)) throw new MetadataError();
  try {
    const response = await fetch(id, {
      redirect: "error", credentials: "omit", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) throw new MetadataError();
    const doc = await response.json();
    if (doc.client_id !== id || typeof doc.client_name !== "string" || !doc.client_name.trim() ||
        doc.token_endpoint_auth_method !== "none" || !Array.isArray(doc.redirect_uris) ||
        !doc.redirect_uris.some((uri: unknown) => typeof uri === "string" && callbackKey(uri) === callbackKey(authorization.redirectUrl)))
      throw new MetadataError();
  } catch {
    throw new MetadataError();
  }
}
