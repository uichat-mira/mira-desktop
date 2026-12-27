"use strict";

// DSK-005: Cloud identity belongs to the native shell, NEVER to renderer/local JWT.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createCloudSessionClient, renewalTime } = require("./cloud-session.cjs");
const { createCloudServices } = require("./cloud-services.cjs");
const ORIGIN = "https://cloud-auth.tomzlab.cn";
const CALLBACK = "mira-desktop://oauth/callback";
const SCOPES = Object.freeze([
  "threads:read", "messages:read", "messages:write", "agent:read",
  "agent:approve", "agent:control", "tools:read", "tools:invoke",
  "tools:approve", "tools:control", "artifacts:read",
]);
const SAFE_ERROR = "Mira Cloud 请求失败。请检查网络或稍后重试。";
const DEVICE_REVOKED_MESSAGE = "此设备已在 Mira Cloud 被撤销。重新登记此设备后即可登录。";
// DSK-009: mirrored from @uichat-mira/cloud-auth-contracts. Relay tickets are
// transport-only; they never grant Host tools or business capabilities.
const SERVICE_CREDENTIAL_ISSUER = "mira:cloud-auth";
const RELAY_TRANSPORT_AUDIENCE = "mira:cloud-relay-transport";
const RELAY_TRANSPORT_SCOPE = "relay:transport";
const RELAY_ROOM = /^[A-Za-z0-9._:-]{1,128}$/;
const SERVICE_CREDENTIAL_KID = /^[A-Za-z0-9._-]{1,64}$/;
const RELAY_TICKET_LIFETIME_SECONDS = 600;
const RELAY_TICKET_CLOCK_SKEW_SECONDS = 30;
// OPS-018 Host presence lease is independent of Relay WebSocket ping/pong.
// Refresh well before expiry without replacing an established Relay ticket.
const HOST_PRESENCE_RENEW_MAX_MS = 60_000;
const HOST_PRESENCE_RETRY_MS = 15_000;
const HOST_PRESENCE_RENEW_MIN_MS = 5_000;
function hostPresenceRenewDelay(host) {
  const advertised = Date.parse(host?.lastAdvertisedAt);
  const expires = Date.parse(host?.leaseExpiresAt);
  const leaseMs = expires - advertised;
  if (!Number.isFinite(leaseMs) || leaseMs <= 0) return HOST_PRESENCE_RETRY_MS;
  return Math.min(HOST_PRESENCE_RENEW_MAX_MS,
    Math.max(HOST_PRESENCE_RENEW_MIN_MS, Math.floor(leaseMs / 2)));
}
const RELAY_TICKET_ERROR_CODES = Object.freeze({
  NOT_CONFIGURED: "relay_ticket_not_configured",
  HOST_MISMATCH: "relay_ticket_host_mismatch",
  UNAVAILABLE: "relay_ticket_unavailable",
  REAUTH: "relay_ticket_reauth",
  NOT_AUTHORIZED: "relay_ticket_not_authorized",
  DEVICE_REQUIRED: "relay_ticket_device_required",
  INVALID_RESPONSE: "relay_ticket_invalid_response",
  ABORTED: "relay_ticket_aborted",
});

function relayTicketError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, keys) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length &&
    actual.every((key, index) => key === expected[index]);
}

function decodeJwtSegment(segment) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function validateRelayTicket(ticket, host, accountId) {
  const invalid = () => relayTicketError(RELAY_TICKET_ERROR_CODES.INVALID_RESPONSE,
    "Cloud Relay 票据响应无效，已拒绝使用。");
  if (!hasExactKeys(ticket, ["audience", "expiresAt", "token", "tokenType"]) ||
      typeof ticket.token !== "string" || ticket.token.length < 16 ||
      ticket.token.length > 8192 ||
      ticket.tokenType !== "Bearer" ||
      ticket.audience !== RELAY_TRANSPORT_AUDIENCE ||
      typeof ticket.expiresAt !== "string") throw invalid();

  const parts = ticket.token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw invalid();
  }
  const header = decodeJwtSegment(parts[0]);
  const claims = decodeJwtSegment(parts[1]);
  if (!hasExactKeys(header, ["alg", "kid", "typ"]) || header.alg !== "EdDSA" ||
      header.typ !== "JWT" || !SERVICE_CREDENTIAL_KID.test(header.kid) ||
      !hasExactKeys(claims, ["aud", "device_id", "exp", "iat", "iss", "nbf",
        "relay", "scope", "sub"]) ||
      claims.iss !== SERVICE_CREDENTIAL_ISSUER ||
      claims.sub !== accountId ||
      claims.device_id !== host.deviceId ||
      claims.aud !== RELAY_TRANSPORT_AUDIENCE ||
      !Array.isArray(claims.scope) || claims.scope.length !== 1 ||
      claims.scope[0] !== RELAY_TRANSPORT_SCOPE ||
      !hasExactKeys(claims.relay, ["room", "role"]) ||
      claims.relay.room !== host.relayRoom ||
      claims.relay.role !== "host" ||
      !Number.isSafeInteger(claims.iat) || claims.iat < 0 ||
      !Number.isSafeInteger(claims.nbf) || claims.nbf < claims.iat ||
      !Number.isSafeInteger(claims.exp) || claims.exp <= claims.nbf) {
    throw invalid();
  }
  const now = Math.floor(Date.now() / 1000);
  if (claims.iat > now + RELAY_TICKET_CLOCK_SKEW_SECONDS ||
      claims.nbf > now + RELAY_TICKET_CLOCK_SKEW_SECONDS ||
      claims.exp <= now ||
      claims.exp - claims.iat > RELAY_TICKET_LIFETIME_SECONDS) {
    throw invalid();
  }
  const expiresAt = Date.parse(ticket.expiresAt);
  if (!Number.isFinite(expiresAt) ||
      Math.abs(claims.exp * 1000 - expiresAt) > 2000 ||
      expiresAt <= Date.now()) {
    throw invalid();
  }
  return Object.freeze({
    token: ticket.token,
    tokenType: ticket.tokenType,
    audience: ticket.audience,
    expiresAt: ticket.expiresAt,
    room: claims.relay.room,
    role: claims.relay.role,
  });
}

