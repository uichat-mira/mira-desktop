
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { CHANNEL } = require("./cloud-services.cjs");

test("secondary Electron instance cannot initialize Cloud OAuth, Backend or a window", async () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  let quits = 0;
  let controllerStarts = 0;
  let backendStarts = 0;
  let browserHostStarts = 0;
  let workspaceFileStarts = 0;
  let windowStarts = 0;
  const app = {
    isPackaged: true,
    requestSingleInstanceLock: () => false,
    quit: () => { quits += 1; },
    on: () => {},
    getPath: (name) => "/fixture/" + name,
    whenReady: () => Promise.resolve(),
  };
  const electron = {
    app,
    BrowserWindow: class { constructor() { windowStarts += 1; } },
    dialog: { showErrorBox: () => {} },
    ipcMain: { handle: () => {} },
    net: { fetch: () => {} },
    safeStorage: {},
    shell: {},
  };
  const mockedRequire = (name) => {
    if (name === "electron") return electron;
    if (name === "path") return path;
    if (name === "fs") return {
      existsSync: () => true,
      readFileSync: () => "test-secret",
      mkdirSync: () => {},
      statSync: () => ({ isDirectory: () => true }),
    };
    if (name === "child_process") return {
      execFileSync: () => {},
      spawn: () => {
        backendStarts += 1;
        return { stdout: null, stderr: null, on: () => {}, kill: () => {} };
      },
    };
    if (name === "./cloud-account.cjs") return {
      createCloudAccountController: () => {
        controllerStarts += 1;
        return { initialize: () => {} };
      },
    };
    if (name === "./cloud-relay-ticket-ipc.cjs") return {
      attachCloudRelayTicketIpc: () => {},
      attachCloudHostGrantIpc: () => {},
    };
    if (name === "./browser-host.cjs") return {
      createDesktopBrowserHost: () => {
        browserHostStarts += 1;
        return { releaseAll: () => {}, dispose: () => {} };
      },
      attachDesktopBrowserIpc: () => {
        browserHostStarts += 1;
        return { dispose: () => {} };
      },
    };
    if (name === "./browser-observation-ipc.cjs") return {
      attachBrowserObservationIpc: () => {
        browserHostStarts += 1;
        return { dispose: () => {} };
      },
    };
    if (name === "./workspace-files.cjs") return { attachWorkspaceFileIpc: () => { workspaceFileStarts += 1; } };
    if (name === "./window-shell.cjs") return {
      getWindowShellOptions: () => ({}),
    };
    if (name === "./dev-backend.cjs") return {
      DEV_BACKEND_NODE_BINARY_ENV: "UI_CHAT_DEV_NODE_BINARY",
      DEV_BACKEND_OWNER_ENV: "UI_CHAT_DEV_OWN_BACKEND",
      assertBackendIpcOwnership: () => {},
      assertBackendPortAvailable: async () => {},
      createDevBackendWatcher: () => ({ close: () => {} }),
      createRestartQueue: () => ({ request: async () => {}, whenIdle: async () => {} }),
      resolveDevBackendLaunch: () => ({}),
      terminateOwnedChild: async () => {},
    };
    if (name.endsWith("runtime.config.cjs")) return {
      backend: { host: "127.0.0.1", port: 6000 },
    };
    throw new Error("Unexpected require in secondary-instance fixture: " + name);
  };
  vm.runInNewContext(mainSource, {
    require: mockedRequire,
    __dirname: path.join(__dirname, "__single_instance_fixture__"),
    process: { argv: ["electron", "main.cjs"], platform: "win32", pid: 123, execPath: "electron", resourcesPath: "/resources", env: {} },
    fetch: async () => ({ ok: true }),
    console: { log: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    Buffer,
  }, { filename: "electron/main.cjs", timeout: 1000 });
  // The mock whenReady resolves even after quit, reproducing the startup race.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(quits, 1, "a secondary instance requests termination");
  assert.equal(controllerStarts, 0, "secondary must not own Cloud OAuth");
  assert.equal(backendStarts, 0, "secondary must not start the Backend");
  assert.equal(browserHostStarts, 0, "secondary must not initialize Browser Host");
  assert.equal(workspaceFileStarts, 0, "secondary must not register workspace file native actions");
  assert.equal(windowStarts, 0, "secondary must not open a competing window");
});

const { createCloudAccountController, parseCallback, validateScopes,
  RELAY_TICKET_ERROR_CODES } = require("./cloud-account.cjs");

// Keep the production entrypoint bound to Chromium networking. Controller
// fixtures alone cannot detect a regression to Electron's Node/undici fetch.
test("Electron main wires native Cloud Auth to Chromium net.fetch", () => {
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /\bnet\b[^}]*\}\s*=\s*require\(["']electron["']\)/);
  const start = main.indexOf("cloudAccount = createCloudAccountController({");
  assert.notEqual(start, -1, "native Cloud Account controller must be constructed");
  assert.match(main, /UI_CHAT_CLOUD_IPC_CHILD:\s*"1"/,
    "packaged Backend must be explicitly marked as the native IPC child");
  const end = main.indexOf("notify:", start);
  assert.ok(end > start, "Cloud Account controller must have a notify boundary");
  assert.match(
    main.slice(start, end),
    /\bfetcher:\s*\(input,\s*init\)\s*=>\s*net\.fetch\(input,\s*init\)\s*,/,
    "Cloud Auth must not silently fall back to Electron's Node fetch",
  );
});

