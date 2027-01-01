"use strict";

// V1 consumer rules. No Electron, credentials storage or service-specific mappings.
const { createHash } = require("node:crypto");
const { isIP } = require("node:net");
const digest = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const label = (s, length) => typeof s === "string" && s.trim() && s.length <= length &&
  !/[\p{Cc}\p{Cf}]/u.test(s);
const positive = n => Number.isSafeInteger(n) && n > 0;
const scopes = values => Array.isArray(values) && values.length <= 32 &&
  values.every(value => label(value, 140)) && values.length === new Set(values).size;

function publicOrigin(value) {
  if (!label(value, 2048) || !URL.canParse(value) || /[\s\\*#]/u.test(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".") ||
      isIP(url.hostname) || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local")) return null;
  return url.origin;
}

function supportsServices(capability) {
  return capability?.type === "mcp" && capability.transport === "streamable-http" &&
    capability.version === "2026-07-28";
}

function parseService(item, capability, target, owner) {
  if (!item || typeof item !== "object") return null;
  const { appId, projectId, appName, serviceId, name, protocol, resource, targets, revision, manifestRevision } = item;
  if (item.type !== "mcp" || protocol?.name !== "mcp" ||
      protocol.version !== capability.version ||
      (protocol.transport !== undefined && protocol.transport !== capability.transport) ||
      (item.transport !== undefined && item.transport !== capability.transport) ||
      (targets !== undefined && (!Array.isArray(targets) || !targets.includes(target) ||
        !targets.every(t => t === "desktop" || t === "mobile")))) return null;
  const origin = publicOrigin(resource);
  if (!origin || publicOrigin(protocol.endpoint) !== origin ||
      typeof appId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/.test(appId) ||
      ![projectId, serviceId].every(id => typeof id === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(id)) ||
      !label(appName, 160) || !label(name, 160) || !positive(revision) ||
      !positive(manifestRevision) || !scopes(item.scopes)) return null;
  // Scopes participate in the service key. Preserve UTF-16 order across locales.
  const granted = [...item.scopes].sort((left, right) => {
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
  const key = digest([owner, appId, serviceId, resource, revision, manifestRevision, protocol.endpoint,
    protocol.version, granted]);
  const icon = publicOrigin(item.appIconUrl) === origin ? item.appIconUrl : null;
  return { key, appId, appName, origin, icon, serviceId, name, resource, endpoint: protocol.endpoint,
    revision, scopes: granted };
}

function selectServices(payload, capability, target = "desktop", owner = null) {
  if (!Array.isArray(payload?.services)) throw new Error("Invalid application services response");
  const entries = new Map();
  const conflicts = new Set();
  if (supportsServices(capability)) {
    for (const item of payload.services) {
      const service = parseService(item, capability, target, owner);
      if (!service) continue;
      // The grant ledger permits only one current resource per instance/service pair.
      const id = JSON.stringify([service.appId, service.serviceId]);
      if (entries.has(id) && entries.get(id).key !== service.key) conflicts.add(id);
      entries.set(id, service);
    }
  }
  for (const id of conflicts) entries.delete(id);
  const apps = new Map();
  const services = new Map();
  for (const service of entries.values()) {
    const { appId, appName, origin, icon, key } = service;
    if (!apps.has(appId)) apps.set(appId, { appId, appName, origin, icon, keys: [] });
    apps.get(appId).keys.push(key);
    services.set(key, service);
  }
  return { apps, services, conflicts: conflicts.size };
}

// Check the authenticated issuer response against the exact local binding.
// The protected application performs signature verification and authorization.
function readCredential(reply, service, session, now = Date.now()) {
  const invalid = () => new Error("Invalid application credential");
  const matches = values => scopes(values) && values.length === service.scopes.length &&
    values.every(value => service.scopes.includes(value));
  if (reply?.tokenType !== "Bearer" || reply.appId !== service.appId ||
      reply.serviceId !== service.serviceId || reply.resource !== service.resource ||
      reply.revision !== service.revision || !matches(reply.scopes) ||
      typeof reply.token !== "string" || reply.token.length > 8192 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(reply.token)) throw invalid();
  const [header, claims] = reply.token.split(".", 2).map(part =>
    JSON.parse(Buffer.from(part, "base64url").toString("utf8")));
  if (header?.alg !== "EdDSA" || header.typ !== "JWT" || !label(header.kid, 160) ||
      claims?.iss !== "mira:cloud-auth" || Object.keys(claims).length !== 11 || claims.sub !== session.account.id ||
      claims.device_id !== session.deviceId || claims.app_id !== service.appId ||
      claims.service_id !== service.serviceId || claims.aud !== service.resource ||
      claims.resource !== service.resource || !matches(claims.scope) ||
      ![claims.iat, claims.nbf, claims.exp].every(positive) ||
      claims.iat * 1000 > now || claims.nbf * 1000 > now || claims.exp * 1000 <= now ||
      claims.nbf < claims.iat || claims.exp - claims.iat > 600 || typeof reply.expiresAt !== "string" ||
      claims.exp * 1000 !== Date.parse(reply.expiresAt)) throw invalid();
  return { token: reply.token, expiresAt: claims.exp * 1000 };
}

module.exports = { supportsServices, selectServices, readCredential, digest };
