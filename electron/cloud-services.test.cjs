"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { selectServices, readCredential } = require("./application-services-v1.cjs");
const { createCloudServices, CHANNEL } = require("./cloud-services.cjs");

const capability = { type: "mcp", version: "2026-07-28", transport: "streamable-http" };
const endpoint = "https://example.test/mcp";
const entry = {
  appId: "app-test-001", appName: "Example", name: "Mail", projectId: "project", serviceId: "mail",
  type: "mcp", protocol: { name: "mcp", version: capability.version, endpoint },
  resource: endpoint, scopes: ["mail.read"], revision: 1, manifestRevision: 2,
};
const second = { ...entry, appId: "app-test-002" };
const session = { localOwnerUserId: 7, sessionToken: "fixture-only", deviceId: "device",
  account: { id: "account" }, expiresAt: new Date(Date.now() + 86400000).toISOString() };
const encode = object => Buffer.from(JSON.stringify(object)).toString("base64url");
function ticket(item = entry, patch = {}) {
  const { appId, serviceId, resource, revision, scopes } = item;
  const iat = Math.floor(Date.now() / 1000);
  const claims = { iss: "mira:cloud-auth", sub: session.account.id, device_id: session.deviceId,
    app_id: appId, service_id: serviceId, resource, aud: resource, scope: scopes,
    iat, nbf: iat, exp: iat + 300, ...patch };
  const token = encode({ alg: "EdDSA", typ: "JWT", kid: "fixture" }) + "." + encode(claims) + ".fixture";
  return { appId, serviceId, resource, revision, scopes, tokenType: "Bearer", token,
    expiresAt: new Date(claims.exp * 1000).toISOString() };
}

