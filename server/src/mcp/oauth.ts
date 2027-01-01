import { randomUUID } from "node:crypto";
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  MemoryOAuthStateStore,
  startMcpSignIn,
  waitForLoopbackSignIn,
  type McpOAuthServerStore,
  type McpOAuthState,
} from "@earendil-works/pi-mcp/oauth";
import { DeviceError, startDevice } from "./oauth-device.js";
import { clientOptions, MetadataError, readOAuthOptions, verifyPublishedClient } from "./oauth-options.js";
import { getSqlite } from "@/db";
import { sealSecret, unsealSecret } from "@/utils/credential-seal.js";
import { mcpBadRequest, mcpNotFound } from "../tools/core/errors.js";

type Row = { id: string; endpoint_url: string | null; config_json: string; secret_json: string };

export function oauthOwner(row: Row) {
  const config = JSON.parse(row.config_json);
  if (config.authType !== "oauth") return undefined;
  if (!Number.isSafeInteger(config.ownerId) || !row.endpoint_url)
    throw mcpBadRequest("Invalid OAuth binding");
  return config.ownerId as number;
}

export function assertOwner(row: Row, userId?: number) {
  const owner = oauthOwner(row);
  if (owner !== undefined && owner !== userId) throw mcpNotFound("Connector unavailable");
}

export function validateOAuthUrl(input: string) {
  const url = new URL(input);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
  ) {
    throw mcpBadRequest("OAuth requires HTTPS or local loopback");
  }
}

const locks = new Map<string, Promise<void>>();
function refreshLock(id: string): McpOAuthServerStore["withRefreshLock"] {
  return async (fn) => {
    const previous = locks.get(id);
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    locks.set(id, next);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(id) === next) locks.delete(id);
    }
  };
}

// A stale provider may still finish a refresh after revoke, deletion or another login.
function credentialStore(row: Row, grant: string): McpOAuthServerStore {
  const { options } = JSON.parse(row.config_json);
  // Keep the exact original binding for existing DCR grants.
  const aad = Buffer.from(JSON.stringify(["mira.mcp/v1", oauthOwner(row), row.id, row.endpoint_url, grant, ...(options ? [options] : [])]));
  let expected = row.secret_json;
  return {
    withRefreshLock: refreshLock(row.id),
    load() {
      const current = getSqlite()
        .prepare("SELECT secret_json FROM external_mcp_servers WHERE id=?")
        .get(row.id) as Pick<Row, "secret_json"> | undefined;
      if (!current || current.secret_json !== expected) throw mcpBadRequest("OAuth grant changed");
      return JSON.parse(unsealSecret(JSON.parse(expected).oauth, aad)) as McpOAuthState;
    },
    save(state) {
      const next = state.tokens
        ? JSON.stringify({ grant, oauth: sealSecret(JSON.stringify(state), aad) })
        : "{}";
      const result = getSqlite()
        .prepare(
          "UPDATE external_mcp_servers SET secret_json=? WHERE id=? AND config_json=? AND endpoint_url=? AND secret_json=?",
        )
        .run(next, row.id, row.config_json, row.endpoint_url, expected);
      if (!result.changes) throw mcpBadRequest("OAuth grant changed");
      expected = next;
    },
  };
}

export function oauthProvider(row: Row, config: ReturnType<typeof readOAuthOptions>) {
  const { grant } = JSON.parse(row.secret_json);
  if (!grant) throw mcpBadRequest("OAuth sign-in required");
  const options = clientOptions(config);
  return createMcpAuthProvider({
    ...options,
    serverUrl: row.endpoint_url!,
    store: credentialStore(row, grant),
    settings: () => options.settings,
    redirectUrl: options.settings.callbackUrl,
    onChallenge: () => {},
  });
}

type Pending = { ticket: string; abort: AbortController; finish?: () => Promise<void> };
const pending = new Map<string, Pending>();

export function cancelSignIn(id: string, ticket?: string) {
  if (ticket !== undefined && pending.get(id)?.ticket !== ticket) return;
  pending.get(id)?.abort.abort();
  pending.delete(id);
}

