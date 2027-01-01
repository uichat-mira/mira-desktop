"use strict";

// Synthetic issuer shared by the Electron and managed MCP tests. No live session or signing key.
const session = { localOwnerUserId: 7, sessionToken: "fixture-only", deviceId: "device",
  account: { id: "account" }, expiresAt: new Date(Date.now() + 86400000).toISOString() };
const encode = object => Buffer.from(JSON.stringify(object)).toString("base64url");
function ticket(item, patch = {}) {
  const { appId, serviceId, resource, revision, scopes } = item;
  const iat = Math.floor(Date.now() / 1000);
  const claims = { iss: "mira:cloud-auth", sub: session.account.id, device_id: session.deviceId,
    app_id: appId, service_id: serviceId, resource, aud: resource, scope: scopes,
    iat, nbf: iat, exp: iat + 300, ...patch };
  const token = encode({ alg: "EdDSA", typ: "JWT", kid: "fixture" }) + "." + encode(claims) + ".fixture";
  return { appId, serviceId, resource, revision, scopes, tokenType: "Bearer", token,
    expiresAt: new Date(claims.exp * 1000).toISOString() };
}

module.exports = { session, ticket };