function fixture(t, services = [entry]) {
  const calls = [], sent = [], saved = [];
  const child = Object.assign(new EventEmitter(), { connected: true, send: message => sent.push(message) });
  const state = { services, credential: item => ticket(item) };
  const request = async (path, method, body) => {
    calls.push({ path, method, body });
    if (method === "GET") return { services: await state.services };
    return state.credential(state.services.find(s => path.includes("/" + s.appId + "/")));
  };
  const api = createCloudServices({ request, notify() {}, save: value => saved.push(value),
    fetcher: async (url, options) => {
      calls.push({ url, options });
      return new Response("icon", { headers: { "content-type": "image/png" } });
    }, origin: "https://issuer.test" });
  const ready = () => child.emit("message", { channel: CHANNEL, type: "ready", capability });
  const result = (job, names) => child.emit("message", { channel: CHANNEL, type: "tools", id: job.id, names });
  t.after(api.attach(child));
  api.setSession(session);
  const list = () => api.status().apps.flatMap(app => app.services);
  return { api, calls, state, list, sent, saved, ready, result, child };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("selects individual services for each host before grouping and quarantines conflicting declarations", () => {
  const mobile = { ...entry, serviceId: "mobile", targets: ["mobile"] };
  const items = [entry, { ...entry, serviceId: "desktop", targets: ["desktop"] }, mobile,
    { ...entry, type: "chat", serviceId: "conversation" }, null, { ...entry, targets: [] },
    { ...entry, protocol: { ...entry.protocol, version: "legacy" } },
    { ...entry, protocol: { ...entry.protocol, transport: "stdio" } },
    { ...entry, protocol: { ...entry.protocol, endpoint: "https://other.test/mcp" } },
    { ...entry, resource: "http://example.test/mcp" }, second, { ...second, revision: 2 }];
  const desktop = selectServices({ services: items }, capability);
  assert.equal(desktop.apps.size, 1);
  assert.equal(desktop.conflicts, 1);
  assert.deepEqual([...desktop.services.values()].map(s => s.serviceId), ["mail", "desktop"]);
  const phone = selectServices({ services: items }, capability, "mobile");
  assert.deepEqual([...phone.services.values()].map(s => s.serviceId), ["mail", "mobile"]);
  assert.equal(selectServices({ services: items }, null).apps.size, 0);
  assert.equal(selectServices({ services: [entry] }, { ...capability, version: "old" }).apps.size, 0);
});

test("discovery requires a capable child and explicit opt-in, with separate agent choice and no relay", async t => {
  const f = fixture(t, [{ ...entry, appIconUrl: "https://example.test/brand" }, second]);
  assert.equal(f.api.status().phase, "hidden");
  assert.equal(f.calls.length, 0);
  f.ready();
  await Promise.all([f.api.refresh(), f.api.refresh()]);
  assert.deepEqual(f.calls.map(c => c.path), ["/v1/application-services"]);
  const [a, b] = f.list();
  assert.equal(a.enabled, false);
  assert.notEqual(a.key, b.key);
  assert.equal(f.sent.length, 0);
  assert.match(await f.api.brand(entry.appId), /^data:image\/png/);
  assert.equal(f.calls[1].options.credentials, "omit");
  assert.equal(f.calls[1].options.redirect, "error");
  assert.equal(f.calls[1].options.headers, undefined);
  f.api.change(a.key, "enable");
  f.api.change(a.key, "retry");
  await flush();
  assert.equal(f.sent.length, 1);
  assert.deepEqual(f.calls.at(-1), { path: "/v1/application-services/app-test-001/mail/credential",
    method: "POST", body: { resource: endpoint, expectedRevision: 1 } });
  assert.equal(f.list()[0].allowAgent, false);
  f.result(f.sent[0], ["search"]);
  f.api.change(a.key, "allow");
  assert.equal(f.list()[0].allowAgent, true);
  assert.equal(f.list()[1].enabled, false);
  assert.doesNotMatch(JSON.stringify([f.api.status(), f.saved]), /fixture|token|deviceId/);
  f.api.change(a.key, "disable");
  f.result(f.sent[0], ["late"]);
  assert.equal(f.sent.at(-1).type, "retire");
  assert.deepEqual(f.list()[0].tools, []);
});

test("confirms only the active agent choice after a live catalog check", async t => {
  const f = fixture(t);
  f.ready();
  await f.api.refresh();
  const { key } = f.list()[0];
  f.api.change(key, "enable");
  await flush();
  const job = f.sent[0];
  assert.equal(job.allowAgent, false);
  f.result(job, ["search"]);
  const check = requestId => f.child.emit("message", { channel: CHANNEL, type: "check", id: job.id, requestId });
  check("before");
  f.api.change(key, "allow");
  assert.deepEqual(f.sent.at(-1), { channel: CHANNEL, type: "permission", id: job.id, allowAgent: true });
  check("allowed");
  await flush();
  assert.deepEqual(f.sent.at(-1), { channel: CHANNEL, type: "confirmed", id: job.id, requestId: "allowed" });
  f.state.services = [];
  check("withdrawn");
  await flush();
  assert.equal(f.sent.at(-1).type, "retire");
  assert.deepEqual(f.sent.filter(m => m.type === "confirmed").map(m => m.requestId), ["allowed"]);
});

test("icon-only refresh preserves preference, grant revisions, withdrawals and failures stop stale tools", async t => {
  const f = fixture(t);
  f.ready();
  await f.api.refresh();
  const { key } = f.list()[0];
  f.api.change(key, "enable");
  await flush();
  f.result(f.sent[0], ["search"]);
  f.state.services = [{ ...entry, appIconUrl: "https://example.test/other" }];
  await f.api.refresh();
  assert.equal(f.sent.length, 1);
  assert.equal(f.list()[0].state, "ready");
  f.state.services = [{ ...entry, revision: 2 }];
  await f.api.refresh();
  assert.equal(f.sent.at(-1).type, "retire");
  assert.equal(f.list()[0].enabled, false);
  assert.throws(() => f.api.change(key, "enable"));
  f.api.change(f.list()[0].key, "enable");
  await flush();
  f.state.services = Promise.reject(new Error("offline"));
  await f.api.refresh();
  assert.equal(f.api.status().phase, "unavailable");
  assert.deepEqual(f.list()[0].tools, []);
  f.state.services = [];
  await f.api.refresh();
  assert.deepEqual(f.list(), []);
  assert.deepEqual(f.saved.at(-1), []);
});

test("rejects wrong account, device, revision, resource, scope and expired or substituted short tickets", () => {
  for (const patch of [{ sub: "other" }, { device_id: "another" }, { app_id: second.appId },
    { resource: "https://other.test" }, { aud: "wrong" }, { scope: ["write"] }, { exp: 1 }]) {
    assert.throws(() => readCredential(ticket(entry, patch), entry, session));
  }
  assert.throws(() => readCredential({ ...ticket(), revision: 2 }, entry, session));
  assert.throws(() => readCredential({ ...ticket(), token: "mcs_v1.a.b" }, entry, session));
});

test("a rejected grant affects only that instance and cannot silently re-enable after refresh", async t => {
  const f = fixture(t, [entry, second]);
  f.state.credential = item => {
    if (item.appId === entry.appId) throw Object.assign(new Error("changed"), { status: 409 });
    return ticket(item);
  };
  f.ready();
  await f.api.refresh();
  for (const service of f.list()) f.api.change(service.key, "enable");
  await flush();
  const live = f.sent.find(m => m.type === "discover");
  f.result(live, ["search"]);
  assert.equal(f.list()[0].enabled, false);
  assert.deepEqual(f.list()[1].tools, ["search"]);
  assert.equal(f.calls.filter(c => c.method === "POST").length, 2);
});

test("late directory and credential responses cannot cross identities or a child disconnect", async t => {
  const gate = Promise.withResolvers();
  const f = fixture(t, gate.promise);
  f.ready();
  f.api.setSession(null);
  gate.resolve([entry]);
  await flush();
  assert.deepEqual(f.list(), []);
  const issue = Promise.withResolvers();
  f.state.services = [entry];
  f.state.credential = () => issue.promise;
  f.api.setSession(session);
  await f.api.refresh();
  f.api.change(f.list()[0].key, "enable");
  f.api.setSession({ ...session, sessionToken: "changed", localOwnerUserId: 8 });
  issue.resolve(ticket());
  await flush();
  assert.equal(f.list()[0].enabled, false);
  assert.equal(f.sent.some(m => m.type === "discover"), false);
  f.child.emit("disconnect");
  assert.equal(f.api.status().phase, "hidden");
  assert.deepEqual(f.list(), []);
});

test("restore reuses only the confirmed owner and revisions, and unchanged services survive relay changes", async t => {
  const f = fixture(t);
  f.ready();
  await f.api.refresh();
  const { key } = f.list()[0];
  f.api.change(key, "enable");
  f.api.change(key, "allow");
  await flush();
  const enabledServices = f.saved.at(-1);
  f.api.setSession({ ...session, relayEnabled: true, enabledServices });
  assert.equal(f.calls.length, 2);
  f.api.setSession({ ...session, sessionToken: "rotated", enabledServices });
  await f.api.refresh();
  assert.equal(f.list()[0].allowAgent, true);
  assert.equal(f.calls.filter(call => call.method === "POST").length, 2);
  f.api.setSession({ ...session, localOwnerUserId: 9, enabledServices });
  await f.api.refresh();
  assert.equal(f.list()[0].enabled, false);
  assert.throws(() => f.api.change(key, "enable"));
  assert.equal(f.calls.filter(call => call.method === "POST").length, 2);
});

test("a live approval check cannot postpone ticket renewal or turn normal expiry into failure", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Math.floor(Date.now() / 1000) * 1000 });
  const f = fixture(t);
  f.ready();
  await f.api.refresh();
  const { key } = f.list()[0];
  f.api.change(key, "enable");
  f.api.change(key, "allow");
  await flush();
  const job = f.sent[0];
  f.result(job, ["search"]);
  t.mock.timers.tick(240000);
  f.child.emit("message", { channel: CHANNEL, type: "check", id: job.id, requestId: "active" });
  await flush();
  t.mock.timers.tick(30000);
  await flush();
  const renewed = f.sent.at(-1);
  assert.equal(renewed.type, "renew");
  assert.equal(renewed.id, job.id);
  assert.ok(renewed.expiresAt > job.expiresAt);
  t.mock.timers.tick(31000);
  await flush();
  assert.equal(f.list()[0].state, "ready");
  assert.equal(f.sent.filter(m => m.type === "discover").length, 1);
  f.state.services = [];
  t.mock.timers.tick(240000);
  await flush();
  assert.equal(f.sent.at(-1).type, "retire");
  assert.equal(f.list().length, 0);
});