test("macOS dev bundle declares the OAuth scheme before native registration", () => {
  const preparePath = path.join(
    __dirname, "..", "scripts", "prepare-electron-macos-dev.mjs",
  );
  execFileSync(process.execPath, ["--check", preparePath], { stdio: "pipe" });
  const prepare = fs.readFileSync(preparePath, "utf8");
  const main = fs.readFileSync(path.join(__dirname, "main.cjs"), "utf8");

  assert.match(prepare, /CFBundleURLTypes/);
  assert.match(prepare, /mira-desktop/);
  assert.match(prepare, /com\.tomz\.uichat\.dev/);
  assert.match(prepare, /CFBundleTypeRole/);
  assert.match(prepare, /lsregister/);
  assert.match(
    main,
    /process\.platform\s*===\s*["']darwin["'][\s\S]{0,600}setAsDefaultProtocolClient\(["']mira-desktop["']\)/,
    "prepared macOS dev bundles must attempt native protocol registration",
  );
});


const RELAY_AUDIENCE = "mira:cloud-relay-transport";
const RELAY_SCOPE = "relay:transport";
const RELAY_ROOM = "room_dGVzdC1yb29t";

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeTicket(options = {}) {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const ttl = options.ttl ?? 300;
  const header = {
    alg: "EdDSA", typ: "JWT", kid: "cloud-auth-2026-10",
    ...(options.header || {}),
  };
  const claims = {
    iss: "mira:cloud-auth",
    sub: "account-a",
    device_id: DEVICE_A,
    aud: RELAY_AUDIENCE,
    scope: [RELAY_SCOPE],
    relay: { room: RELAY_ROOM, role: "host" },
    iat: now,
    nbf: now,
    exp: now + ttl,
    ...(options.claims || {}),
  };
  if (options.omit) for (const key of options.omit) delete claims[key];
  return [base64urlJson(header), base64urlJson(claims), "c2lnbmF0dXJl"].join(".");
}

const DEVICE_A = "73cb16ba-7260-4fb2-a613-ad351139b57a";
const futureExpiry = () => new Date(Date.now() + 86_400_000).toISOString();

function issuedTicket(options = {}) {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const ttl = options.ttl ?? 300;
  return {
    token: options.token ?? makeTicket({ ...options, now, ttl }),
    tokenType: options.tokenType ?? "Bearer",
    audience: options.responseAudience ?? RELAY_AUDIENCE,
    expiresAt: options.responseExpiresAt ?? new Date((now + ttl) * 1000).toISOString(),
  };
}

function hostPayload(overrides = {}) {
  return {
    id: "host-1", deviceId: DEVICE_A, displayName: "Mira Desktop",
    clientVersion: "1.0.0", availability: "available", relayRoom: RELAY_ROOM,
    registeredAt: "2026-10-25T12:00:00.000Z",
    lastAdvertisedAt: "2026-10-25T12:00:30.000Z",
    leaseExpiresAt: "2026-10-25T12:02:30.000Z",
    ...overrides,
  };
}

function fixture() {
  const artifactRoot = path.resolve(__dirname, "..", ".test-artifact");
  fs.mkdirSync(artifactRoot, { recursive: true });
  const dir = fs.mkdtempSync(path.join(artifactRoot, "mira-cloud-"));
  const store = path.join(dir, "cloud.v1.enc");
  const opened = [];
  const calls = [];
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "dpapi",
    encryptString: (s) => Buffer.from("encrypted:" + Buffer.from(s).toString("base64")),
    decryptString: (b) => Buffer.from(b.toString().slice("encrypted:".length), "base64").toString(),
  };
  let offline = false;
  let storedPolicy = null;
  let policyRevision = 0;
  let beforePolicyPut = null;
  let beforeSessionRestore = null;
  let beforeOpenExternal = null;
  let beforeServiceCredential = null;
  let grantSnapshot = null;
  let beforeGrantRead = null;
  let hostFailuresRemaining = 0;
  let hostHandler = null;
  let serviceCredentialHandler = null;
  const fetcher = async (url, opts) => {
    calls.push({ url, opts });
    if (offline) throw new Error("connection reset");
    if (url.endsWith("/v1/application-services")) return Response.json({ services: [] });
    if (url.endsWith("/v1/oauth/token")) return Response.json({
      sessionToken: "mcs_v1.session.secret",
      account: { id: "account-a", username: "test-a" },
      deviceId: DEVICE_A, expiresAt: futureExpiry(),
    });
    if (url.endsWith("/v1/hosts") && opts.method === "POST") {
      if (hostFailuresRemaining > 0) {
        --hostFailuresRemaining;
        return Response.json({ code: "TEMPORARILY_UNAVAILABLE" }, { status: 503 });
      }
      if (hostHandler) {
        const custom = await hostHandler({ url, opts });
        if (custom) return custom;
      }
      return Response.json({ id: "host-1", deviceId: DEVICE_A,
        displayName: "Mira Desktop", clientVersion: "1.0.0",
        availability: "available", relayRoom: RELAY_ROOM,
        registeredAt: "2026-10-25T12:00:00.000Z",
        lastAdvertisedAt: "2026-10-25T12:00:30.000Z",
        leaseExpiresAt: "2026-10-25T12:02:30.000Z" });
    }
    if (url.endsWith("/v1/service-credentials") && opts.method === "POST") {
      if (beforeServiceCredential) await beforeServiceCredential();
      if (serviceCredentialHandler) {
        const custom = await serviceCredentialHandler({ url, opts });
        if (custom) return custom;
      }
      return Response.json(issuedTicket());
    }
    if (url.endsWith("/v1/hosts/host-1/grants")) {
      if (beforeGrantRead) await beforeGrantRead();
      if (grantSnapshot) return Response.json(grantSnapshot);
      return Response.json({ hostId: "host-1", accountId: "account-a",
        revision: policyRevision, policyConfigured: Boolean(storedPolicy),
        policyScopes: storedPolicy || [] });
    }
    if (url.endsWith("/v1/hosts/host-1/grant-policy")) {
      const custom = beforePolicyPut ? await beforePolicyPut({ url, opts }) : null;
      if (custom instanceof Response) return custom;
      const input = JSON.parse(opts.body);
      if (input.expectedRevision !== policyRevision) {
        return Response.json({ error: { code: "HOST_GRANT_STALE_REVISION" } },
          { status: 409 });
      }
      storedPolicy = input.scopes;
      policyRevision += 1;
      return Response.json({ hostId: "host-1", revision: policyRevision,
        scopes: storedPolicy });
    }
    if (url.endsWith("/v1/auth/session")) {
      if (beforeSessionRestore) await beforeSessionRestore();
      return Response.json({ account: { id: "account-a", username: "test-a" }, deviceId: DEVICE_A, expiresAt: futureExpiry() });
    }
    if (url.endsWith("/v1/auth/logout")) return new Response(null, { status: 204 });
    throw new Error("unexpected route " + url);
  };
  const build = (overrides = {}) => {
    const controller = createCloudAccountController({
      app: { getPath: () => dir }, safeStorage: storage,
      shell: { openExternal: async (url) => {
        opened.push(url);
        if (beforeOpenExternal) await beforeOpenExternal();
      } },
      notify: () => {}, fetcher, storagePath: store,
      ...overrides,
    });
    controller.setLocalOwner(7);
    return controller;
  };
  const read = () => JSON.parse(storage.decryptString(fs.readFileSync(store)));
  const save = value => fs.writeFileSync(store, storage.encryptString(JSON.stringify(value)));
  return { dir, store, opened, calls, build, storage, fetcher, read, save,
    setOffline: (yes) => { offline = yes; },
    setStoredPolicy: (scopes) => { storedPolicy = scopes; policyRevision = 7; },
    failHostRegistration: (count = 1) => { hostFailuresRemaining = count; },
    setBeforePolicyPut: (hook) => { beforePolicyPut = hook; },
    setBeforeSessionRestore: (hook) => { beforeSessionRestore = hook; },
    setBeforeOpenExternal: (hook) => { beforeOpenExternal = hook; },
    setBeforeServiceCredential: (hook) => { beforeServiceCredential = hook; },
    setGrantSnapshot: (snapshot) => { grantSnapshot = snapshot; },
    setBeforeGrantRead: (hook) => { beforeGrantRead = hook; },
    setHostHandler: (handler) => { hostHandler = handler; },
    setServiceCredentialHandler: (handler) => { serviceCredentialHandler = handler; } };
}

async function completeOAuth(f, controller, scopes) {
  await controller.initialize();
  await controller.begin(7, scopes);
  const state = new URL(f.opened.at(-1)).searchParams.get("state");
  await controller.handleCallback(
    "mira-desktop://oauth/callback?state=" + state + "&code=mca_v1.id.secret");
}

async function signIn(f, controller, scopes = ["threads:read"]) {
  await completeOAuth(f, controller, scopes);
  assert.equal(controller.status().status, "signed_in");
  assert.equal(controller.status().permissionsConfigured, true);
}

function rejectsCode(promise, code) {
  return assert.rejects(promise, (error) => error.code === code);
}

test("rejects wrong protocols, duplicate parameters, fragments and invalid scopes", () => {
  assert.equal(parseCallback("https://attacker/callback?state=a&code=b"), null);
  assert.equal(parseCallback("mira-desktop://oauth/callback?code=mca_v1.x.y&state=" + "a".repeat(20) + "&state=evil"), null);
  assert.equal(parseCallback("mira-desktop://oauth/callback?code=mca_v1.x.y&state=" + "a".repeat(20) + "#fragment"), null);
  assert.throws(() => validateScopes(["tools:*"]));
  assert.deepEqual(validateScopes(["tools:read", "threads:read", "threads:read"]), ["threads:read", "tools:read"]);
});

test("native PKCE exchanges once and automatically configures the Host without exposing the bearer", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const signedIn = [];
  const controller = f.build({ notify(view) {
    if (view.status === "signed_in") signedIn.push([view.relayBusy, view.permissionsConfigured]);
  } });
  await controller.initialize();
  await assert.rejects(controller.begin(7, ["tools:*"]));
  assert.equal(f.opened.length, 0);
  const selected = ["threads:read"];
  await controller.begin(7, selected);
  selected.push("tools:invoke");
  assert.equal(controller.status().status, "authorizing");
  assert.equal(f.opened.length, 1);
  const authorization = new URL(f.opened[0]);
  assert.equal(authorization.hostname, "cloud-auth.tomzlab.cn");
  assert.equal(authorization.searchParams.get("client_id"), "mira-desktop");
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  const state = authorization.searchParams.get("state");
  assert.equal(await controller.handleCallback("mira-desktop://oauth/callback?state=WRONG&code=mca_v1.id.secret"), false);
  assert.equal(controller.status().status, "authorizing");
  assert.equal(await controller.handleCallback("mira-desktop://oauth/callback?state=" + state + "&code=mca_v1.id.secret"), true);
  assert.equal(controller.status().status, "signed_in");
  assert.deepEqual(signedIn, [[true, false], [false, true]]);
  assert.equal(controller.status().permissionsConfigured, true);
  assert.deepEqual(f.calls.map(c => new URL(c.url).pathname), [
    "/v1/oauth/token", "/v1/hosts", "/v1/hosts/host-1/grants", "/v1/hosts/host-1/grant-policy",
  ]);
  assert.deepEqual(controller.status().scopes, ["threads:read"]);
  const put = f.calls.find((c) => c.url.endsWith("/grant-policy"));
  assert.deepEqual(JSON.parse(put.opts.body), { expectedRevision: 0, scopes: ["threads:read"] });
  assert.equal(JSON.stringify(controller.status()).includes("mcs_v1."), false);
  assert.equal(fs.readFileSync(f.store, "utf8").includes("mcs_v1."), false);
  assert.equal(await controller.handleCallback("mira-desktop://oauth/callback?state=" + state + "&code=mca_v1.id.secret"), false);
  const restored = f.build();
  await restored.initialize();
  assert.equal(restored.status().status, "signed_in");
  f.setOffline(true);
  await restored.signOut();
  assert.equal(restored.status().status, "signed_out");
  assert.match(restored.status().message, /云端撤销未确认/);
});

