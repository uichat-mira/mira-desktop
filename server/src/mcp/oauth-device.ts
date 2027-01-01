import { setTimeout as wait } from "node:timers/promises";
import { discoverOAuthServerInfo, selectResource, type McpOAuthState } from "@earendil-works/pi-mcp/oauth";
import type { ConnectorOAuth } from "@ui-chat-mira/core";
import { z } from "zod";
import { deviceGrant, deviceTokenForm, postOAuthForm, slowDown } from "@/services/oauth-device.js";

const seconds = z.number().int().positive();
const challenge = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1).max(128),
  verification_uri: z.string().url(),
  expires_in: seconds,
  interval: seconds.default(5),
});
const token = z.object({
  access_token: z.string().min(1),
  token_type: z.string().regex(/^bearer$/i),
  expires_in: seconds.optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

export class DeviceError extends Error {}

function endpoint(input: unknown) {
  if (typeof input !== "string") throw new DeviceError("Missing OAuth device endpoint");
  const url = new URL(input);
  if (url.username || url.password || url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")))
    throw new DeviceError("Invalid OAuth device endpoint");
  return url;
}

async function post(url: URL, body: URLSearchParams, signal: AbortSignal) {
  const response = await postOAuthForm(url.href, body, {
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  const data = await response.json();
  if (!response.ok && !data?.error) throw new DeviceError("Device request failed");
  return data;
}

export async function startDevice(serverUrl: string, settings: ConnectorOAuth, signal: AbortSignal) {
  const clientId = settings.clientId!;
  const discovery = await discoverOAuthServerInfo(serverUrl, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
  });
  const resource = selectResource(serverUrl, discovery.resourceMetadata);
  const metadata = discovery.authorizationServerMetadata;
  if (!metadata?.device_authorization_endpoint ||
      (metadata.grant_types_supported && !metadata.grant_types_supported.includes(deviceGrant)))
    throw new DeviceError("Authorization server does not advertise OAuth device flow");
  const issuer = endpoint(metadata.issuer);
  if (settings.issuer ? issuer.href !== new URL(settings.issuer).href : issuer.origin !== new URL(serverUrl).origin)
    throw new DeviceError("Set oauth.issuer to the trusted OAuth issuer for this service");
  const start = endpoint(metadata.device_authorization_endpoint);
  const exchange = endpoint(metadata.token_endpoint);
  const form = new URLSearchParams({ client_id: clientId });
  if (settings.scope) form.set("scope", settings.scope);
  if (resource) form.set("resource", resource);
  const result = await post(start, form, signal);
  if (result.error) throw new DeviceError("Device sign-in unavailable. Check client ID and device flow registration.");
  const code = challenge.parse(result);
  const authorizationUrl = endpoint(code.verification_uri).href;
  const expiresIn = Math.min(code.expires_in, 900);
  const expiresAt = Date.now() + expiresIn * 1000;
  return {
    authorizationUrl, userCode: code.user_code, expiresIn,
    async finish(): Promise<McpOAuthState> {
      let interval = code.interval;
      while (Date.now() + interval * 1000 < expiresAt) {
        await wait(interval * 1000, undefined, { signal });
        const body = deviceTokenForm(clientId, code.device_code);
        if (resource) body.set("resource", resource);
        const reply = await post(exchange, body, signal).catch(error => {
          if (signal.aborted || !(error instanceof TypeError || error?.name === "TimeoutError")) throw error;
          interval *= 2;
          return { error: "authorization_pending" };
        });
        if (reply.error === "authorization_pending") continue;
        if (reply.error === "slow_down") {
          interval = slowDown(interval, seconds.safeParse(reply.interval).data);
          continue;
        }
        if (reply.error) throw new DeviceError(reply.error === "access_denied" ? "Device sign-in denied" : "Device sign-in failed or expired");
        const tokens = token.parse(reply);
        return { serverUrl, discovery, tokens,
          ...(tokens.expires_in && { tokensExpireAt: Date.now() + tokens.expires_in * 1000 }) };
      }
      throw new DeviceError("Device code expired");
    },
  };
}