export async function startSignIn(row: Row) {
  if (pending.has(row.id) || JSON.parse(row.secret_json).grant) throw mcpBadRequest("OAuth already active");
  const config = readOAuthOptions(row);
  const options = clientOptions(config);
  const abort = new AbortController();
  const flow: Pending = { ticket: randomUUID(), abort };
  pending.set(row.id, flow);
  let timer = setTimeout(() => cancelSignIn(row.id, flow.ticket), 180_000);
  timer.unref();
  const memory = new MemoryOAuthStateStore();
  const store = Object.assign(memory, { withRefreshLock: refreshLock(row.id) });
  const opts = {
    serverUrl: row.endpoint_url!,
    store,
    ...options,
    signal: abort.signal,
  };
  abort.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  try {
    if (config.oauth.flow === "device") {
      const { authorizationUrl, userCode, expiresIn, finish } = await startDevice(opts.serverUrl, config.oauth, abort.signal);
      abort.signal.throwIfAborted();
      clearTimeout(timer);
      timer = setTimeout(() => cancelSignIn(row.id, flow.ticket), expiresIn * 1000);
      timer.unref();
      flow.finish = async () => {
        const state = await finish();
        abort.signal.throwIfAborted();
        await credentialStore(row, randomUUID()).save(state);
      };
      return { ticket: flow.ticket, authorizationUrl, userCode, expiresIn };
    }
    const { callback, redirectUrl } = await listenForLoopbackSignIn(opts);
    const close = () => {
      void callback.close().catch(() => {});
    };
    if (abort.signal.aborted) close();
    abort.signal.throwIfAborted();
    abort.signal.addEventListener("abort", close, { once: true });
    const authorization = await startMcpSignIn({ ...opts, redirectUrl });
    abort.signal.throwIfAborted();
    if (authorization.kind !== "redirect") throw new Error();
    validateOAuthUrl(String(authorization.authorizationUrl));
    // A DCR fallback chosen by Pi in auto mode has a registered client.
    if (!memory.load()?.clientInformation) {
      await verifyPublishedClient(options.clientMetadataDocuments, authorization, abort.signal);
      abort.signal.throwIfAborted();
    }
    const result = waitForLoopbackSignIn({ callback, authorization, signal: abort.signal }).catch(
      () => undefined,
    );
    flow.finish = async () => {
      const response = await result;
      if (!response) throw new Error();
      await completeMcpSignIn({ ...opts, redirectUrl, authorization, response });
      abort.signal.throwIfAborted();
      const state = memory.load();
      if (!state?.tokens) throw new Error();
      await credentialStore(row, randomUUID()).save(state);
    };
    return { authorizationUrl: String(authorization.authorizationUrl), ticket: flow.ticket };
  } catch (error) {
    if (pending.get(row.id) === flow) cancelSignIn(row.id);
    if (error instanceof DeviceError) throw mcpBadRequest(error.message);
    const message = error instanceof Error ? error.message : "";
    if (message.includes("does not support dynamic client registration"))
      throw mcpBadRequest("No dynamic client registration. Supply oauth.clientId or a supported public CIMD.");
    if (error instanceof MetadataError || message.includes("Client ID Metadata Documents"))
      throw mcpBadRequest("CIMD requires server support and a public client.json matching the client ID and callback.");
    if (message.includes("EADDRINUSE"))
      throw mcpBadRequest("OAuth callback port already in use");
    throw mcpBadRequest("Cannot start OAuth sign-in");
  }
}

export async function finishSignIn(id: string, ticket: unknown) {
  const flow = pending.get(id);
  if (!flow?.finish || flow.ticket !== ticket) throw mcpBadRequest("OAuth sign-in expired");
  const finish = flow.finish;
  delete flow.finish;
  try {
    await finish();
  } catch (error) {
    if (error instanceof DeviceError) throw mcpBadRequest(error.message);
    throw mcpBadRequest("OAuth sign-in failed or expired");
  } finally {
    if (pending.get(id) === flow) cancelSignIn(id);
  }
}
