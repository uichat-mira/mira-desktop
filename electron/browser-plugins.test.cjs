"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { createPluginHost, preview, execute } = require("./browser-plugins.cjs");

const site = "https://example.org";
const pkg = { id: "sample", name: "Sample", sites: [site], version: 1, permissions: ["read", "panel"],
  selector: 'a[href*="/issues/"]', script: "return {lines:rows};" };

function fixture(t) {
  const folder = path.join(__dirname, "../.test-artifact");
  fs.mkdirSync(folder, { recursive: true });
  const root = fs.mkdtempSync(path.join(folder, "plugins-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const host = createPluginHost({ root, resolveLease() {}, allowedUrl: url => url });
  const wc = Object.assign(new EventEmitter(), { getURL: () => "https://other.example/", isDestroyed: () => false });
  host.attach("tab", "account", wc);
  const change = (action, data = pkg, source = "user") => host.change("tab", {
    action, id: data.id, pkg: data, source, approvedDigest: preview(data, source).digest,
  });
  return { host, change, wc, root };
}

test("origin, limited selectors and source are validated before execution", () => {
  for (const sites of [[], ["file:///tmp"], ["data:foo"], ["https://*.test"], ["http://example.org"], [site + "/path"], [site, site]]) {
    assert.throws(() => preview({ ...pkg, sites }), /INVALID_SITE/);
  }
  assert.throws(() => preview({ ...pkg, selector: "*:has(input)" }));
  assert.throws(() => preview({ ...pkg, permissions: ["read,panel"] }));
  assert.throws(() => preview(pkg, "builtin"), /INVALID_SOURCE/);
  assert.throws(() => preview({ ...pkg, preload: "/tmp" }));
});

test("built-in identity is bound to the bundled script and chosen origin", async t => {
  const { host, change } = fixture(t);
  const outline = host.outline([site]);
  assert.throws(() => preview(outline), /INVALID_SOURCE/);
  assert.throws(() => preview({ ...outline, script: "return {};" }, "builtin"), /INVALID_SOURCE/);
  const result = await change("install", outline, "builtin");
  assert.equal(result.plugins[0].source, "builtin");
  assert.equal(result.plugins[0].applicable, false);
  assert.deepEqual(await execute(outline, { rows: ["One", "Two"], query: "one" }), { lines: ["One"] });
});

test("updates keep revoked sites off while allowing newly approved sites", async t => {
  const { host, change } = fixture(t);
  const sites = [site, "https://b.example"];
  await change("install", { ...pkg, sites });
  await host.change("tab", { action: "revoke", site, id: pkg.id });
  const { plugins } = await change("update", { ...pkg, version: 2, sites: [...sites, "https://c.example"] });
  assert.deepEqual(plugins[0].grants, ["https://b.example", "https://c.example"]);
  const granted = await host.change("tab", { action: "grant", site, id: pkg.id });
  assert.ok(granted.plugins[0].grants.includes(site));
});

test("a stalled renderer cannot leave an author request pending", async t => {
  const { host, wc } = fixture(t);
  wc.getURL = () => site;
  wc.isLoadingMainFrame = () => false;
  wc.executeJavaScriptInIsolatedWorld = () => new Promise(() => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = host.author("tab", site, { ...pkg, pluginAction: "request" }, () => {});
  t.mock.timers.tick(5000);
  await assert.rejects(pending, /timed out/);
  assert.equal(host.list("tab").proposal, undefined);
});

test("revocation survives rollback and no version can be installed over a newer one", async t => {
  const { host, change } = fixture(t);
  await change("install");
  await assert.rejects(change("update"), /INVALID_VERSION/);
  await change("update", { ...pkg, version: 2 });
  await host.change("tab", { action: "revoke", site, id: pkg.id });
  const { plugins } = await change("rollback");
  assert.equal(plugins[0].version, 1);
  assert.deepEqual(plugins[0].grants, []);
});

test("stale lease and interrupted writes cannot publish a replacement", async t => {
  const { wc, change, host, root } = fixture(t);
  await change("install");
  const update = { ...pkg, version: 2 };
  fs.renameSync(root, root + "-held");
  try {
    fs.writeFileSync(root, "blocked");
    await assert.rejects(change("update", update));
    assert.equal(host.list("tab").plugins[0].version, 1);
  } finally {
    fs.unlinkSync(root);
    fs.renameSync(root + "-held", root);
  }
  const pending = change("update", update);
  wc.emit("destroyed");
  await assert.rejects(pending, /STALE_LEASE/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "account.json")))[0].pkg.version, 1);
});

test("no host functions or writable state without storage permission", async () => {
  const script = "return {lines:[typeof process,typeof fetch,typeof require,typeof document,typeof WebSocket]};";
  assert.deepEqual((await execute({ ...pkg, script }, {})).lines, Array(5).fill("undefined"));
  await assert.rejects(execute({ ...pkg, script: "return {lines:[],state:'secret'};" }, {}));
});