test("only a revoked installation can start explicit OAuth re-enrollment", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  let responseCode = "OAUTH_INVALID_GRANT";
  const exchanges = [];
  const account = { id: "account-a", username: "test-a" };
  const expiresAt = futureExpiry();
  const fetcher = async (url, opts) => {
    if (url.endsWith("/v1/oauth/token")) {
      exchanges.push(JSON.parse(opts.body));
      if (responseCode === "network") throw new Error("connection reset");
      return responseCode ? Response.json({ error: { code: responseCode } }, { status: 400 })
        : Response.json({ sessionToken: "mcs_v1.session.secret", account, expiresAt, deviceId: DEVICE_A });
    }
    if (url.endsWith("/v1/auth/session")) return Response.json({ account, expiresAt, deviceId: DEVICE_A });
    if (url.endsWith("/v1/hosts")) return Response.json(hostPayload());
    if (url.endsWith("/grants")) return Response.json({
      hostId: "host-1", accountId: account.id, revision: 0, policyConfigured: false, policyScopes: [],
    });
    if (url.endsWith("/grant-policy")) return Response.json({ hostId: "host-1", revision: 1, scopes: [] });
    throw new Error("unexpected route " + url);
  };
  async function finish(controller, index = -1) {
    const state = new URL(f.opened.at(index)).searchParams.get("state");
    return controller.handleCallback("mira-desktop://oauth/callback?state=" + state + "&code=mca_v1.id.secret");
  }
  const first = f.build({ fetcher });
  await first.initialize();
  await assert.rejects(first.begin(7, [], true), /重新登记/);
  await first.begin(7);
  await finish(first);
  assert.equal(first.status().canReenroll, false);
  responseCode = "OAUTH_DEVICE_REVOKED";
  await first.begin(7);
  await finish(first);
  assert.equal(first.status().canReenroll, true);
  const originalId = exchanges[1].installation_id;
  assert.equal(originalId, exchanges[0].installation_id);

  const restored = f.build({ fetcher });
  await restored.initialize();
  assert.equal(restored.status().canReenroll, true);
  await assert.rejects(restored.begin(7), /重新登记/);
  await restored.begin(7, [], true);
  restored.cancelAuthorization();
  assert.equal(restored.status().canReenroll, true);
  assert.equal(await finish(restored), false);

  responseCode = "network";
  await restored.begin(7, [], true);
  await finish(restored);
  assert.equal(restored.status().canReenroll, true);

  const retry = f.build({ fetcher });
  assert.equal((await retry.initialize()).canReenroll, true);
  responseCode = null;
  await retry.begin(7, [], true);
  await finish(retry);
  assert.equal(retry.status().status, "signed_in");
  assert.equal(retry.status().canReenroll, false);
  assert.equal(retry.status().permissionsConfigured, true);
  assert.deepEqual(retry.status().scopes, []);
  assert.notEqual(exchanges[2].installation_id, originalId);
  assert.equal(exchanges[3].installation_id, exchanges[2].installation_id);
  assert.notEqual(exchanges[3].code_verifier, exchanges[2].code_verifier);
  const afterSuccess = f.build({ fetcher });
  assert.equal((await afterSuccess.initialize()).status, "signed_in");
});

test("Cloud Host renews its OPS-018 directory lease while a healthy Relay socket stays established", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build({ presenceRefreshIntervalMs: 20 });
  await signIn(f, controller);
  const countAdvertisements = () => f.calls.filter((call) =>
    call.url.endsWith("/v1/hosts") && call.opts.method === "POST").length;
  const initial = countAdvertisements();
  await new Promise((resolve) => setTimeout(resolve, 95));
  assert.ok(countAdvertisements() > initial,
    "native Host renews presence without recycling a healthy Relay ticket");
  assert.equal(f.calls.filter((call) =>
    call.url.endsWith("/v1/service-credentials")).length, 0,
    "presence refresh does not acquire another transport ticket");
  assert.equal(controller.status().localOwnerBound, true);
  await controller.signOut();
  const afterLogout = countAdvertisements();
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(countAdvertisements(), afterLogout,
    "sign-out stops the trusted Host presence refresh");
});

test("restored signed-in Desktop resumes Host lease renewal without a second OAuth login", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const first = f.build();
  await signIn(f, first);
  const restored = f.build({ presenceRefreshIntervalMs: 20 });
  await restored.initialize();
  assert.equal(restored.status().status, "signed_in");
  const before = f.calls.filter((call) =>
    call.url.endsWith("/v1/hosts") && call.opts.method === "POST").length;
  await new Promise((resolve) => setTimeout(resolve, 75));
  const after = f.calls.filter((call) =>
    call.url.endsWith("/v1/hosts") && call.opts.method === "POST").length;
  assert.ok(after > before);
  assert.equal(f.calls.filter((call) =>
    call.url.endsWith("/v1/oauth/token")).length, 1,
    "restored Host refresh never reauthenticates as a new account");
  await restored.signOut();
});

test("in-flight Host presence renewal cannot reactivate after Cloud sign-out", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build({ presenceRefreshIntervalMs: 15 });
  await signIn(f, controller);
  let releaseRenewal;
  f.setHostHandler(() => new Promise((resolve) => { releaseRenewal = resolve; }));
  for (let tick = 0; tick < 30 && !releaseRenewal; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(typeof releaseRenewal, "function");
  await controller.signOut();
  releaseRenewal(Response.json(hostPayload()));
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(controller.status().status, "signed_out");
  const postCalls = f.calls.filter((call) =>
    call.url.endsWith("/v1/hosts") && call.opts.method === "POST");
  assert.equal(postCalls.length, 2,
    "no stale timer or in-flight request may renew an abandoned Cloud account");
});

test("Host lease refresh network errors retry safely without exposing credentials", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build({ presenceRefreshIntervalMs: 20 });
  await signIn(f, controller);
  f.failHostRegistration(1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const count = f.calls.filter((call) =>
    call.url.endsWith("/v1/hosts") && call.opts.method === "POST").length;
  assert.ok(count >= 3, "failed renewal schedules another bounded attempt");
  assert.equal(controller.status().status, "signed_in",
    "temporary Cloud Auth outage must not invalidate local credentials");
  assert.ok(!JSON.stringify(controller.status()).includes("mcs_v1."));
  await controller.signOut();
});

test("Cloud offline preserves native session rather than invalidating local Mira", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const one = f.build();
  await one.initialize();
  await one.begin(7);
  const state = new URL(f.opened[0]).searchParams.get("state");
  await one.handleCallback("mira-desktop://oauth/callback?code=mca_v1.x.y&state=" + state);
  f.setOffline(true);
  const two = f.build();
  await two.initialize();
  assert.equal(two.status().status, "unavailable");
  assert.equal(two.status().account.username, "test-a");
});

test("re-login keeps the Cloud owner's existing Host ceiling instead of overwriting it", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  let confirmed;
  const controller = f.build({ confirmRelayPolicy: async scopes => { confirmed = scopes; return true; } });
  await signIn(f, controller, ["tools:invoke"]);
  assert.deepEqual(confirmed, ["threads:read"]);
  assert.deepEqual(controller.status().scopes, ["threads:read"]);
  assert.match(controller.status().message, /保留云端原有/);
  assert.equal(f.calls.some((call) => call.url.endsWith("/grant-policy")), false);
});

test("verified Desktop owner can add only messages:read to an existing Host ceiling", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const controller = f.build();
  await signIn(f, controller);
  assert.deepEqual(controller.status().scopes, ["threads:read"]);
  const result = await controller.updateHostPolicy(["messages:read", "threads:read"], 7, 7, async () => true);
  assert.equal(result.status, "signed_in");
  assert.deepEqual(result.scopes, ["threads:read", "messages:read"]);
  assert.equal(result.localOwnerBound, true);
  assert.equal(JSON.stringify(result).includes("mcs_v1."), false);
  const writes = f.calls.filter((call) => call.url.endsWith("/grant-policy"));
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0].opts.body), {
    expectedRevision: 7, scopes: ["threads:read", "messages:read"],
  });
  assert.equal(fs.readFileSync(f.store, "utf8").includes("messages:read"), false,
    "native scoped permissions remain in OS-encrypted storage");
  const restored = f.build();
  await restored.initialize();
  assert.deepEqual(restored.status().scopes, ["threads:read", "messages:read"]);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/oauth/token")).length, 1);
  await restored.signOut();
});