function validateScopes(input) {
  if (!Array.isArray(input) || input.length > SCOPES.length ||
      input.some((item) => !SCOPES.includes(item))) {
    throw new Error("无效的远程权限范围");
  }
  return SCOPES.filter((scope) => input.includes(scope));
}
function parseCallback(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "mira-desktop:" || url.hostname !== "oauth" ||
      url.pathname !== "/callback" || url.username || url.password ||
      url.port || url.hash) return null;
  const keys = [...url.searchParams.keys()];
  // Accept standard optional OAuth error metadata and RFC 9207 issuer, but
  // continue to reject duplicate, unknown, or untrusted callback parameters.
  const allowed = ["state", "code", "error", "error_description", "error_uri", "iss"];
  if (keys.length < 2 || keys.length > allowed.length ||
      keys.some((key) => !allowed.includes(key) || url.searchParams.getAll(key).length !== 1) ||
      keys.filter((key) => key === "state").length !== 1 ||
      keys.filter((key) => key === "code" || key === "error").length !== 1 ||
      ((keys.includes("error_description") || keys.includes("error_uri")) && !keys.includes("error")) ||
      (url.searchParams.get("error_description") || "").length > 512 ||
      (url.searchParams.get("error_uri") || "").length > 1024 ||
      (keys.includes("iss") && url.searchParams.get("iss") !== ORIGIN)) return null;
  const state = url.searchParams.get("state");
  if (!state || !/^[A-Za-z0-9._~-]{16,512}$/.test(state)) return null;
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error");
  if ((code && !/^mca_v1\.[A-Za-z0-9._~-]+$/.test(code)) ||
      (error && !/^[a-z_]{1,64}$/.test(error))) return null;
  return { state, code, error };
}

