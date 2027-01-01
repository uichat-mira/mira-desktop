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
const { session, ticket } = require("./fixtures/cloud-ticket.cjs");

test("service identity uses locale-independent scope order", () => {
  const select = scopes => selectServices({ services: [{ ...entry, scopes }] }, capability)
    .services.values().next().value;
  const service = select(["mail.read", "Mail.send", "mail.archive"]);
  assert.deepEqual(service.scopes, ["Mail.send", "mail.archive", "mail.read"]);
  assert.equal(service.key, select(["mail.archive", "mail.read", "Mail.send"]).key);
});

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
      return state.image ? state.image() : png();
    }, origin: "https://issuer.test" });
  const ready = () => child.emit("message", { channel: CHANNEL, type: "ready", capability });
  const result = (job, names) => child.emit("message", { channel: CHANNEL, type: "tools", id: job.id, names });
  t.after(api.attach(child));
  api.setSession(session);
  const list = () => api.status().apps.flatMap(app => app.services);
  return { api, calls, state, list, sent, saved, ready, result, child };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

const branded = { ...entry, appIconUrl: "https://example.test/icon.png?v=2" };
const png = () => new Response("icon", { headers: { "content-type": "image/png" } });

test("brand requests coalesce, recover after failure and survive an unchanged catalog refresh", async t => {
  const f = fixture(t, [branded]);
  f.ready();
  await f.api.refresh();
  let resolve;
  f.state.image = () => new Promise(done => { resolve = done; });
  const fetch = () => f.api.brand(entry.appId);
  const one = fetch(), two = fetch();
  assert.equal(f.calls.filter(c => c.url).length, 1);
  resolve(new Response("invalid", { headers: { "content-type": "text/html" } }));
  assert.deepEqual(await Promise.all([one, two]), [null, null]);
  const next = fetch();
  await f.api.refresh();
  resolve(png());
  const data = await next;
  assert.match(data, /^data:image\/png;base64,/);
  assert.equal(await fetch(), data);
  assert.equal(f.calls.filter(c => c.url).length, 2);
  const before = f.api.status().apps[0].iconKey;
  await f.api.reload();
  assert.notEqual(f.api.status().apps[0].iconKey, before);
  assert.equal(f.calls.some(c => c.method === "POST"), false);
  assert.deepEqual(f.sent, []);
});

test("replacement, withdrawal and sign-out invalidate even an in-flight brand response", async t => {
  const f = fixture(t, [branded]);
  f.ready();
  await f.api.refresh();
  const pending = [];
  f.state.image = () => new Promise(done => pending.push(done));
  const old = f.api.brand(entry.appId);
  f.state.services = [{ ...branded, appIconUrl: "https://example.test/next.png" }];
  await f.api.refresh();
  const changed = f.api.brand(entry.appId);
  f.state.services = [];
  await f.api.refresh();
  assert.equal(await f.api.brand(entry.appId), null);
  f.state.services = [branded];
  await f.api.refresh();
  const stale = f.api.brand(entry.appId);
  f.api.setSession(null);
  f.api.setSession({ ...session, sessionToken: "replacement" });
  await f.api.refresh();
  const current = f.api.brand(entry.appId);
  assert.equal(pending.length, 4);
  for (const done of pending) done(png());
  assert.deepEqual(await Promise.all([old, changed, stale]), [null, null, null]);
  assert.match(await current, /^data:image\/png/);
});

test("only a public same-origin image may replace a missing Mira ID brand", async t => {
  const https = require("node:https");
  const dns = require("node:dns");
  const { Readable } = require("node:stream");
  const f = fixture(t, [branded]);
  f.ready();
  await f.api.refresh();
  f.state.image = () => new Response(null, { status: 404 });
  const records = [{ address: "1.1.1.1", family: 4 }];
  t.mock.method(dns, "lookup", (_host, _opts, done) => done(null, records));
  let statusCode = 302;
  const get = t.mock.method(https, "get", (url, opts, accept) => {
    const req = new EventEmitter();
    queueMicrotask(() => opts.lookup(url.hostname, { all: true }, (err, answers) => {
      if (err) return req.emit("error", err);
      assert.equal(answers, records);
      accept(Object.assign(Readable.from([Buffer.from("icon")]), {
        statusCode, headers: { "content-type": "image/png" },
      }));
    }));
    return req;
  });
  const fetch = () => f.api.brand(entry.appId);
  assert.equal(await fetch(), null);
  statusCode = 200;
  for (const address of ["127.0.0.1", "169.254.169.254", "10.1.2.3", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
    records.push({ address, family: address.includes(":") ? 6 : 4 });
    assert.equal(await fetch(), null);
    records.pop();
  }
  assert.match(await fetch(), /^data:image\/png/);
  const [url, opts] = get.mock.calls.at(-1).arguments;
  assert.equal(url.href, branded.appIconUrl);
  assert.equal(opts.headers, undefined);
  assert.equal(opts.agent, false);
  assert.ok(opts.signal);
  const count = get.mock.callCount();
  for (const appIconUrl of ["http://example.test/icon", "https://foreign.test/icon",
    "https://u:p@example.test/icon", "https://example.test/icon#x", "https://example.test/icon?access_token=x"]) {
    f.state.services = [{ ...entry, appIconUrl }];
    await f.api.refresh();
    assert.equal(await fetch(), null);
  }
  assert.equal(get.mock.callCount(), count);
  assert.equal(f.calls.filter(c => c.url).length, count);
  assert.equal(f.calls.some(c => c.method === "POST"), false);
});

test("rejected redirects, invalid MIME types and oversized brand bodies never enter the cache", async t => {
  const f = fixture(t, [branded]);
  f.ready();
  await f.api.refresh();
  for (const response of [
    () => Promise.reject(new Error("redirect")),
    () => new Response("bad", { headers: { "content-type": "image/svg+xml" } }),
    () => new Response(new Uint8Array(256 * 1024 + 1), { headers: { "content-type": "image/png" } }),
  ]) {
    f.state.image = response;
    assert.equal(await f.api.brand(entry.appId), null);
  }
  f.state.image = png;
  assert.match(await f.api.brand(entry.appId), /^data:image\/png/);
});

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
  assert.throws(() => readCredential({ ...ticket(entry), revision: 2 }, entry, session));
  assert.throws(() => readCredential({ ...ticket(entry), token: "mcs_v1.a.b" }, entry, session));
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
  issue.resolve(ticket(entry));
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