test("Host policy edit rejects other local users, invalid scopes and missing owner binding", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const controller = f.build();
  await signIn(f, controller);
  await assert.rejects(controller.updateHostPolicy(["messages:read"], 8, 7), /绑定的 Mira 本地账户/);
  await assert.rejects(controller.updateHostPolicy(["tools:*"], 7, 7), /无效的远程权限/);
  await assert.rejects(controller.updateHostPolicy(["messages:read"], -1, 7), /绑定的 Mira 本地账户/);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 0);
  await controller.signOut();
  const legacy = f.build();
  await legacy.initialize();
  await assert.rejects(legacy.begin(), /本地 Mira 用户 ID 无效/);
  assert.equal(legacy.status().localOwnerBound, false);
  await assert.rejects(legacy.updateHostPolicy(["messages:read"], 7, 7), /绑定的 Mira 本地账户/);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 0);
});

test("stale policy revision fails closed without broadening local scope", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const controller = f.build();
  await signIn(f, controller);
  f.setBeforePolicyPut(() => Response.json(
    { error: { code: "HOST_GRANT_STALE_REVISION" } }, { status: 409 }));
  await assert.rejects(
    controller.updateHostPolicy(["threads:read", "messages:read"], 7, 7, async () => true),
    /权限版本已变化/,
  );
  assert.deepEqual(controller.status().scopes, ["threads:read"]);
  await controller.signOut();
});

test("sign-out cancels the result of an in-flight owner Host policy edit", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const controller = f.build();
  await signIn(f, controller);
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  f.setBeforePolicyPut(async () => { entered(); await held; });
  const write = controller.updateHostPolicy(["threads:read", "messages:read"], 7, 7, async () => true);
  await started;
  await controller.signOut();
  release();
  await assert.rejects(write, /Mira ID 已变更/);
  assert.equal(controller.status().status, "signed_out");
  assert.deepEqual(controller.status().scopes, []);
  const restored = f.build();
  await restored.initialize();
  assert.equal(restored.status().status, "signed_out");
});

test("revoked Cloud Session fails closed during owner policy edit", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const controller = f.build();
  await signIn(f, controller);
  f.setBeforePolicyPut(() => Response.json(
    { error: { code: "CLOUD_SESSION_REVOKED" } }, { status: 401 }));
  await rejectsCode(controller.updateHostPolicy(["threads:read", "messages:read"], 7, 7, async () => true),
    "reauth");
  assert.equal(controller.status().status, "rejected");
  assert.equal(controller.getBoundLocalOwnerUserId(), null);
});

test("owner policy editor reads the fresh Cloud Auth baseline and never trusts cached scopes", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read", "messages:read"]);
  const account = f.build();
  await signIn(f, account, ["threads:read", "messages:read"]);
  assert.deepEqual(account.status().scopes, ["threads:read", "messages:read"]);
  f.setStoredPolicy(["threads:read"]); // Remote admin narrowed policy since last login.
  const latest = await account.readHostPolicy(7);
  assert.deepEqual(latest, { revision: 7, scopes: ["threads:read"] });
  let prompted = [];
  await assert.rejects(
    account.updateHostPolicy(["threads:read", "messages:read"], 7, latest.revision,
      async (added) => { prompted = added; return false; }),
    /已取消扩大 Host 权限/,
  );
  assert.deepEqual(prompted, ["messages:read"]);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 0,
    "a stale wider cached view cannot issue an expansion without native confirmation");
  await assert.rejects(
    account.updateHostPolicy(["threads:read", "messages:read"], 7, latest.revision),
    /已取消扩大 Host 权限/,
  );
  const result = await account.updateHostPolicy(
    ["threads:read", "messages:read"], 7, latest.revision, async () => true);
  assert.deepEqual(result.scopes, ["threads:read", "messages:read"]);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 1);
});

test("stale editor revision cannot submit or ask for widening confirmation", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const account = f.build();
  await signIn(f, account);
  let prompts = 0;
  await assert.rejects(
    account.updateHostPolicy(["threads:read", "messages:read"], 7, 6,
      async () => { prompts += 1; return true; }),
    /权限版本已变化/,
  );
  assert.equal(prompts, 0);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 0);
  await assert.rejects(account.readHostPolicy(8), /绑定的 Mira 本地账户/);
  assert.deepEqual(await account.readHostPolicy(7),
    { revision: 7, scopes: ["threads:read"] });
});

test("no-change and narrowing Host policy require no widening confirmation", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read", "messages:read"]);
  const account = f.build();
  await signIn(f, account, ["threads:read", "messages:read"]);
  const noOp = await account.updateHostPolicy(["threads:read", "messages:read"], 7, 7);
  assert.deepEqual(noOp.scopes, ["threads:read", "messages:read"]);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 0);
  const narrowed = await account.updateHostPolicy(["threads:read"], 7, 7);
  assert.deepEqual(narrowed.scopes, ["threads:read"]);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 1);
});

test("owner signout during native expansion confirmation rejects later policy mutation", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const account = f.build();
  await signIn(f, account);
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const editing = account.updateHostPolicy(["threads:read", "messages:read"], 7, 7,
    async () => { entered(); await held; return true; });
  await started;
  await account.signOut();
  release();
  await assert.rejects(editing, /权限操作已取消/);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 0);
});

test("logout wins when an in-flight Host grant write finishes later", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  let entered;
  const writeStarted = new Promise((resolve) => { entered = resolve; });
  let release;
  const writeGate = new Promise((resolve) => { release = resolve; });
  f.setBeforePolicyPut(async () => { entered(); await writeGate; });
  const controller = f.build();
  const callback = completeOAuth(f, controller, ["threads:read"]);
  await writeStarted;
  await controller.signOut();
  release();
  await callback;
  assert.equal(controller.status().status, "signed_out");
  assert.equal(controller.status().account, null);
  const restored = f.build();
  await restored.initialize();
  assert.equal(restored.status().status, "signed_out");
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/auth/logout")), true);
});

test("logout wins over a pending startup Cloud Session restore", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const first = f.build();
  await first.initialize();
  await first.begin(7);
  const state = new URL(f.opened[0]).searchParams.get("state");
  await first.handleCallback("mira-desktop://oauth/callback?state=" + state + "&code=mca_v1.id.secret");

  let entered;
  const restoring = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  f.setBeforeSessionRestore(async () => { entered(); await gate; });
  const second = f.build();
  const initialize = second.initialize();
  await restoring;
  assert.equal(second.status().status, "checking");
  await second.signOut();
  release();
  await initialize;
  assert.equal(second.status().status, "signed_out");
  assert.equal(second.status().account, null);
  const third = f.build();
  await third.initialize();
  assert.equal(third.status().status, "signed_out");
});

test("a delayed system-browser launch cannot undo sign-out", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  let entered;
  const opening = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  f.setBeforeOpenExternal(async () => { entered(); await gate; });
  const controller = f.build();
  await controller.initialize();
  const begin = controller.begin(7);
  await opening;
  await controller.signOut();
  release();
  await begin;
  assert.equal(controller.status().status, "signed_out");
  assert.equal(controller.status().account, null);
});

test("abandoned browser authorization is cancellable; stale callbacks cannot exchange a token", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await controller.initialize();
  await controller.begin(7);
  const stateOne = new URL(f.opened[0]).searchParams.get("state");
  assert.equal(controller.status().status, "authorizing");
  assert.equal(controller.cancelAuthorization().status, "signed_out");
  assert.match(controller.status().message, /已取消/);
  assert.equal(await controller.handleCallback(
    "mira-desktop://oauth/callback?state=" + stateOne + "&code=mca_v1.id.secret"), false);
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/oauth/token")), false);
  await controller.begin(7);
  const stateTwo = new URL(f.opened[1]).searchParams.get("state");
  assert.notEqual(stateTwo, stateOne);
  assert.equal(await controller.handleCallback(
    "mira-desktop://oauth/callback?state=" + stateOne + "&code=mca_v1.id.secret"), false);
  assert.equal(await controller.handleCallback(
    "mira-desktop://oauth/callback?state=" + stateTwo +
    "&error=access_denied&error_description=User%20cancelled"), true);
  assert.equal(controller.status().status, "signed_out");
  assert.equal(controller.cancelAuthorization().status, "signed_out");
  await controller.begin(7);
  assert.equal(controller.status().status, "authorizing");
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/oauth/token")), false);
});

test("OAuth authorization expires and allows retry without process restart", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build({ authorizationTimeoutMs: 20 });
  await controller.initialize();
  await controller.begin(7);
  const expiredState = new URL(f.opened[0]).searchParams.get("state");
  await new Promise((resolve) => setTimeout(resolve, 75));
  assert.equal(controller.status().status, "signed_out");
  assert.match(controller.status().message, /超时/);
  assert.equal(await controller.handleCallback(
    "mira-desktop://oauth/callback?state=" + expiredState + "&code=mca_v1.x.y"), false);
  await controller.begin(7);
  assert.equal(controller.status().status, "authorizing");
  assert.notEqual(new URL(f.opened[1]).searchParams.get("state"), expiredState);
  controller.cancelAuthorization();
});