function createCloudAccountController(options) {
  const { app, safeStorage, shell, notify, fetcher = globalThis.fetch,
    storagePath = path.join(app.getPath("userData"), "cloud-account.v1.enc"),
    origin = ORIGIN, authorizationTimeoutMs = 10 * 60 * 1000,
    presenceRefreshIntervalMs = null } = options;
  // Origin is controlled by native code, never supplied by renderer.
  if (origin !== ORIGIN && !options.allowTestOrigin) throw new Error("Invalid Cloud Auth origin");
  if (!Number.isSafeInteger(authorizationTimeoutMs) || authorizationTimeoutMs < 1) {
    throw new Error("Invalid OAuth authorization timeout");
  }
  if (presenceRefreshIntervalMs !== null &&
      (!Number.isSafeInteger(presenceRefreshIntervalMs) ||
        presenceRefreshIntervalMs <= 0)) {
    throw new Error("Invalid Host presence refresh interval");
  }
  const sessions = createCloudSessionClient(send);
  let localOwner = null;
  let sessionEpoch = 0;
  let sessionTimer = null;
  let sessionFlight = null;
  const currentCheck = () => sessionFlight?.epoch === sessionEpoch ? sessionFlight.promise : null;
  let record = null;
  let pending = null;
  let authorizationTimer = null;
  let revision = 0;
  let credentialRecoveryAvailable = false;
  let presenceTimer = null;
  let presenceInFlight = false;
  let lastHostPresence = null;
  let policyWriteInFlight = false;
  let relayBusy = false;
  function clearPending() {
    if (authorizationTimer) clearTimeout(authorizationTimer);
    authorizationTimer = null;
    pending = null;
  }
  const empty = { status: "signed_out", account: null, hostId: null,
    scopes: [], message: "", expiresAt: null, permissionsConfigured: false,
    canResetCredentials: false };

  let view = empty;

  const services = createCloudServices({
    request: requestApplication,
    origin, fetcher,
    notify: options.notifyServices ?? (() => {}),
    save(enabledServices) {
      const next = { ...record, enabledServices };
      persist(next);
      record = next;
    },
  });

  function publish(patch) {
    view = { ...view, ...patch };
    services.setSession(view.status === "signed_in" && ownsSession() ? record : null);
    scheduleHostPresenceRefresh(hostPresenceRenewDelay(lastHostPresence));
    notify(status());
    return status();
  }
  const validLocalOwner = (id) => Number.isSafeInteger(id) && id > 0;
  function isLocalOwner(id) {
    return validLocalOwner(id) && localOwner === id;
  }
  function ownsSession() {
    return isLocalOwner(record?.localOwnerUserId);
  }
  // Older sessions can have an automatically registered Host. Only a user
  // action in Remote Access establishes intent to receive new connections.
  function relayEnabled() {
    return record?.relayEnabled === true && Boolean(record.sessionToken &&
      record.permissionsConfigured && record.hostId && ownsSession());
  }
  function hostPresenceEligible() {
    return view.status === "signed_in" && relayEnabled() && Date.parse(record.expiresAt) > Date.now();
  }
  function scheduleHostPresenceRefresh(delayMs) {
    if (presenceTimer) clearTimeout(presenceTimer);
    presenceTimer = null;
    if (!hostPresenceEligible()) return;
    presenceTimer = setTimeout(() => {
      presenceTimer = null;
      void refreshHostPresence();
    }, presenceRefreshIntervalMs ?? delayMs);
    presenceTimer.unref?.();
  }
  async function refreshHostPresence() {
    if (!hostPresenceEligible() || presenceInFlight) return;
    const expectedRevision = revision;
    const hostId = record.hostId;
    presenceInFlight = true;
    let nextDelay = HOST_PRESENCE_RETRY_MS;
    try {
      const host = await requestHost("/v1/hosts", "POST", {});
      if (expectedRevision !== revision || !hostPresenceEligible()) return;
      validateHostPresence(host, hostId);
      lastHostPresence = host;
      nextDelay = hostPresenceRenewDelay(host);
    } catch (error) {
      if (expectedRevision !== revision) return;
      if (error?.code === "reauth") {
        resetRejectedSession(); // Revocation must stop further renewal.
      }
      // An unavailable Cloud Auth request must not be reported as a fresh lease.
      // The server's lease expires normally; retry without exposing the bearer.
    } finally {
      presenceInFlight = false;
      if (expectedRevision === revision) scheduleHostPresenceRefresh(nextDelay);
    }
  }
  function status() {
    return { ...view, scopes: [...view.scopes], relayBusy,
      canReenroll: view.status === "signed_out" && record?.deviceRevoked === true,
      localOwnerBound: Boolean(record?.sessionToken && ownsSession()) };
  }
  function getBoundLocalOwnerUserId() {
    if (!hostPresenceEligible()) return null;
    return record.localOwnerUserId;
  }
  function secureAvailable() {
    return safeStorage.isEncryptionAvailable() &&
      (!safeStorage.getSelectedStorageBackend ||
        safeStorage.getSelectedStorageBackend() !== "basic_text");
  }
  function persist(value) {
    if (!secureAvailable()) throw new Error("系统安全凭据存储不可用，不会明文保存 Cloud Session");
    fs.mkdirSync(path.dirname(storagePath), { recursive: true, mode: 0o700 });
    const buffer = safeStorage.encryptString(JSON.stringify(value));
    const tmp = storagePath + ".tmp";
    try {
      fs.writeFileSync(tmp, buffer, { mode: 0o600, flag: "w" });
      fs.renameSync(tmp, storagePath);
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* no leftover */ }
    }
  }
  function load() {
    if (!secureAvailable()) throw new Error("系统安全凭据存储不可用");
    if (!fs.existsSync(storagePath)) return null;
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(storagePath)));
    if (!parsed || typeof parsed.installationId !== "string" ||
        !/^[0-9a-f-]{36}$/.test(parsed.installationId)) {
      throw new Error("本机 Cloud 身份记录损坏，需要重新配置");
    }
    if (parsed.sessionToken) {
      if (!validLocalOwner(parsed.localOwnerUserId)) {
        throw Object.assign(new Error("旧凭据未记录本地属主"), { code: "missing_owner" });
      }
      const { id, username } = parsed.account ?? {};
      if (typeof id !== "string" || !id || typeof username !== "string" || !username) {
        throw new Error("本机 Cloud 账号信息缺失");
      }
      parsed.account = { id, username };
    }
    return parsed;
  }
  // A Host request arriving during a rotation waits for the verified bearer.
  // Changing owner, disabling relay or signing out supersedes the request.
  async function requestHost(route, method, body) {
    const expected = revision;
    const pendingCheck = currentCheck();
    if (pendingCheck) await pendingCheck;
    if (revision !== expected || view.status !== "signed_in" || !ownsSession() ||
        Date.parse(record.expiresAt) <= Date.now()) {
      throw new Error("云账号或远程访问状态已变化");
    }
    return send(route, method, record.sessionToken, body);
  }

  async function requestApplication(route, method, body) {
    const epoch = sessionEpoch;
    const check = currentCheck();
    if (check) await check;
    if (epoch !== sessionEpoch || view.status !== "signed_in" || !ownsSession() ||
        Date.parse(record.expiresAt) <= Date.now()) throw new Error("云账号已变化");
    const token = record.sessionToken;
    try {
      return await send(route, method, token, body);
    } catch (error) {
      if (error.code === "reauth" && epoch === sessionEpoch && record?.sessionToken === token && !currentCheck()) {
        resetRejectedSession();
      }
      throw error;
    }
  }

  async function send(route, method, token, body) {
    let response;
    try {
      response = await fetcher(origin + route, {
        method, redirect: "error",
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(token ? { authorization: "Bearer " + token } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(12000),
      });
    } catch {
      const err = new Error(SAFE_ERROR);
      err.code = "network";
      throw err;
    }
    if (!response.ok) {
      let serverCode = null;
      try {
        const payload = await response.json();
        if (isRecord(payload) && isRecord(payload.error)) serverCode = payload.error.code;
      } catch { /* bounded error envelope is optional */ }
      if (response.status === 401) {
        const err = new Error("云账号认证已失效，需要重新登录");
        err.code = "reauth";
        err.status = 401;
        if (serverCode) err.serverCode = serverCode;
        throw err;
      }
      if (response.status === 409) {
        const err = new Error("云端权限版本发生变化，请重新登录并确认权限");
        err.code = "conflict";
        err.status = 409;
        throw err;
      }
      const err = new Error(response.status === 403 ? "云端拒绝此操作或设备已被撤销" : SAFE_ERROR);
      err.status = response.status;
      if (serverCode) err.serverCode = serverCode;
      throw err;
    }
    if (response.status === 204) return null;
    try {
      return await response.json();
    } catch {
      const err = new Error("Cloud Auth 返回数据无法识别");
      err.code = "invalid_response";
      throw err;
    }
  }

  // Session invalidation also cancels Host operations. Relay changes alone
  // advance only revision, so they cannot lose a newly rotated credential.
  function invalidateSessionWork() {
    ++sessionEpoch;
    ++revision;
    clearTimeout(sessionTimer);
    relayBusy = false;
    lastHostPresence = null;
    clearPending();
  }
  function resetRejectedSession(message = "云账号会话已撤销或过期，请重新登录；本地 Mira 不受影响。") {
    invalidateSessionWork();
    record = { installationId: record.installationId };
    try {
      persist(record);
      return publish({ ...empty, status: "rejected", message });
    } catch {
      credentialRecoveryAvailable = true;
      record = null;
      return publish({ ...empty, status: "unavailable", canResetCredentials: true,
        message: "无法清除失效的云凭据，已暂停远程访问。请检查系统安全存储。" });
    }
  }
  function scheduleCheck() {
    clearTimeout(sessionTimer);
    const delay = renewalTime(record) - Date.now();
    sessionTimer = setTimeout(() => {
      if (renewalTime(record) > Date.now()) scheduleCheck();
      else void refreshSession();
    }, Math.max(1000, Math.min(delay, 2147483647)));
    sessionTimer.unref?.();
  }
  function publishSession() {
    scheduleCheck();
    const active = relayEnabled();
    return publish({ ...empty, status: "signed_in", account: record.account,
      expiresAt: record.expiresAt, hostId: active ? record.hostId : null,
      scopes: active ? record.scopes : [], permissionsConfigured: active });
  }
  function refreshSession() {
    const pendingCheck = currentCheck();
    if (pendingCheck) return pendingCheck;
    if (!record?.sessionToken || !ownsSession()) return Promise.resolve(status());
    clearTimeout(sessionTimer);
    // Prevent a late 401 from the old bearer from rejecting a rotated one.
    ++revision;
    relayBusy = false;
    const epoch = sessionEpoch;
    // A quick switch away and back must not rotate the same bearer twice.
    const promise = verifySession(epoch, sessionFlight?.promise).finally(() => {
      if (sessionFlight?.epoch === epoch) sessionFlight = null;
    });
    sessionFlight = { epoch, promise };
    return promise;
  }
  async function verifySession(epoch, previous) {
    const current = () => epoch === sessionEpoch;
    const stored = record;
    if (view.status !== "signed_in" || Date.parse(stored.expiresAt) <= Date.now()) {
      publish({ ...empty, status: "checking", message: "正在验证云账号会话" });
    }
    let verified;
    try {
      if (previous) await previous;
      if (!current()) return status();
      verified = await sessions.restore(stored, current);
      if (!current()) {
        if (verified && verified.sessionToken !== stored.sessionToken) void sessions.discard(verified.sessionToken);
        return status();
      }
      // Merge into the current record: relay may have been turned off in flight.
      const next = { ...record, ...verified };
      persist(next);
      record = next;
      return publishSession();
    } catch (error) {
      if (!current()) return status();
      if (error.code === "reauth") return resetRejectedSession();
      if (verified && verified.sessionToken !== stored.sessionToken) {
        void sessions.discard(verified.sessionToken);
        return resetRejectedSession("无法保存已续期的会话，请重新登录云账号。");
      }
      const mismatch = error.code === "identity_mismatch";
      return publish({ ...empty, status: "unavailable", account: stored.account,
        expiresAt: stored.expiresAt, permissionsConfigured: relayEnabled(),
        message: mismatch ? "账号或设备与原会话不符，请退出云账号后重新登录。" :
          "暂时无法验证云账号。已保留本机会话，请重新验证。" });
    }
  }

  function setLocalOwner(userId) {
    if (userId !== null && !validLocalOwner(userId)) throw new Error("本地 Mira 用户 ID 无效");
    if (userId === localOwner) return currentCheck() ?? status();
    localOwner = userId;
    invalidateSessionWork();
    if (!record) return status();
    return restoreOwner();
  }
  function restoreOwner() {
    if (!record.sessionToken) return publish({ ...empty, message: record.deviceRevoked ? DEVICE_REVOKED_MESSAGE : "" });
    if (!ownsSession()) {
      return publish({ ...empty, status: "unavailable",
        message: !localOwner ? "等待本地登录验证" : "请切回原本地账号管理云登录。" });
    }
    view = empty;
    return refreshSession();
  }
  async function initialize() {
    if (record) return currentCheck() ?? status();
    try {
      record = load();
      if (!record) {
        const fresh = { installationId: crypto.randomUUID() };
        persist(fresh);
        record = fresh;
      }
    } catch (error) {
      credentialRecoveryAvailable = secureAvailable() && fs.existsSync(storagePath);
      let message = "系统安全凭据存储不可用；本地 Mira 不受影响。";
      if (credentialRecoveryAvailable) {
        const reason = error.code === "missing_owner" ? "旧凭据缺少本地账号信息" : "本机加密 Cloud 凭据无法读取";
        message = reason + "。可重置本机记录，旧云端会话不会自动撤销。";
      }
      return publish({ ...empty, status: "unavailable", canResetCredentials: credentialRecoveryAvailable, message });
    }
    return restoreOwner();
  }
  function resetLocalCredentials() {
    if (!credentialRecoveryAvailable || record || !secureAvailable()) {
      throw new Error("当前不允许重置 Cloud 凭据");
    }
    // This explicit recovery may rotate the device identity. Never silently
    // overwrite an unreadable record or claim the remote session was revoked.
    const fresh = { installationId: crypto.randomUUID() };
    persist(fresh);
    ++revision;
    clearPending();
    lastHostPresence = null;
    record = fresh;
    credentialRecoveryAvailable = false;
    return publish({ status: "signed_out", account: null, hostId: null,
      scopes: [], permissionsConfigured: false, expiresAt: null,
      canResetCredentials: false,
      message: "已重置本机 Cloud 凭据；旧云端会话未确认撤销，请在 Cloud Portal 检查并撤销旧设备。" });
  }
  async function begin(localOwnerUserId, reenroll = false) {
    if (!isLocalOwner(localOwnerUserId)) {
      throw new Error("本地 Mira 用户 ID 无效");
    }
    if (!secureAvailable()) throw new Error("系统安全凭据存储不可用，无法安全登录");
    if (!record || view.status === "unavailable") throw new Error("请先恢复本机云账号状态");
    if (pending) throw new Error("已有登录流程正在等待浏览器授权");
    if (view.status === "checking") throw new Error("正在验证云账号，请稍候");
    if (record && record.sessionToken) throw new Error("请先退出当前云账号");
    if (reenroll && !status().canReenroll) throw new Error("当前设备无法重新登记");
    if (!reenroll && record?.deviceRevoked === true) throw new Error(DEVICE_REVOKED_MESSAGE);
    if (reenroll && !record.reenrollmentId) {
      // Reuse the candidate after a lost exchange response to avoid registering a second device.
      const recoveryRecord = { ...record, reenrollmentId: crypto.randomUUID() };
      persist(recoveryRecord);
      record = recoveryRecord;
    }
    const verifier = crypto.randomBytes(32).toString("base64url");
    const state = crypto.randomBytes(32).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const transaction = {
      state, verifier, localOwnerUserId, revision: ++revision,
      installationId: reenroll ? record.reenrollmentId : record.installationId,
    };
    pending = transaction;
    authorizationTimer = setTimeout(() => {
      if (pending !== transaction || transaction.revision !== revision) return;
      ++revision;
      clearPending();
      publish({ status: "signed_out", message: "云账号授权等待超时，请重新发起登录。" });
    }, authorizationTimeoutMs);
    authorizationTimer.unref?.();
    const params = new URLSearchParams({
      response_type: "code", client_id: "mira-desktop", redirect_uri: CALLBACK,
      state, code_challenge: challenge, code_challenge_method: "S256",
    });
    // Show an immediate cancel action even if the OS takes time to launch the browser.
    publish({ status: "authorizing", message: "请在系统浏览器完成授权，完成后会自动返回 Mira。" });
    try {
      await shell.openExternal(origin + "/v1/oauth/authorize?" + params.toString());
    } catch {
      if (pending !== transaction || transaction.revision !== revision) return status();
      ++revision;
      clearPending();
      publish({ status: "signed_out", message: "无法打开系统浏览器，请重试。" });
      throw new Error("无法打开系统浏览器");
    }
    // An early callback, timeout or cancellation may finish before openExternal resolves.
    return status();
  }
  function cancelAuthorization() {
    if (!pending) return status();
    ++revision;
    clearPending();
    return publish({ status: "signed_out", message: "已取消云账号授权，可重新发起登录。" });
  }
  async function configureHost(selected, expectedRevision, confirmPolicy) {
    const host = await requestHost("/v1/hosts", "POST", {});
    if (expectedRevision !== revision) return null;
    if (!host || !host.id || typeof host.id !== "string" || host.deviceId !== record.deviceId) {
      throw new Error("Cloud Host 注册响应无效");
    }
    const snapshot = await requestHost("/v1/hosts/" + encodeURIComponent(host.id) + "/grants",
      "GET");
    if (expectedRevision !== revision) return null;
    if (!snapshot || snapshot.hostId !== host.id || snapshot.accountId !== record.account.id ||
        !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
        typeof snapshot.policyConfigured !== "boolean" ||
        !Array.isArray(snapshot.policyScopes)) {
      throw new Error("云端 Host 权限快照无效");
    }
    // Server-owned policy wins over previously selected local scopes, on retry too.
    const existingPolicy = snapshot.policyConfigured;
    const scopes = existingPolicy ? validateScopes(snapshot.policyScopes) : selected;
    if (existingPolicy && scopes.some(scope => !selected.includes(scope))) {
      if (!await confirmPolicy(scopes) || expectedRevision !== revision) return null;
    }
    if (!existingPolicy) {
      const policy = await requestHost("/v1/hosts/" + encodeURIComponent(host.id) + "/grant-policy",
        "PUT", { expectedRevision: snapshot.revision, scopes });
      if (expectedRevision !== revision) return null;
      if (!policy || !Number.isSafeInteger(policy.revision) || policy.hostId !== host.id) {
        throw new Error("云端权限保存响应无效");
      }
    }
    if (expectedRevision !== revision) return null;
    const { requestedScopes: _completedSelection, ...saved } = record;
    const enabled = { ...saved, hostId: host.id, scopes, permissionsConfigured: true, relayEnabled: true };
    persist(enabled);
    record = enabled;
    lastHostPresence = host;
    return { hostId: host.id, scopes, existingPolicy };
  }
  function currentPolicyOwner(verifiedLocalOwnerUserId) {
    if (!hostPresenceEligible() || !validLocalOwner(verifiedLocalOwnerUserId) ||
        record.localOwnerUserId !== verifiedLocalOwnerUserId) {
      throw new Error("只有当前绑定的 Mira 本地账户才能调整此 Host 权限");
    }
    const currentRevision = revision;
    const hostId = record.hostId;
    const accountId = record.account?.id;
    const stillOwner = () => currentRevision === revision &&
      hostPresenceEligible() &&
      record?.hostId === hostId &&
      record?.localOwnerUserId === verifiedLocalOwnerUserId;
    return { hostId, accountId, stillOwner };
  }
  async function trustedHostPolicySnapshot(context) {
    const snapshot = await requestHost("/v1/hosts/" +
      encodeURIComponent(context.hostId) + "/grants", "GET");
    if (!context.stillOwner()) {
      throw new Error("云账号或本地用户已变更，权限操作已取消");
    }
    if (!snapshot || snapshot.hostId !== context.hostId ||
        snapshot.accountId !== context.accountId || !snapshot.policyConfigured ||
        !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 ||
        !Array.isArray(snapshot.policyScopes)) {
      throw new Error("Cloud Auth Host 权限快照无效");
    }
    return { revision: snapshot.revision, scopes: validateScopes(snapshot.policyScopes) };
  }
  async function readHostPolicy(verifiedLocalOwnerUserId) {
    const context = currentPolicyOwner(verifiedLocalOwnerUserId);
    try { return await trustedHostPolicySnapshot(context); }
    catch (error) {
      if (error.code === "reauth" && context.stillOwner()) resetRejectedSession();
      throw error;
    }
  }
  async function updateHostPolicy(selectedScopes, verifiedLocalOwnerUserId,
    expectedServerRevision, confirmWidening) {
    const selected = validateScopes(selectedScopes);
    if (policyWriteInFlight) throw new Error("已有云端权限保存操作正在进行");
    if (!Number.isSafeInteger(expectedServerRevision) || expectedServerRevision < 0) {
      throw new Error("需要先读取 Cloud Auth 最新 Host 权限版本");
    }
    const context = currentPolicyOwner(verifiedLocalOwnerUserId);
    policyWriteInFlight = true;
    try {
      const snapshot = await trustedHostPolicySnapshot(context);
      if (snapshot.revision !== expectedServerRevision) {
        throw new Error("Host 权限版本已变化，请重新打开编辑面板后再保存");
      }
      const added = selected.filter((scope) => !snapshot.scopes.includes(scope));
      if (added.length > 0) {
        // Confirmation is owned by Electron Main, against the fresh SERVER
        // snapshot. A renderer-supplied stale cache cannot waive this prompt.
        if (typeof confirmWidening !== "function" ||
            !(await confirmWidening(added))) {
          throw new Error("已取消扩大 Host 权限");
        }
        if (!context.stillOwner()) {
          throw new Error("云账号或本地用户已变更，权限操作已取消");
        }
      }
      if (snapshot.scopes.length !== selected.length ||
          snapshot.scopes.some((scope, index) => scope !== selected[index])) {
        const result = await requestHost("/v1/hosts/" +
          encodeURIComponent(context.hostId) + "/grant-policy", "PUT",
          { expectedRevision: snapshot.revision, scopes: selected });
        if (!context.stillOwner()) {
          throw new Error("云账号已变更，拒绝恢复旧用户状态");
        }
        if (!result || result.hostId !== context.hostId ||
            !Number.isSafeInteger(result.revision) ||
            result.revision <= snapshot.revision ||
            !Array.isArray(result.scopes)) {
          throw new Error("Cloud Auth 权限保存响应无效");
        }
        const actual = validateScopes(result.scopes);
        if (actual.length !== selected.length ||
            actual.some((scope, index) => selected[index] !== scope)) {
          throw new Error("云端保存的权限与用户选择不一致");
        }
      }
      if (!context.stillOwner()) {
        throw new Error("云账号或本地用户已变更，权限操作已取消");
      }
      record = { ...record, scopes: selected };
      persist(record);
      return publish({ scopes: selected, message:
        "Host 授权上限已保存到 Cloud Auth；Desktop 将按快照刷新生效，单设备缩小或撤销继续有效。" });
    } catch (error) {
      if (error?.code === "reauth" && context.stillOwner()) resetRejectedSession();
      if (error?.code === "conflict") {
        throw new Error("Host 权限版本已变化，请重新打开编辑面板后再保存");
      }
      throw error;
    } finally {
      policyWriteInFlight = false;
    }
  }

  function publishConfiguredHost(result) {
    return publish({ status: "signed_in", account: record.account,
      expiresAt: record.expiresAt, hostId: result.hostId,
      scopes: result.scopes, permissionsConfigured: true,
      message: result.existingPolicy
        ? "云账号已登录，已保留云端原有 Host 权限；本页可调整 Host 上限，单手机限制仍在 Cloud Portal 管理。"
        : "云账号已登录，Host 权限范围已保存。实际调用仍由 Desktop Gateway 决定。" });
  }
  function requireRelayOwner(userId) {
    if (!record?.sessionToken || !ownsSession() || userId !== localOwner) {
      throw new Error("只有绑定的 Mira 本地账户才能管理云中继");
    }
  }
  async function enableRelay(scopes, userId, confirmPolicy) {
    requireRelayOwner(userId);
    if (view.status !== "signed_in" || relayEnabled() || relayBusy) {
      throw new Error("当前无法开启云中继");
    }
    const selected = validateScopes(scopes);
    const expected = ++revision;
    relayBusy = true;
    publish({ message: "" });
    try {
      const result = await configureHost(selected, expected, confirmPolicy);
      if (expected !== revision) return status();
      relayBusy = false;
      return result ? publishConfiguredHost(result) : publish({ message: "已取消开启云中继。" });
    } catch (error) {
      if (expected !== revision) return status();
      relayBusy = false;
      if (error.code === "reauth") return resetRejectedSession();
      return publish({ message: "未能开启云中继，请检查网络和授权后重试。" });
    }
  }
  function disableRelay(userId) {
    requireRelayOwner(userId);
    if (!relayEnabled() && !relayBusy && !view.permissionsConfigured) return status();
    const disabled = { ...record, relayEnabled: false, permissionsConfigured: false, hostId: null, scopes: [] };
    ++revision;
    relayBusy = false;
    lastHostPresence = null;
    // Keep the shutdown in memory even if a concurrent rotation is the
    // first operation able to persist it.
    record = disabled;
    try { persist(disabled); }
    catch {
      return publish({ status: "unavailable", hostId: null, scopes: [], permissionsConfigured: true,
        message: "已暂停远程访问，未能保存关闭设置。请重试，重启后可能恢复。" });
    }
    return publish({ hostId: null, scopes: [], permissionsConfigured: false, message: "" });
  }
  function relayFailure(error, expectedRevision) {
    if (expectedRevision !== revision) {
      return relayTicketError(RELAY_TICKET_ERROR_CODES.ABORTED,
        "云账号状态已变化，已丢弃过期的 Relay 票据请求。");
    }
    if (error?.code === "reauth" || error?.status === 401) {
      resetRejectedSession();
      return relayTicketError(RELAY_TICKET_ERROR_CODES.REAUTH,
        "云账号会话已失效，请重新登录；本地 Mira 不受影响。");
    }
    if (error?.status === 403) {
      return relayTicketError(
        error.serverCode === "SERVICE_CREDENTIAL_DEVICE_REQUIRED"
          ? RELAY_TICKET_ERROR_CODES.DEVICE_REQUIRED
          : RELAY_TICKET_ERROR_CODES.NOT_AUTHORIZED,
        "云端未授权当前 Host 使用 Mira Relay 传输；本地功能不受影响。");
    }
    if (error?.code === "invalid_response") {
      return relayTicketError(RELAY_TICKET_ERROR_CODES.INVALID_RESPONSE,
        "Cloud Relay 票据响应无效，已拒绝使用。");
    }
    return relayTicketError(RELAY_TICKET_ERROR_CODES.UNAVAILABLE,
      "Cloud Relay 票据暂时不可用；本地功能与已恢复的会话不受影响。");
  }
  function validateHostPresence(host, expectedHostId) {
    const invalid = () => relayTicketError(RELAY_TICKET_ERROR_CODES.INVALID_RESPONSE,
      "Cloud Host 归属响应无效，已拒绝申请 Relay 票据。");
    if (!isRecord(host) || typeof host.id !== "string" ||
        typeof host.deviceId !== "string" ||
        host.deviceId.length < 1 || host.deviceId.length > 128 ||
        typeof host.relayRoom !== "string" || !RELAY_ROOM.test(host.relayRoom) ||
        (host.availability !== "available" && host.availability !== "offline")) {
      throw invalid();
    }
    if (host.id !== expectedHostId || host.deviceId !== record.deviceId) {
      throw relayTicketError(RELAY_TICKET_ERROR_CODES.HOST_MISMATCH,
        "云端返回的 Host 归属与本机 Cloud Host 不匹配，已拒绝申请 Relay 票据。");
    }
    if (host.availability !== "available") {
      throw relayTicketError(RELAY_TICKET_ERROR_CODES.NOT_AUTHORIZED,
        "当前 Host 在云端不可用，暂时无法申请 Relay 票据；本地功能不受影响。");
    }
    return host;
  }
  async function requestRelayHostTicket() {
    if (!hostPresenceEligible() || !isRecord(record.account) ||
        typeof record.account.id !== "string" || !record.account.id ||
        typeof record.hostId !== "string") {
      throw relayTicketError(RELAY_TICKET_ERROR_CODES.NOT_CONFIGURED,
        "当前没有已完成 Host 配置的 Cloud Session，无法申请 Relay 票据。");
    }
    const accountId = record.account.id;
    const expectedRevision = revision;
    let host;
    try {
      // Refresh the server-owned Host lease and read the authoritative room.
      // The renderer never supplies an account, room, role, or audience.
      host = await requestHost("/v1/hosts", "POST", {});
    } catch (error) {
      throw relayFailure(error, expectedRevision);
    }
    if (expectedRevision !== revision) throw relayFailure(null, expectedRevision);
    host = validateHostPresence(host, record.hostId);
    lastHostPresence = host;
    scheduleHostPresenceRefresh(hostPresenceRenewDelay(host));
    let ticket;
    try {
      ticket = await requestHost("/v1/service-credentials", "POST", {
        audience: RELAY_TRANSPORT_AUDIENCE,
        relay: { room: host.relayRoom, role: "host" },
      });
    } catch (error) {
      throw relayFailure(error, expectedRevision);
    }
    if (expectedRevision !== revision) throw relayFailure(null, expectedRevision);
    return validateRelayTicket(ticket, host, accountId);
  }
  // DSK-007: only the authenticated Electron main process may read the runtime
  // Host grant ledger. This is NOT a Relay ticket or a business authorization.
  async function requestHostGrantSnapshot() {
    if (!hostPresenceEligible() || !isRecord(record.account) ||
        typeof record.account.id !== "string" || typeof record.hostId !== "string") {
      const error = new Error("Cloud Host grant snapshot is not configured");
      error.code = "cloud_grant_not_configured";
      throw error;
    }
    const expectedRevision = revision;
    const hostId = record.hostId;
    const accountId = record.account.id;
    let snapshot;
    try {
      snapshot = await requestHost("/v1/hosts/" + encodeURIComponent(hostId) + "/grants",
        "GET");
    } catch (error) {
      if (expectedRevision !== revision) {
        const aborted = new Error("Cloud Host grant request superseded");
        aborted.code = "cloud_grant_aborted";
        throw aborted;
      }
      if (error?.code === "reauth" || error?.status === 401) {
        resetRejectedSession();
        const rejected = new Error("Cloud Session expired");
        rejected.code = "cloud_grant_reauth";
        throw rejected;
      }
      const failed = new Error("Cloud Host grant snapshot unavailable");
      failed.code = error?.status === 403 ? "cloud_grant_not_authorized" :
        "cloud_grant_unavailable";
      throw failed;
    }
    if (expectedRevision !== revision || record?.hostId !== hostId ||
        record?.account?.id !== accountId || view.status !== "signed_in") {
      const aborted = new Error("Cloud Host grant request superseded");
      aborted.code = "cloud_grant_aborted";
      throw aborted;
    }
    // The Backend performs the complete OPS-020 schema and time verification;
    // native checks its own account/Host binding before crossing child IPC.
    if (!isRecord(snapshot) || snapshot.hostId !== hostId ||
        snapshot.accountId !== accountId ||
        !Number.isSafeInteger(snapshot.revision) ||
        typeof snapshot.validUntil !== "string" ||
        !Number.isFinite(Date.parse(snapshot.validUntil)) ||
        Date.parse(snapshot.validUntil) <= Date.now()) {
      const invalid = new Error("Cloud Host grant snapshot invalid");
      invalid.code = "cloud_grant_invalid_response";
      throw invalid;
    }
    return snapshot;
  }

  async function withRelayHostTicket(consumer) {
    if (typeof consumer !== "function") {
      throw new Error("Relay 票据只能交给受信任的原生连接消费接口");
    }
    const expected = revision;
    const ticket = await requestRelayHostTicket();
    if (expected !== revision || !hostPresenceEligible()) throw relayFailure(null, expected);
    // The ticket is delivered only to trusted native code. It is never stored
    // in the renderer-visible status, local JWT/DB, or logs.
    await consumer(ticket);
  }
  async function handleCallback(rawUrl) {
    const parsed = parseCallback(rawUrl);
    if (!parsed || !pending || parsed.state !== pending.state) return false;
    const transaction = pending;
    clearPending(); // single-use; also cancel the authorization timeout
    if (parsed.error || !parsed.code) {
      publish({ status: "signed_out", message: "浏览器授权未完成，请重新发起。" });
      return true;
    }
    // Do not keep displaying a cancel action that cannot cancel an exchanged bearer.
    publish({ status: "checking", message: "正在完成云账号登录…" });
    let result;
    try {
      result = await sessions.exchange({
        grant_type: "authorization_code", client_id: "mira-desktop",
        redirect_uri: CALLBACK, code: parsed.code, code_verifier: transaction.verifier,
        installation_id: transaction.installationId, platform: "desktop",
      });
      if (transaction.revision !== revision) return true;
      const authenticated = { installationId: transaction.installationId, ...result,
        localOwnerUserId: transaction.localOwnerUserId };
      persist(authenticated);
      record = authenticated;
      publishSession();
    } catch (error) {
      if (transaction.revision !== revision) return true;
      const revoked = error.status === 400 && error.serverCode === "OAUTH_DEVICE_REVOKED";
      if (revoked) {
        record = { installationId: record.installationId, deviceRevoked: true };
        try { persist(record); }
        catch { publish({ ...empty, status: "unavailable", message: "无法保存设备状态，请检查系统安全存储。" }); return true; }
      }
      publish({ ...empty, message: revoked ? DEVICE_REVOKED_MESSAGE : "云登录失败，请重新验证。" });
    } finally {
      if (result && result.sessionToken !== record?.sessionToken) void sessions.discard(result.sessionToken);
    }
    return true;
  }
  async function signOut() {
    if (!record || !localOwner || (record.sessionToken && !ownsSession())) throw new Error("请使用原本地账号退出云登录");
    invalidateSessionWork();
    const epoch = sessionEpoch;
    const token = record?.sessionToken;
    const fresh = { installationId: record.installationId };
    if (record.deviceRevoked) fresh.deviceRevoked = true;
    try { persist(fresh); }
    catch {
      if (token) void sessions.discard(token);
      return publish({ ...empty, status: "unavailable", account: record.account,
        message: "无法保存退出状态，已暂停远程访问。请检查系统安全存储。" });
    }
    record = fresh;
    publish({ ...empty });
    if (token) {
      try { await sessions.logout(token); }
      catch {
        if (sessionEpoch === epoch && view.status === "signed_out") {
          publish({ message: "本机已退出云账号，但云端撤销未确认。可前往 Cloud Portal 撤销该设备。" });
        }
      }
    }
    return status();
  }
  return { services, initialize, setLocalOwner, isLocalOwner, refreshSession, begin, cancelAuthorization, handleCallback, enableRelay, disableRelay,
    resetLocalCredentials, signOut, status, withRelayHostTicket,
    requestHostGrantSnapshot, readHostPolicy, updateHostPolicy, getBoundLocalOwnerUserId };
}

module.exports = { createCloudAccountController, parseCallback, validateScopes, SCOPES,
  RELAY_TICKET_ERROR_CODES };
