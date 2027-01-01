"use strict";

// First-party Mira Cloud Session protocol. No Electron, local user, Host or Relay state.
const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isToken = value => typeof value === "string" && /^mcs_v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
const DAY = 24 * 60 * 60 * 1000;

function renewalTime(session) {
  const expiry = Date.parse(session.expiresAt);
  const lifetime = expiry - session.savedAt;
  return expiry - Math.min(DAY, Math.max(0, lifetime / 10));
}

function readSession(payload, previous, now) {
  const { account, deviceId, expiresAt } = payload ?? {};
  if (typeof account?.id !== "string" || !account.id ||
      typeof account.username !== "string" || !account.username ||
      typeof deviceId !== "string" || !DEVICE_ID.test(deviceId) ||
      typeof expiresAt !== "string" || !expiresAt.endsWith("Z") || !(Date.parse(expiresAt) > now)) {
    throw new Error("Cloud Auth 会话响应无效");
  }
  // A v1 record created before deviceId was saved learns it only from the
  // authenticated restore response. The local installationId is not a deviceId.
  if (previous && (previous.account?.id !== account.id ||
      (previous.deviceId !== undefined && previous.deviceId !== deviceId))) {
    throw Object.assign(new Error("Mira ID 或设备不匹配"), { code: "identity_mismatch" });
  }
  return { account: { id: account.id, username: account.username }, deviceId, expiresAt };
}

function createCloudSessionClient(request) {
  const logout = token => request("/v1/auth/logout", "POST", token);

  async function discard(token) {
    if (!isToken(token)) return;
    try { await logout(token); }
    catch { /* A late grant is never retained. The server still enforces expiry. */ }
  }

  async function issued(payload, previous) {
    const token = payload?.sessionToken;
    if (!isToken(token) || token === previous?.sessionToken) throw new Error("Cloud Auth 凭据响应无效");
    const savedAt = Date.now();
    try {
      return { ...readSession(payload, previous, savedAt), sessionToken: token, savedAt };
    } catch (error) {
      await discard(token);
      throw error;
    }
  }

  async function exchange(body) {
    return issued(await request("/v1/oauth/token", "POST", null, body));
  }

  async function restore(stored, current) {
    const token = stored.sessionToken;
    if (!isToken(token)) throw new Error("本机云凭据无效");
    const payload = await request("/v1/auth/session", "GET", token);
    if (!current()) return null;
    const now = Date.now();
    const verified = readSession(payload, stored, now);
    const savedAt = Number.isFinite(stored.savedAt) && stored.savedAt <= now ? stored.savedAt : now;
    const session = { ...verified, sessionToken: token, savedAt };
    if (now < renewalTime(session)) return session;
    // Rotation invalidates the previous secret. Never retry this POST on its
    // own: an uncertain result must go back through GET /session first.
    return issued(await request("/v1/auth/session/renew", "POST", token), session);
  }

  return { exchange, restore, logout, discard };
}

module.exports = { createCloudSessionClient, renewalTime };