test("cancel while shell.openExternal is pending cannot reinstate authorizing state", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  let entered;
  const opening = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  f.setBeforeOpenExternal(async () => { entered(); await gate; });
  const controller = f.build();
  await controller.initialize();
  const openingPromise = controller.begin(7);
  await opening;
  assert.equal(controller.status().status, "authorizing");
  assert.equal(controller.cancelAuthorization().status, "signed_out");
  release();
  assert.equal((await openingPromise).status, "signed_out");
  assert.equal(controller.status().status, "signed_out");
  const fresh = f.build();
  await fresh.initialize();
  assert.equal(fresh.status().status, "signed_out");
});

test("Host failure keeps Mira ID and connector discovery available and supports retry after restart", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.failHostRegistration();
  const first = f.build();
  await completeOAuth(f, first, ["threads:read", "tools:read"]);
  assert.match(first.status().message, /未能开启/);
  assert.equal(first.status().status, "signed_in");
  assert.equal(first.status().permissionsConfigured, false);
  assert.equal(first.status().hostId, null);
  assert.equal(JSON.stringify(first.status()).includes("mcs_v1."), false);

  const child = Object.assign(new EventEmitter(), { connected: true, send() {} });
  const detach = first.services.attach(child);
  child.emit("message", { channel: CHANNEL, type: "ready",
    capability: { type: "mcp", transport: "streamable-http", version: "2026-07-28" } });
  await first.services.refresh();
  assert.equal(first.services.status().phase, "ready");
  assert.ok(f.calls.some(c => c.url.endsWith("/v1/application-services")));
  detach();

  const second = f.build(); // restart with persisted Cloud Session, no OAuth browser flow
  await second.initialize();
  assert.equal(second.status().status, "signed_in");
  assert.equal(second.status().permissionsConfigured, false);
  assert.equal(f.opened.length, 1);
  const result = await second.retryRelay(["threads:read", "tools:read"], 7);
  assert.equal(result.status, "signed_in");
  assert.equal(result.hostId, "host-1");
  assert.deepEqual(result.scopes, ["threads:read", "tools:read"]);
  assert.equal(result.permissionsConfigured, true);
  const puts = f.calls.filter((call) => call.url.endsWith("/grant-policy"));
  assert.equal(puts.length, 1);
  assert.deepEqual(JSON.parse(puts[0].opts.body).scopes, ["threads:read", "tools:read"]);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/v1/oauth/token")).length, 1);
  assert.equal(fs.readFileSync(f.store, "utf8").includes("tools:read"), false);
  const third = f.build();
  await third.initialize();
  assert.equal(third.status().status, "signed_in");
});

test("Host retry preserves a server policy that completed despite the earlier failure", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.failHostRegistration();
  const first = f.build();
  await completeOAuth(f, first, ["tools:control"]);
  assert.match(first.status().message, /未能开启/);
  assert.equal(first.status().status, "signed_in");
  f.setStoredPolicy(["threads:read"]); // Portal now owns the ceiling
  const second = f.build({ confirmRelayPolicy: async () => true });
  await second.initialize();
  const result = await second.retryRelay(["tools:control"], 7);
  assert.equal(result.status, "signed_in");
  assert.deepEqual(result.scopes, ["threads:read"]);
  assert.equal(f.calls.filter((call) => call.url.endsWith("/grant-policy")).length, 0);
});

test("sign-out during Host retry prevents late setup from restoring the signed-in state", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.failHostRegistration();
  const first = f.build();
  await completeOAuth(f, first, ["threads:read"]);
  assert.match(first.status().message, /未能开启/);
  const resumed = f.build();
  await resumed.initialize();
  let entering;
  const entered = new Promise((resolve) => { entering = resolve; });
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  f.setBeforePolicyPut(async () => { entering(); await blocked; });
  const retry = resumed.retryRelay(["threads:read"], 7);
  await entered;
  await resumed.signOut();
  release();
  await retry;
  assert.equal(resumed.status().status, "signed_out");
  const restarted = f.build();
  await restarted.initialize();
  assert.equal(restarted.status().status, "signed_out");
});

test("unreadable encrypted record is only replaced by explicit credential reset", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const first = f.build();
  await first.initialize();
  const corrupted = "corrupted-keychain-record";
  fs.writeFileSync(f.store, corrupted);
  const second = f.build();
  await second.initialize();
  assert.equal(second.status().status, "unavailable");
  assert.equal(second.status().canResetCredentials, true);
  assert.equal(fs.readFileSync(f.store, "utf8"), corrupted);
  const recovered = second.resetLocalCredentials();
  assert.equal(recovered.status, "signed_out");
  assert.equal(recovered.canResetCredentials, false);
  assert.match(recovered.message, /旧云端会话未确认撤销/);
  assert.equal(fs.readFileSync(f.store, "utf8").includes("installationId"), false);
  const third = f.build();
  await third.initialize();
  assert.equal(third.status().status, "signed_out");
  assert.equal(third.status().canResetCredentials, false);
});

test("missing OS encryption must not offer credential reset or plaintext recovery", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const first = f.build();
  await first.initialize();
  const disabled = f.build({ safeStorage: {
    isEncryptionAvailable: () => false,
    getSelectedStorageBackend: () => "basic_text",
  } });
  await disabled.initialize();
  assert.equal(disabled.status().status, "unavailable");
  assert.equal(disabled.status().canResetCredentials, false);
  assert.throws(() => disabled.resetLocalCredentials(), /不允许重置/);
});

test("OAuth callback tolerates standard optional metadata but pins the issuer", () => {
  const state = "a".repeat(32);
  const callback = (params) => "mira-desktop://oauth/callback?" +
    new URLSearchParams({ state, ...params }).toString();
  assert.deepEqual(parseCallback(callback({
    code: "mca_v1.id.secret", iss: "https://cloud-auth.tomzlab.cn",
  })), { state, code: "mca_v1.id.secret", error: null });
  assert.deepEqual(parseCallback(callback({
    error: "access_denied", error_description: "User declined",
    error_uri: "https://cloud-auth.tomzlab.cn/help/oauth",
    iss: "https://cloud-auth.tomzlab.cn",
  })), { state, code: null, error: "access_denied" });
  assert.equal(parseCallback(callback({
    code: "mca_v1.id.secret", iss: "https://attacker.example",
  })), null);
  assert.equal(parseCallback(callback({
    code: "mca_v1.id.secret", error_uri: "https://cloud-auth.tomzlab.cn/help",
  })), null);
  assert.equal(parseCallback(callback({
    code: "mca_v1.id.secret", unexpected: "ignored",
  })), null);
  assert.equal(parseCallback(callback({ code: "mca_v1.id.secret" }) +
    "&iss=https%3A%2F%2Fcloud-auth.tomzlab.cn&iss=https%3A%2F%2Fcloud-auth.tomzlab.cn"), null);
});

test("OAuth denial with optional error_uri and issuer returns to signed-out without token exchange", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await controller.initialize();
  await controller.begin(7);
  const state = new URL(f.opened[0]).searchParams.get("state");
  const query = new URLSearchParams({
    state, error: "access_denied", error_description: "User declined",
    error_uri: "https://cloud-auth.tomzlab.cn/help/oauth",
    iss: "https://cloud-auth.tomzlab.cn",
  });
  assert.equal(await controller.handleCallback(
    "mira-desktop://oauth/callback?" + query.toString()), true);
  assert.equal(controller.status().status, "signed_out");
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/oauth/token")), false);
  await controller.begin(7);
  assert.equal(controller.status().status, "authorizing");
  controller.cancelAuthorization();
});

test("DSK-009 acquires a host Relay ticket only through a trusted native consumer", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await signIn(f, controller);
  let delivered = null;
  await controller.withRelayHostTicket((ticket) => { delivered = ticket; });
  assert.ok(delivered);
  assert.equal(delivered.audience, RELAY_AUDIENCE);
  assert.equal(delivered.room, RELAY_ROOM);
  assert.equal(delivered.role, "host");
  assert.equal(Object.isFrozen(delivered), true);

  const credentialCall = f.calls.find((call) => call.url.endsWith("/v1/service-credentials"));
  assert.equal(credentialCall.opts.headers.authorization, "Bearer mcs_v1.session.secret");
  assert.deepEqual(JSON.parse(credentialCall.opts.body), {
    audience: RELAY_AUDIENCE,
    relay: { room: RELAY_ROOM, role: "host" },
  });
  assert.equal(f.calls.filter((call) =>
    call.url.endsWith("/v1/hosts") && call.opts.method === "POST").length, 2);

  const status = JSON.stringify(controller.status());
  assert.equal(status.includes(delivered.token), false);
  assert.equal(status.includes("mcs_v1."), false);
  const stored = fs.readFileSync(f.store, "utf8");
  assert.equal(stored.includes(delivered.token), false);
  assert.equal(stored.includes("mcs_v1."), false);
  assert.equal(await controller.withRelayHostTicket(() => {}), undefined);
});

test("DSK-009 fails closed without a configured session or on foreign Host ownership", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await controller.initialize();
  let consumed = false;
  await rejectsCode(controller.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.NOT_CONFIGURED);
  assert.equal(consumed, false);
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/service-credentials")), false);

  await signIn(f, controller);
  f.setHostHandler(() => Response.json(hostPayload({ id: "host-2" })));
  await rejectsCode(controller.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.HOST_MISMATCH);
  assert.equal(consumed, false);
  assert.equal(f.calls.some((call) => call.url.endsWith("/v1/service-credentials")), false);

  f.setHostHandler(() => Response.json(hostPayload({ availability: "offline" })));
  await rejectsCode(controller.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.NOT_AUTHORIZED);
  assert.equal(consumed, false);

  f.setHostHandler(() => Response.json(hostPayload({ relayRoom: "invalid room" })));
  await rejectsCode(controller.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.INVALID_RESPONSE);
  assert.equal(consumed, false);
  assert.equal(controller.status().status, "signed_in");
});

test("DSK-009 distinguishes relay denial from revoked Cloud Session and keeps recoverable session", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await signIn(f, controller);

  f.setServiceCredentialHandler(() => Response.json({
    error: { code: "SERVICE_CREDENTIAL_RELAY_NOT_AUTHORIZED",
      message: "Relay transport ticket is not authorized for this device" },
  }, { status: 403 }));
  let consumed = false;
  await rejectsCode(controller.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.NOT_AUTHORIZED);
  assert.equal(consumed, false);
  assert.equal(controller.status().status, "signed_in");
  const restarted = f.build();
  await restarted.initialize();
  assert.equal(restarted.status().status, "signed_in");

  f.setServiceCredentialHandler(() => Response.json({
    error: { code: "SERVICE_CREDENTIAL_DEVICE_REQUIRED",
      message: "A device-bound Mira Cloud Session is required" },
  }, { status: 403 }));
  await rejectsCode(restarted.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.DEVICE_REQUIRED);
  assert.equal(consumed, false);
  assert.equal(restarted.status().status, "signed_in");

  f.setServiceCredentialHandler(() => Response.json({
    error: { code: "SERVICE_CREDENTIAL_REAUTH_REQUIRED",
      message: "Re-authentication is required" },
  }, { status: 401 }));
  await rejectsCode(restarted.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.REAUTH);
  assert.equal(consumed, false);
  assert.equal(restarted.status().status, "rejected");
  assert.equal(restarted.status().account, null);
  const after = f.build();
  await after.initialize();
  assert.equal(after.status().status, "signed_out");
});

test("DSK-009 temporary Cloud outage is distinct from denial and preserves the session", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await signIn(f, controller);
  f.setOffline(true);
  let consumed = false;
  await rejectsCode(controller.withRelayHostTicket(() => { consumed = true; }),
    RELAY_TICKET_ERROR_CODES.UNAVAILABLE);
  assert.equal(consumed, false);
  assert.equal(controller.status().status, "signed_in");

  const offline = f.build();
  await offline.initialize();
  assert.equal(offline.status().status, "unavailable");
  assert.equal(offline.status().account.username, "test-a");

  f.setOffline(false);
  const restored = f.build();
  await restored.initialize();
  assert.equal(restored.status().status, "signed_in");
  let delivered = null;
  await restored.withRelayHostTicket((ticket) => { delivered = ticket; });
  assert.ok(delivered);
});

test("DSK-009 rejects malformed, expired, foreign and mismatched Relay tickets", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await signIn(f, controller);
  const now = Math.floor(Date.now() / 1000);
  const variants = [
    ["malformed token", { ...issuedTicket(), token: "not-a-jwt" }],
    ["wrong header algorithm", issuedTicket({ header: { alg: "HS256" } })],
    ["wrong issuer", issuedTicket({ claims: { iss: "attacker" } })],
    ["wrong account", issuedTicket({ claims: { sub: "account-b" } })],
    ["wrong device", issuedTicket({ claims: { device_id: "device-b" } })],
    ["wrong audience claim", issuedTicket({ claims: { aud: "mira:cloud-shiyan" } })],
    ["wrong response audience", issuedTicket({ responseAudience: "mira:cloud-shiyan" })],
    ["wrong scope", issuedTicket({ claims: { scope: ["shiyan:authenticate"] } })],
    ["wrong room", issuedTicket({ claims: { relay: { room: "room_other", role: "host" } } })],
    ["wrong role", issuedTicket({ claims: { relay: { room: RELAY_ROOM, role: "client" } } })],
    ["expired", issuedTicket({ now: now - 600, ttl: 300 })],
    ["expiresAt mismatch", issuedTicket({
      responseExpiresAt: new Date((now + 100) * 1000).toISOString(),
    })],
    ["extra claim", issuedTicket({ claims: { admin: true } })],
    ["missing relay", issuedTicket({ omit: ["relay"] })],
    ["extra response field", { ...issuedTicket(), hostToken: "leak" }],
  ];
  for (const [name, payload] of variants) {
    f.setServiceCredentialHandler(() => Response.json(payload));
    let consumed = false;
    await rejectsCode(controller.withRelayHostTicket(() => { consumed = true; }),
      RELAY_TICKET_ERROR_CODES.INVALID_RESPONSE);
    assert.equal(consumed, false, name);
    assert.equal(controller.status().status, "signed_in", name);
  }
});

test("DSK-009 sign-out during ticket acquisition discards the late ticket", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await signIn(f, controller);
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  f.setBeforeServiceCredential(async () => { entered(); await gate; });
  let consumed = false;
  const operation = controller.withRelayHostTicket(() => { consumed = true; });
  await started;
  await controller.signOut();
  release();
  await rejectsCode(operation, RELAY_TICKET_ERROR_CODES.ABORTED);
  assert.equal(consumed, false);
  assert.equal(controller.status().status, "signed_out");
});

test("DSK-009 Cloud reauth invalidates another in-flight Relay ticket request", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const controller = f.build();
  await signIn(f, controller);

  // Hold the second response while the first call reports a revoked session.
  // Both calls have already passed the original Cloud Session check.
  let secondEntered;
  const secondReady = new Promise((resolve) => { secondEntered = resolve; });
  let releaseSecond;
  const secondBlocked = new Promise((resolve) => { releaseSecond = resolve; });
  let requested = 0;
  f.setBeforeServiceCredential(async () => {
    requested += 1;
    if (requested === 1) {
      await secondReady;
    } else {
      secondEntered();
      await secondBlocked;
    }
  });

  let responded = 0;
  f.setServiceCredentialHandler(() => {
    responded += 1;
    if (responded === 1) {
      return Response.json({
        error: { code: "SERVICE_CREDENTIAL_REAUTH_REQUIRED",
          message: "Re-authentication is required" },
      }, { status: 401 });
    }
    return Response.json(issuedTicket());
  });

  let consumed = 0;
  const first = controller.withRelayHostTicket(() => { consumed += 1; });
  const second = controller.withRelayHostTicket(() => { consumed += 1; });

  await rejectsCode(first, RELAY_TICKET_ERROR_CODES.REAUTH);
  assert.equal(controller.status().status, "rejected");
  releaseSecond();
  await rejectsCode(second, RELAY_TICKET_ERROR_CODES.ABORTED);
  assert.equal(consumed, 0);
  assert.equal(requested, 2);
  assert.equal(responded, 2);

  const restarted = f.build();
  await restarted.initialize();
  assert.equal(restarted.status().status, "signed_out");
});

test("DSK-007 native owner fetches live scoped Host snapshot without passing Cloud bearer", async () => {
  const f = fixture();
  const controller = f.build();
  await signIn(f, controller);
  const issuedAt = new Date(Date.now() - 1000).toISOString();
  const validUntil = new Date(Date.now() + 200000).toISOString();
  const snapshot = {
    hostId: "host-1", accountId: "account-a", policyConfigured: true,
    policyScopes: ["threads:read"], revision: 5, issuedAt, validUntil,
    maxStalenessSeconds: 300,
    grants: [{ mobileDeviceId: "phone-a", scopes: ["threads:read"], status: "active" }],
  };
  f.setGrantSnapshot(snapshot);
  const resolved = await controller.requestHostGrantSnapshot();
  assert.deepEqual(resolved, snapshot);
  assert.equal(JSON.stringify(resolved).includes("mcs_v1."), false);
  const request = f.calls.at(-1);
  assert.equal(request.url.endsWith("/v1/hosts/host-1/grants"), true);
  assert.equal(request.opts.headers.authorization, "Bearer mcs_v1.session.secret");
  f.setGrantSnapshot({ ...snapshot, accountId: "other-account" });
  await rejectsCode(controller.requestHostGrantSnapshot(), "cloud_grant_invalid_response");
});

test("DSK-007 grant fetch rejects logout races and never revives an old session", async () => {
  const f = fixture();
  const controller = f.build();
  await signIn(f, controller);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  f.setBeforeGrantRead(() => gate);
  const inFlight = controller.requestHostGrantSnapshot();
  await controller.signOut();
  release();
  await rejectsCode(inFlight, "cloud_grant_aborted");
  await rejectsCode(controller.requestHostGrantSnapshot(), "cloud_grant_not_configured");
});

test("DSK-007 owner association is encrypted, survives native restore, and clears on signout", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const account = f.build();
  await signIn(f, account);
  assert.equal(account.getBoundLocalOwnerUserId(), 7);
  assert.equal(account.status().localOwnerBound, true);
  assert.equal(fs.readFileSync(f.store, "utf8").includes("localOwnerUserId"), false);
  const restored = f.build();
  await restored.initialize();
  assert.equal(restored.getBoundLocalOwnerUserId(), 7);
  await restored.signOut();
  assert.equal(restored.getBoundLocalOwnerUserId(), null);
  assert.equal(restored.status().localOwnerBound, false);
});

test("DSK-007 legacy Cloud sessions without local owner never yield Host business grants", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const account = f.build();
  await account.initialize();
  f.save({ ...f.read(), sessionToken: "mcs_v1.legacy.secret", account: { id: "account-a", username: "owner" },
    relayEnabled: true, hostId: "host-1", permissionsConfigured: true });
  const restored = f.build();
  await restored.initialize();
  assert.equal(restored.status().status, "unavailable");
  assert.equal(restored.status().account, null);
  assert.equal(restored.status().canResetCredentials, true);
  assert.equal(f.calls.length, 0);
  assert.equal(restored.status().localOwnerBound, false);
  await rejectsCode(restored.requestHostGrantSnapshot(), "cloud_grant_not_configured");
  assert.equal(restored.getBoundLocalOwnerUserId(), null);
  await assert.rejects(account.begin(-7), /本地 Mira 用户 ID 无效/);
});

test("existing v1 credentials restore without OAuth, migration or implicit Host access", async (t) => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const file = path.join(f.dir, "cloud-account.v1.enc");
  const existing = {
    installationId: "0e14da53-260d-456a-825a-fda2552c8a11", localOwnerUserId: 7,
    sessionToken: "mcs_v1.existing.session", account: { id: "account-a", username: "test-a" },
    hostId: "host-1", scopes: ["threads:read"], permissionsConfigured: true,
  };
  fs.writeFileSync(file, f.storage.encryptString(JSON.stringify(existing)));
  const account = f.build({ storagePath: undefined });
  const view = await account.initialize();
  assert.equal(view.status, "signed_in");
  assert.equal(view.localOwnerBound, true);
  assert.equal(view.permissionsConfigured, false);
  assert.equal(view.hostId, null);
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  await rejectsCode(account.requestHostGrantSnapshot(), "cloud_grant_not_configured");
  await rejectsCode(account.withRelayHostTicket(() => assert.fail()), RELAY_TICKET_ERROR_CODES.NOT_CONFIGURED);
  await assert.rejects(account.retryRelay([], 8), /绑定的 Mira 本地账户/);
  assert.deepEqual(f.calls.map(c => new URL(c.url).pathname), ["/v1/auth/session"]);
  assert.equal(f.opened.length, 0);
  const restored = JSON.parse(f.storage.decryptString(fs.readFileSync(file)));
  assert.equal(restored.installationId, existing.installationId);
  assert.equal(restored.sessionToken, existing.sessionToken);
  assert.equal(restored.deviceId, DEVICE_A);
  assert.equal(restored.localOwnerUserId, 7);
  assert.equal(restored.hostId, existing.hostId);
  await account.retryRelay(["threads:read"], 7);
  assert.equal(account.getBoundLocalOwnerUserId(), 7);
  account.setLocalOwner(null);
});

test("empty login selection starts Relay with no business grants", async t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const account = f.build();
  await signIn(f, account, []);
  assert.equal(account.getBoundLocalOwnerUserId(), 7);
  assert.deepEqual(f.read().scopes, []);
  const put = f.calls.find(c => c.url.endsWith("/grant-policy"));
  assert.deepEqual(JSON.parse(put.opts.body).scopes, []);
  await assert.rejects(account.retryRelay(["threads:read"], 7), /当前无法开启/);
  await account.signOut();
  assert.equal(account.getBoundLocalOwnerUserId(), null);
});

test("declining wider cloud permissions keeps the account but admits no Relay traffic", async t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  f.setStoredPolicy(["threads:read"]);
  const account = f.build({ confirmRelayPolicy: async () => false });
  await completeOAuth(f, account, []);
  assert.equal(account.status().status, "signed_in");
  assert.match(account.status().message, /已取消/);
  assert.equal(account.status().relayBusy, false);
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  await rejectsCode(account.withRelayHostTicket(() => assert.fail()), RELAY_TICKET_ERROR_CODES.NOT_CONFIGURED);
  await rejectsCode(account.requestHostGrantSnapshot(), "cloud_grant_not_configured");
  const view = await f.build().initialize();
  assert.equal(view.status, "signed_in");
  assert.equal(view.permissionsConfigured, false);
  assert.equal(f.calls.some(c => c.url.endsWith("/logout") || c.url.endsWith("/grant-policy")), false);
  assert.equal(f.calls.filter(c => c.url.endsWith("/hosts")).length, 1);
});

test("a delayed automatic Host response cannot cross a local owner switch", async t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const account = f.build();
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  f.setHostHandler(() => { entered.resolve(); return finish.promise; });
  const pending = completeOAuth(f, account, ["threads:read"]);
  await entered.promise;
  assert.equal(account.status().status, "signed_in");
  assert.equal(account.status().relayBusy, true);
  await account.setLocalOwner(8);
  finish.resolve();
  await pending;
  assert.equal(account.status().account, null);
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  await account.setLocalOwner(7);
  assert.equal(account.status().permissionsConfigured, false);
  assert.equal(f.calls.some(c => c.url.endsWith("/grants")), false);
});

test("logging out during offline restore prevents Relay from returning on restart", async t => {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  await signIn(f, f.build());
  f.setOffline(true);
  const account = f.build();
  assert.equal((await account.initialize()).status, "unavailable");
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  assert.equal((await account.signOut()).status, "signed_out");
  f.setOffline(false);
  const view = await f.build().initialize();
  assert.equal(view.permissionsConfigured, false);
  assert.equal(view.status, "signed_out");
});

const ROTATED_TOKEN = "mcs_v1.rotated.fixture";
const DEVICE_B = "51fb6485-cd41-4fec-bf4d-b61d0562b83a";

function sessionFixture(t) {
  const f = fixture();
  t.after(() => fs.rmSync(f.dir, { recursive: true, force: true }));
  const original = {
    account: { id: "account-a", username: "test-a" }, deviceId: DEVICE_A,
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  f.save({ ...original, installationId: "0e14da53-260d-456a-825a-fda2552c8a11",
    savedAt: Date.now() - 86400000, sessionToken: "mcs_v1.original.fixture",
    localOwnerUserId: 7, permissionsConfigured: true, relayEnabled: true,
    hostId: "host-1", scopes: ["threads:read"] });
  const renewed = { ...original, expiresAt: futureExpiry(), sessionToken: ROTATED_TOKEN };
  const requests = [];
  const build = (get, renew) => f.build({ fetcher: async (url, opts) => {
    const route = new URL(url).pathname;
    requests.push({ route, ...opts });
    if (route === "/v1/auth/session") return get ? get() : Response.json(original);
    if (route === "/v1/auth/session/renew") return renew ? renew() : Response.json(renewed);
    return f.fetcher(url, opts);
  } });
  return { ...f, build, original, renewed, requests };
}

test("concurrent restore and renewal share a single rotation and both ticket steps use its new bearer", async t => {
  const f = sessionFixture(t);
  const rotation = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let due = false;
  const account = f.build(() => Response.json(due ? f.original : { ...f.original, expiresAt: futureExpiry() }),
    () => { entered.resolve(); return rotation.promise; });
  await account.initialize();
  due = true;
  const first = account.refreshSession();
  const second = account.refreshSession();
  await entered.promise;
  let delivered = false;
  const ticket = account.withRelayHostTicket(() => { delivered = true; });
  assert.equal(f.calls.length, 0);
  rotation.resolve(Response.json(f.renewed));
  const [view] = await Promise.all([first, second, ticket]);
  assert.equal(delivered, true);
  assert.deepEqual(f.requests.map(r => r.route), ["/v1/auth/session", "/v1/auth/session",
    "/v1/auth/session/renew", "/v1/hosts", "/v1/service-credentials"]);
  assert.equal(f.requests[2].method, "POST");
  assert.equal(f.requests[2].body, undefined);
  for (const call of f.calls) assert.equal(call.opts.headers.authorization, "Bearer " + ROTATED_TOKEN);
  assert.equal(f.read().sessionToken, ROTATED_TOKEN);
  assert.equal(view.status, "signed_in");
  assert.doesNotMatch(JSON.stringify(view), /mcs_v1|deviceId|localOwnerUserId/);
  account.setLocalOwner(null);
});

test("legacy disabled Relay stays inactive through renewal and restart", async t => {
  const f = sessionFixture(t);
  f.save({ ...f.read(), relayEnabled: false });
  const account = f.build();
  assert.equal((await account.initialize()).permissionsConfigured, false);
  assert.equal(f.read().sessionToken, ROTATED_TOKEN);
  assert.equal(f.read().relayEnabled, false);
  const restarted = f.build(() => Response.json({ ...f.original, expiresAt: futureExpiry() }));
  assert.equal((await restarted.initialize()).permissionsConfigured, false);
  assert.equal(restarted.getBoundLocalOwnerUserId(), null);
  assert.equal(f.calls.length, 0);
});

test("local logout and another owner cannot read, renew or revoke the stored cloud identity", async t => {
  const f = sessionFixture(t);
  const account = f.build();
  await account.setLocalOwner(null);
  await account.initialize();
  await account.setLocalOwner(8);
  const view = account.status();
  assert.equal(view.status, "unavailable");
  assert.equal(view.account, null);
  assert.equal(view.hostId, null);
  assert.deepEqual(view.scopes, []);
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  await account.refreshSession();
  await assert.rejects(account.signOut(), /原本地账号/);
  await assert.rejects(account.retryRelay([], 8), /绑定/);
  assert.equal(f.requests.length, 0);
  await account.setLocalOwner(7);
  assert.equal(account.getBoundLocalOwnerUserId(), 7);
  await account.setLocalOwner(null);
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  assert.equal(account.status().account, null);
  assert.equal(f.read().localOwnerUserId, 7);
});

for (const reason of ["sign-out", "switch"]) {
  test("late rotation is discarded on local " + reason, async t => {
    const f = sessionFixture(t);
    const rotation = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const account = f.build(undefined, () => { entered.resolve(); return rotation.promise; });
    const ready = account.initialize();
    await entered.promise;
    if (reason === "switch") await account.setLocalOwner(8);
    else await account.signOut();
    rotation.resolve(Response.json(f.renewed));
    await ready;
    assert.equal(account.getBoundLocalOwnerUserId(), null);
    assert.equal(account.status().account, null);
    assert.notEqual(f.read().sessionToken, ROTATED_TOKEN);
    assert.equal(f.requests.at(-1).route, "/v1/auth/logout");
    assert.equal(f.requests.at(-1).headers.authorization, "Bearer " + ROTATED_TOKEN);
  });
}

test("a lost rotation response requires revalidation before another renewal", async t => {
  const f = sessionFixture(t);
  let lost = false;
  const account = f.build(() => lost ? new Response(null, { status: 401 }) : Response.json(f.original),
    () => { lost = true; throw new Error("lost response"); });
  assert.equal((await account.initialize()).status, "unavailable");
  assert.ok(f.read().sessionToken);
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  assert.equal((await account.refreshSession()).status, "rejected");
  assert.equal(f.read().sessionToken, undefined);
  assert.deepEqual(f.requests.map(r => r.route), ["/v1/auth/session", "/v1/auth/session/renew", "/v1/auth/session"]);
});

test("rotation storage failure revokes the new secret and retires the old one", async t => {
  const f = sessionFixture(t);
  const encrypt = f.storage.encryptString;
  f.storage.encryptString = value => {
    if (value.includes(ROTATED_TOKEN)) throw new Error("fixture write failure");
    return encrypt(value);
  };
  const account = f.build();
  const view = await account.initialize();
  assert.equal(view.status, "rejected");
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  assert.equal(f.read().sessionToken, undefined);
  assert.equal(f.requests.at(-1).route, "/v1/auth/logout");
  assert.equal(f.requests.at(-1).headers.authorization, "Bearer " + ROTATED_TOKEN);
});

test("a changed account, foreign device or invalid expiry never restores remote access", async t => {
  for (const patch of [{ account: { id: "b", username: "other" } }, { deviceId: DEVICE_B },
    { deviceId: null }, { expiresAt: "invalid" }, { expiresAt: new Date(0).toISOString() }]) {
    const f = sessionFixture(t);
    const account = f.build(() => Response.json({ ...f.original, ...patch }));
    assert.equal((await account.initialize()).status, "unavailable");
    assert.equal(account.getBoundLocalOwnerUserId(), null);
    assert.equal(f.requests.length, 1);
  }
  const f = sessionFixture(t);
  const account = f.build(undefined, () => Response.json({ ...f.renewed, deviceId: DEVICE_B }));
  assert.equal((await account.initialize()).status, "unavailable");
  assert.equal(f.requests.at(-1).route, "/v1/auth/logout");
  assert.notEqual(f.read().sessionToken, ROTATED_TOKEN);
});

test("a Host for a different device cannot read or change phone grants", async t => {
  const f = sessionFixture(t);
  f.save({ ...f.read(), relayEnabled: false });
  const account = f.build();
  await account.initialize();
  f.setHostHandler(() => Response.json({ id: "host-1", deviceId: DEVICE_B }));
  await account.retryRelay(["threads:read"], 7);
  assert.equal(account.status().status, "signed_in");
  assert.equal(account.getBoundLocalOwnerUserId(), null);
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].url.endsWith("/v1/hosts"));
});

test("automatic renewal is scheduled for the final tenth of the lifetime, capped at one day", async t => {
  const { renewalTime } = require("./cloud-session.cjs");
  const day = 86400000;
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start });
  assert.equal(renewalTime({ savedAt: start, expiresAt: new Date(start + 30 * day).toISOString() }),
    start + 29 * day);
  const f = sessionFixture(t);
  f.save({ ...f.read(), savedAt: start, relayEnabled: false });
  const account = f.build();
  await account.initialize();
  t.mock.timers.tick(53999);
  assert.equal(f.requests.length, 1);
  t.mock.timers.tick(1);
  assert.equal(f.requests.length, 2);
  await account.refreshSession();
  assert.equal(f.read().sessionToken, ROTATED_TOKEN);
  assert.equal(f.requests.length, 3);
  assert.equal(f.calls.length, 0);
  await account.setLocalOwner(null);
  t.mock.timers.tick(day);
  assert.equal(f.requests.length, 3);
});

test("a quick owner switch serializes the next verification behind a pending rotation", async t => {
  const f = sessionFixture(t);
  const rotation = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let attempts = 0;
  const account = f.build(() => ++attempts === 1 ? Response.json(f.original) : new Response(null, { status: 401 }),
    () => { entered.resolve(); return rotation.promise; });
  const first = account.initialize();
  await entered.promise;
  await account.setLocalOwner(8);
  const restored = account.setLocalOwner(7);
  assert.equal(attempts, 1);
  rotation.resolve(Response.json(f.renewed));
  await Promise.all([first, restored]);
  assert.equal(attempts, 2);
  assert.equal(f.requests.filter(r => r.route.endsWith("/renew")).length, 1);
  assert.equal(account.status().status, "rejected");
  assert.equal(account.getBoundLocalOwnerUserId(), null);
});

test("a late 401 from the old bearer cannot reject an already rotated session", async t => {
  const f = sessionFixture(t);
  const issued = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let due = false;
  const account = f.build(() => Response.json(due ? f.original : { ...f.original, expiresAt: futureExpiry() }));
  await account.initialize();
  f.setServiceCredentialHandler(() => { entered.resolve(); return issued.promise; });
  const ticket = account.withRelayHostTicket(() => assert.fail("late ticket"));
  await entered.promise;
  due = true;
  await account.refreshSession();
  issued.resolve(new Response(null, { status: 401 }));
  await rejectsCode(ticket, RELAY_TICKET_ERROR_CODES.ABORTED);
  assert.equal(account.status().status, "signed_in");
  assert.equal(f.read().sessionToken, ROTATED_TOKEN);
  account.setLocalOwner(null);
});
