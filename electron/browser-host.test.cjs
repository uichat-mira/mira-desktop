"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

const {
  DESKTOP_BROWSER_CHANNELS,
  attachDesktopBrowserIpc,
  createDesktopBrowserHost,
  parseBrowserUrl,
} = require("./browser-host.cjs");

const ownerA = "10000000-0000-4000-8000-000000000001";
const ownerB = "10000000-0000-4000-8000-000000000002";

class FakeSession extends EventEmitter {
  cleared = 0;
  cacheCleared = 0;
  proxyConfigs = [];
  async clearCache() { this.cacheCleared += 1; }
  async setProxy(config) { this.proxyConfigs.push(config); }
  async clearData() { this.cleared += 1; }
  async closeAllConnections() {}
  async clearAuthCache() {}
  flushStorageData() {}
  permissionCheckHandler = undefined;
  permissionRequestHandler = undefined;

  setPermissionCheckHandler(handler) {
    this.permissionCheckHandler = handler;
  }

  setPermissionRequestHandler(handler) {
    this.permissionRequestHandler = handler;
  }
}

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.url = "about:blank";
    this.title = "";
    this.loading = false;
    this.destroyed = false;
    this.loaded = [];
    this.reloadCalls = 0;
    this.stopCalls = 0;
    this.windowOpenHandler = null;
    this.backCalls = 0;
    this.forwardCalls = 0;
    this.canBack = false;
    this.canForward = false;
    this.navigationHistory = {
      canGoBack: () => this.canBack,
      canGoForward: () => this.canForward,
      goBack: () => {
        this.backCalls += 1;
      },
      goForward: () => {
        this.forwardCalls += 1;
      },
    };
  }

  setWindowOpenHandler(handler) {
    this.windowOpenHandler = handler;
  }

  getURL() {
    return this.url;
  }

  getTitle() {
    return this.title;
  }

  isLoading() {
    return this.loading;
  }

  isDestroyed() {
    return this.destroyed;
  }

  loadURL(url) {
    this.loaded.push(url);
    this.url = url;
    return Promise.resolve();
  }

  reload() {
    this.reloadCalls += 1;
  }

  stop() {
    this.stopCalls += 1;
    this.loading = false;
    this.emit("did-fail-load", {}, -3, "ERR_ABORTED", this.url, true);
    this.emit("did-stop-loading");
  }

  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit("destroyed");
  }
}

class FakeView {
  visible = true;
  getBounds() { return this.bounds; }
  setBounds(bounds) { this.bounds = {...bounds}; }
  setBackgroundColor(color) { this.color = color; }
  setVisible(visible) { this.visible = visible; }
  getVisible() { return this.visible; }
}
class FakeWebContentsView {
  static instances = [];

  constructor(options) {
    this.options = options;
    this.webContents = new FakeWebContents();
    this.bounds = null;
    this.visible = false;
    FakeWebContentsView.instances.push(this);
  }

  setBounds(bounds) {
    this.bounds = { ...bounds };
  }

  getBounds() {
    return this.bounds;
  }

  setVisible(visible) {
    this.visible = visible;
  }

  getVisible() {
    return this.visible;
  }
}

function createFakeParentView() {
  const children = [];
  return {
    children,
    addCalls: 0,
    removeCalls: 0,
    addChildView(view) {
      this.addCalls += 1;
      const index = children.indexOf(view);
      if (index >= 0) children.splice(index, 1);
      children.push(view);
    },
    removeChildView(view) {
      this.removeCalls += 1;
      const index = children.indexOf(view);
      if (index >= 0) children.splice(index, 1);
    },
  };
}

function createHarness({ pluginRoot, applicationUrl = "http://127.0.0.1:5757/chat" } = {}) {
  FakeWebContentsView.instances = [];
  const profileSession = new FakeSession();
  const profileSessions = new Map();
  const partitions = [];
  const session = {
    fromPartition(partition) {
      partitions.push(partition);
      if (!profileSessions.has(partition)) profileSessions.set(partition, profileSessions.size ? new FakeSession() : profileSession);
      return profileSessions.get(partition);
    },
  };
  const ids = ["lease-uuid-1", "lease-uuid-2", "lease-uuid-3", "lease-uuid-4", "lease-uuid-5", "lease-uuid-6"];
  const emitted = [];
  const host = createDesktopBrowserHost({
    WebContentsView: FakeWebContentsView,
    View: FakeView,
    session,
    pluginRoot,
    getApplicationUrl: () => applicationUrl,
    emit: (channel, payload) => emitted.push({ channel, payload }),
    randomUUID: () => ids.shift() ?? "fallback-uuid",
  });

  return {
    host,
    profileSession,
    profileSessions,
    partitions,
    emitted,
    latestView: () => FakeWebContentsView.instances.at(-1),
  };
}

test("browser URL policy allows only credential-free HTTP(S) outside the app origin", () => {
  assert.equal(
    parseBrowserUrl("https://example.com/a", "http://127.0.0.1:5757/chat"),
    "https://example.com/a",
  );
  assert.equal(
    parseBrowserUrl("http://127.0.0.1:8888/health", "http://127.0.0.1:5757"),
    "http://127.0.0.1:8888/health",
  );
  assert.equal(parseBrowserUrl("file:///tmp/demo", ""), null);
  assert.equal(parseBrowserUrl("javascript:alert(1)", ""), null);
  assert.equal(parseBrowserUrl("https://user:pass@example.com", ""), null);
  assert.equal(
    parseBrowserUrl(
      "http://127.0.0.1:5757/settings",
      "http://127.0.0.1:5757/chat",
    ),
    null,
  );
});

test("acquire creates a Main-owned secure WebContentsView and exposes no partition/native id", () => {
  const { host, profileSession, partitions, latestView } = createHarness();
  const reservation = host.acquire(ownerA);
  const view = latestView();

  assert.deepEqual(Object.keys(reservation).sort(), [
    "lease",
    "profileId",
    "state",
  ]);
  assert.equal(reservation.lease, "mira-browser:lease-uuid-1");
  assert.equal(reservation.profileId, "default");
  assert.equal(reservation.state.url, null);

  assert.equal(partitions.length, 1);
  assert.equal(partitions[0], `persist:mira-browser-v1-user-${ownerA}`);

  assert.deepEqual(view.options.webPreferences, {
    partition: partitions[0],
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
  });

  assert.equal(profileSession.permissionCheckHandler(null, "notifications"), false);
  let permissionResult = true;
  profileSession.permissionRequestHandler(
    view.webContents,
    "media",
    (allowed) => {
      permissionResult = allowed;
    },
  );
  assert.equal(permissionResult, false);

  let downloadPrevented = false;
  profileSession.emit("will-download", {
    preventDefault() {
      downloadPrevented = true;
    },
  });
  assert.equal(downloadPrevented, true);

  host.dispose();
});

test("presentation attaches, hides without destroying, and releases terminally", () => {
  const { host, latestView } = createHarness();
  const { lease } = host.acquire(ownerA);
  const view = latestView();
  const parent = createFakeParentView();

  assert.throws(
    () => host.present(lease, { x: -1, y: 0, width: 100, height: 100 }, parent),
    /Invalid browser presentation bounds/,
  );
  assert.equal(parent.children.length, 0);

  assert.equal(
    host.present(
      lease,
      { x: 10.4, y: 20.6, width: 640.2, height: 480.8 },
      parent,
    ),
    true,
  );
  assert.deepEqual(view.getBounds(), {
    x: 10,
    y: 21,
    width: 640,
    height: 481,
  });
  assert.equal(view.getVisible(), true);
  assert.deepEqual(parent.children, [view]);

  assert.equal(host.hide(lease), true);
  assert.equal(view.getVisible(), false);
  assert.deepEqual(parent.children, [view]);
  assert.equal(view.webContents.destroyed, false);

  assert.equal(
    host.present(lease, { x: 20, y: 30, width: 320, height: 240 }, parent),
    true,
  );
  assert.equal(view.getVisible(), true);
  assert.equal(parent.addCalls, 2);

  assert.equal(host.release(lease), true);
  assert.equal(parent.children.length, 0);
  assert.equal(parent.removeCalls, 1);
  assert.equal(view.webContents.destroyed, true);
});

test("terminal release still closes WebContents when parent detach throws", () => {
  const { host, latestView } = createHarness();
  const { lease } = host.acquire(ownerA);
  const view = latestView();
  const parent = {
    addChildView() {},
    removeChildView() {
      throw new Error("parent destroyed");
    },
  };

  host.present(
    lease,
    { x: 10, y: 20, width: 320, height: 240 },
    parent,
  );

  assert.throws(() => host.release(lease), /parent destroyed/);
  assert.equal(view.webContents.destroyed, true);
  assert.throws(() => host.getState(lease), /Invalid browser lease/);
});

test("host disposal revokes every lease and removes profile security handlers", () => {
  const { host, profileSession, latestView } = createHarness();
  const first = host.acquire(ownerA);
  const firstContents = latestView().webContents;
  const second = host.acquire(ownerA);
  const secondContents = latestView().webContents;

  assert.equal(profileSession.listenerCount("will-download"), 1);
  assert.equal(typeof profileSession.permissionCheckHandler, "function");
  assert.equal(typeof profileSession.permissionRequestHandler, "function");

  host.dispose();

  assert.equal(firstContents.destroyed, true);
  assert.equal(secondContents.destroyed, true);
  assert.throws(() => host.getState(first.lease), /Invalid browser lease/);
  assert.throws(() => host.getState(second.lease), /Invalid browser lease/);
  assert.equal(profileSession.permissionCheckHandler, null);
  assert.equal(profileSession.permissionRequestHandler, null);
  assert.equal(profileSession.listenerCount("will-download"), 0);
});

test("lease-scoped navigation revalidates targets in Main and uses navigationHistory", () => {
  const { host, latestView } = createHarness();
  const { lease } = host.acquire(ownerA);
  const contents = latestView().webContents;

  assert.throws(
    () => host.navigate(lease, "file:///tmp/demo"),
    /not allowed/,
  );
  assert.throws(
    () => host.navigate(lease, "https://user:pass@example.com"),
    /not allowed/,
  );
  assert.throws(
    () => host.navigate(lease, "http://127.0.0.1:5757/settings"),
    /not allowed/,
  );

  assert.equal(host.navigate(lease, "https://example.com/path"), true);
  assert.deepEqual(contents.loaded, ["https://example.com/path"]);

  assert.equal(host.goBack(lease), false);
  contents.canBack = true;
  assert.equal(host.goBack(lease), true);
  assert.equal(contents.backCalls, 1);

  assert.equal(host.goForward(lease), false);
  contents.canForward = true;
  assert.equal(host.goForward(lease), true);
  assert.equal(contents.forwardCalls, 1);

  assert.equal(host.reload(lease), true);
  assert.equal(contents.reloadCalls, 1);
  assert.equal(host.stop(lease), false);
  contents.loading = true;
  assert.equal(host.stop(lease), true);
  assert.equal(contents.stopCalls, 1);
  assert.equal(host.getState(lease).error, undefined);

  host.release(lease);
  assert.throws(() => host.getState(lease), /Invalid browser lease/);
});

test("popup and page navigation policy fail closed while approved popup becomes a scoped request", () => {
  const { host, latestView, emitted } = createHarness();
  const { lease } = host.acquire(ownerA);
  const contents = latestView().webContents;

  assert.deepEqual(
    contents.windowOpenHandler({ url: "https://example.com/new" }),
    { action: "deny" },
  );
  assert.deepEqual(emitted.at(-1), {
    channel: DESKTOP_BROWSER_CHANNELS.openRequested,
    payload: {
      lease,
      url: "https://example.com/new",
    },
  });

  const eventCount = emitted.length;
  assert.deepEqual(
    contents.windowOpenHandler({ url: "file:///tmp/demo" }),
    { action: "deny" },
  );
  assert.equal(emitted.length, eventCount);

  let blocked = false;
  contents.emit("will-navigate", {
    url: "javascript:alert(1)",
    isMainFrame: true,
    isSameDocument: false,
    preventDefault() {
      blocked = true;
    },
  });
  assert.equal(blocked, true);
  assert.equal(emitted.at(-1).channel, DESKTOP_BROWSER_CHANNELS.state);
  assert.equal(emitted.at(-1).payload.state.error.code, "blocked");

  blocked = false;
  contents.emit("will-navigate", {
    url: "https://example.org/",
    isMainFrame: true,
    isSameDocument: false,
    preventDefault() {
      blocked = true;
    },
  });
  assert.equal(blocked, false);

  let redirected = false;
  contents.emit("will-redirect", {
    url: "http://127.0.0.1:5757/internal",
    isMainFrame: true,
    isSameDocument: false,
    preventDefault() {
      redirected = true;
    },
  });
  assert.equal(redirected, true);
});

test("browser state events stay display-safe and report load/crash diagnostics", () => {
  const { host, latestView, emitted } = createHarness();
  const { lease } = host.acquire(ownerA);
  const contents = latestView().webContents;

  contents.url = "https://example.com/";
  contents.title = "Example";
  contents.loading = false;
  contents.canBack = true;
  contents.emit("did-navigate");

  const navigationEvent = emitted.at(-1);
  assert.equal(navigationEvent.channel, DESKTOP_BROWSER_CHANNELS.state);
  assert.deepEqual(navigationEvent.payload, {
    lease,
    state: {
      control: "human",
      controlRevision: 0,
      url: "https://example.com/",
      title: "Example",
      loading: false,
      canGoBack: true,
      canGoForward: false,
      crashed: false,
      error: undefined,
    },
  });
  assert.equal("webContentsId" in navigationEvent.payload.state, false);
  assert.equal("partition" in navigationEvent.payload.state, false);

  contents.emit(
    "did-fail-load",
    {},
    -105,
    "NAME_NOT_RESOLVED",
    "https://missing.invalid/",
    true,
  );
  assert.deepEqual(emitted.at(-1).payload.state.error, {
    code: -105,
    description: "NAME_NOT_RESOLVED",
    url: "https://missing.invalid/",
  });

  contents.emit("did-stop-loading");
  assert.deepEqual(emitted.at(-1).payload.state.error, {
    code: -105,
    description: "NAME_NOT_RESOLVED",
    url: "https://missing.invalid/",
  });
  contents.emit("page-title-updated");
  assert.deepEqual(emitted.at(-1).payload.state.error, {
    code: -105,
    description: "NAME_NOT_RESOLVED",
    url: "https://missing.invalid/",
  });

  contents.emit("did-start-loading");
  assert.equal(emitted.at(-1).payload.state.error, undefined);

  contents.emit("render-process-gone", {}, { reason: "crashed" });
  assert.equal(emitted.at(-1).payload.state.crashed, true);
  assert.equal(emitted.at(-1).payload.state.error.code, "renderer-gone");
});

test("HTTP auth is explicitly cancelled and release closes without beforeunload veto", () => {
  const { host, latestView } = createHarness();
  const { lease } = host.acquire(ownerA);
  const contents = latestView().webContents;

  let prevented = false;
  let callbackArgs = null;
  contents.emit(
    "login",
    {
      preventDefault() {
        prevented = true;
      },
    },
    {},
    {},
    (...args) => {
      callbackArgs = args;
    },
  );

  assert.equal(prevented, true);
  assert.deepEqual(callbackArgs, []);

  host.release(lease);
  assert.equal(contents.destroyed, true);
});

test("IPC handlers accept only Mira's current main renderer", async () => {
  const handlers = new Map();
  const removed = [];
  const ipcMain = {
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
    removeHandler(channel) {
      handlers.delete(channel);
      removed.push(channel);
    },
  };

  const trustedSender = { mainFrame: {} };
  const contentView = createFakeParentView();
  const mainWindow = {
    webContents: trustedSender,
    contentView,
    isDestroyed: () => false,
  };
  const calls = [];
  const host = {
    getScopeRevision: () => 0,
    async ensureProxy(owner, proxy) { calls.push(["proxy", owner, proxy]); },
    acquire(owner) {
      calls.push(["acquire", owner]);
      return { lease: "lease" };
    },
    release(lease) {
      calls.push(["release", lease]);
      return true;
    },
    navigate(lease, url) {
      calls.push(["navigate", lease, url]);
      return true;
    },
    goBack(lease) {
      calls.push(["back", lease]);
      return true;
    },
    goForward(lease) {
      calls.push(["forward", lease]);
      return true;
    },
    reload(lease) {
      calls.push(["reload", lease]);
      return true;
    },
    stop(lease) { calls.push(["stop", lease]); return true; },
    present(lease, bounds, parentView) {
      calls.push(["present", lease, bounds, parentView]);
      return true;
    },
    hide(lease) {
      calls.push(["hide", lease]);
      return true;
    },
    getState(lease) {
      calls.push(["state", lease]);
      return { url: null };
    },
  };

  const bridge = attachDesktopBrowserIpc({
    ipcMain,
    host,
    getMainWindow: () => mainWindow,
    readSettings: async (token) => { assert.equal(token, "local-token"); return {profileId:ownerA,proxy:{mode:"system"}}; },
  });

  const pluginHandler = handlers.get(DESKTOP_BROWSER_CHANNELS.plugins);
  assert.throws(() => pluginHandler({ sender: trustedSender, senderFrame: {} }), /Invalid browser frame/);
  assert.throws(() => pluginHandler({ sender: {} }), /main window/);
  await assert.rejects(
    () =>
      handlers.get(DESKTOP_BROWSER_CHANNELS.acquire)({
        sender: {},
      }, "local-token"),
    /only available to Mira's main window/,
  );

  assert.deepEqual(
    await handlers.get(DESKTOP_BROWSER_CHANNELS.acquire)({
      sender: trustedSender,
    }, "local-token"),
    { lease: "lease" },
  );
  handlers.get(DESKTOP_BROWSER_CHANNELS.navigate)(
    { sender: trustedSender },
    "lease",
    "https://example.com",
  );
  handlers.get(DESKTOP_BROWSER_CHANNELS.stop)({ sender: trustedSender }, "lease");
  handlers.get(DESKTOP_BROWSER_CHANNELS.present)(
    { sender: trustedSender },
    "lease",
    { x: 1, y: 2, width: 300, height: 200 },
  );
  handlers.get(DESKTOP_BROWSER_CHANNELS.hide)(
    { sender: trustedSender },
    "lease",
  );
  assert.deepEqual(calls, [
    ["proxy", ownerA, {mode:"system"}],
    ["acquire", ownerA],
    ["navigate", "lease", "https://example.com"],
    ["stop", "lease"],
    [
      "present",
      "lease",
      { x: 1, y: 2, width: 300, height: 200 },
      contentView,
    ],
    ["hide", "lease"],
  ]);

  bridge.dispose();
  assert.equal(handlers.size, 0);
  assert.equal(removed.includes(DESKTOP_BROWSER_CHANNELS.acquire), true);
});

test("account partitions are stable across releases, isolated, and cleared only explicitly", async () => {
  const { host, profileSession, profileSessions, partitions, latestView } = createHarness();
  assert.throws(() => host.acquire("invalid"), /Verified local Mira account/);
  const a = host.acquire(ownerA);
  const aView = latestView();
  host.releaseAll();
  assert.equal(aView.webContents.destroyed, true);
  assert.throws(() => host.getState(a.lease), /Invalid browser lease/);
  const b = host.acquire(ownerB);
  const bView = latestView();
  assert.notEqual(partitions[0], partitions[1]);
  const bSession = profileSessions.get(partitions[1]);
  const a2 = host.acquire(ownerA);
  assert.equal(bView.webContents.destroyed, true);
  assert.throws(() => host.getState(b.lease), /Invalid browser lease/);
  assert.equal(latestView().options.webPreferences.partition, partitions[0]);
  assert.equal(partitions.length, 2);
  const pendingClear = host.clearProfile(a2.lease);
  assert.throws(() => host.acquire(ownerA), /being cleared/);
  await pendingClear;
  assert.equal(profileSession.cleared, 1);
  assert.equal(bSession.cleared, 0);
  assert.throws(() => host.getState(a2.lease), /Invalid browser lease/);
  host.dispose();
});

test("pending acquisition cannot survive account revocation or renderer navigation", async () => {
  const { host } = createHarness();
  const handlers = new Map();
  const sender = {};
  const window = { webContents: sender };
  let resolve;
  attachDesktopBrowserIpc({
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    host,
    getMainWindow: () => window,
    readSettings: () => new Promise((done) => { resolve = done; }),
  });
  const pending = handlers.get(DESKTOP_BROWSER_CHANNELS.acquire)({ sender }, "local-token");
  handlers.get(DESKTOP_BROWSER_CHANNELS.revoke)({ sender });
  resolve({profileId:ownerA,proxy:{mode:"system"}});
  await assert.rejects(pending, /Browser account changed/);
  host.dispose();
});

test("unexpected destruction detaches the dead view and revokes only its lease", () => {
  const { host, latestView, emitted } = createHarness();
  const { lease } = host.acquire(ownerA);
  const view = latestView();
  const parent = createFakeParentView();
  host.present(lease, { x: 0, y: 0, width: 400, height: 600 }, parent);
  const other = host.acquire(ownerA);
  const contents = view.webContents;
  view.webContents = null; // Electron can clear the reference before emitting destroyed.
  contents.close();
  assert.deepEqual(parent.children, []);
  assert.equal(emitted.at(-1).payload.state.error.code, "destroyed");
  const eventCount = emitted.length;
  contents.emit("did-stop-loading");
  assert.equal(emitted.length, eventCount);
  assert.throws(() => host.getState(lease), /Invalid browser lease/);
  assert.equal(host.getState(other.lease).crashed, false);
  host.dispose();
});

test("native observation rejects stale asynchronous results after navigation, cancellation and revocation", async () => {
  const { host, latestView } = createHarness();
  try {
    const { lease } = host.acquire(ownerA);
    host.navigate(lease, "https://example.com/fixture");
    await host.setControl(lease,"ai");
    const contents = latestView().webContents;
    const waiters = [];
    contents.executeJavaScriptInIsolatedWorld = (world, scripts, gesture) => {
      assert.equal(world, 1001);
      assert.equal(gesture, false);
      assert.equal(scripts.length, 1);
      return new Promise(resolve => waiters.push(resolve));
    };

    const first = host.observe(lease, "page");
    await host.setControl(lease,"human");
    host.reload(lease);
    await host.setControl(lease,"ai");
    waiters.shift()({ selection: "old document" });
    await assert.rejects(first, /target changed/);

    const controller = new AbortController();
    const second = host.observe(lease, "page", { signal: controller.signal });
    controller.abort();
    await assert.rejects(second, /cancelled/);
    waiters.shift()({ selection: "late data" });

    const third = host.observe(lease, "page");
    host.releaseAll();
    waiters.shift()({ selection: "revoked data" });
    await assert.rejects(third, /Invalid browser lease/);
  } finally {
    host.dispose();
  }
});

test("native observation rejects unsupported modes and uncommitted pages", async () => {
  const { host } = createHarness();
  try {
    const { lease } = host.acquire(ownerA);
    await host.setControl(lease,"ai");
    await assert.rejects(host.observe(lease, "execute"), /Unknown browser observation mode/);
    await assert.rejects(host.observe(lease, "page"), /not ready/);

  } finally {
    host.dispose();
  }
});

test("handoff drains raw native mutation even after caller cancellation and stays per lease",async()=>{
 const {host,latestView}=createHarness();
 try{
  const {lease}=host.acquire(ownerA);
  host.navigate(lease,"https://example.com/fixture");
  await host.setControl(lease,"ai");
  const contents=latestView().webContents;
  const parent=createFakeParentView();
  host.present(lease,{x:0,y:0,width:400,height:300},parent);
  assert.equal(parent.children.length,2);
  const shield=parent.children[1];
  assert.equal(shield.color,"#00000000");
  let prevented=0;
  contents.emit("before-mouse-event",{preventDefault(){prevented++;}});
  contents.emit("before-input-event",{preventDefault(){prevented++;}});
  assert.equal(prevented,1);
  parent.removeChildView(shield);
  contents.emit("before-mouse-event",{preventDefault(){prevented++;}});
  assert.equal(prevented,2);
  host.present(lease,{x:0,y:0,width:400,height:300},parent);
  let resolveNative;
  const loadURL=contents.loadURL.bind(contents);
  contents.loadURL=url=>new Promise(resolve=>{resolveNative=()=>resolve(loadURL(url));});
  const controller=new AbortController();
  const action=host.interact(lease,{kind:"navigate",url:"https://example.com/pending"},{signal:controller.signal});
  controller.abort();
  assert.equal((await action).outcome,"uncertain");
  const handoff=host.setControl(lease,"human");
  assert.equal(host.getState(lease).control,"handoff");
  assert.equal((await host.interact(lease,{kind:"navigate",url:"https://example.com/next"})).reason,"human_control");
  await assert.rejects(host.observe(lease,"snapshot"),/human control/);
  const other=host.acquire(ownerA);
  await host.setControl(other.lease,"ai");
  assert.equal((await host.interact(other.lease,{kind:"navigate",url:"https://example.com/other"})).outcome,"dispatched");
  assert.equal(host.getState(lease).control,"handoff");
  assert.equal(host.navigate(lease,"https://example.com/manual"),false);
  resolveNative();
  contents.loadURL=loadURL;
  assert.equal(await handoff,true);
  assert.equal(host.getState(lease).control,"human");
  assert.equal(parent.children.length,1);
  assert.equal(parent.children[0].webContents,contents);
  contents.emit("before-mouse-event",{preventDefault(){prevented++;}});
  assert.equal(prevented,2);
  assert.equal(host.navigate(lease,"https://example.com/manual"),true);
  await host.setControl(lease,"ai");
  assert.equal((await host.interact(lease,{kind:"click",ref:ownerA+":1"})).reason,"stale_snapshot");
 }finally{host.dispose();}
});

test("settings maintenance works with no live tab and isolates native sessions", async () => {
  const {host, profileSession, profileSessions, partitions}=createHarness();
  try {
    await host.ensureProxy(ownerA,{mode:"system"});
    assert.deepEqual(profileSession.proxyConfigs,[{mode:"system"}]);
    const custom={mode:"socks5",host:"127.0.0.1",port:1080};
    const persist=async proxy=>({profileId:ownerA,proxy});
    assert.deepEqual(await host.updateProxy(ownerA,custom,persist),custom);
    assert.deepEqual(profileSession.proxyConfigs.at(-1),{mode:"fixed_servers",proxyRules:"socks5://127.0.0.1:1080"});
    const a=host.acquire(ownerA);
    await assert.rejects(host.updateProxy(ownerA,{mode:"direct"},persist),/Close all browser tabs/);
    await assert.rejects(host.clearOwnerProfile(ownerB),/unavailable/);
    await host.clearOwnerCache(ownerA);
    assert.equal(profileSession.cacheCleared,1);assert.equal(profileSession.cleared,0);
    assert.ok(host.hasLease(a.lease));
    await host.clearOwnerProfile(ownerA);
    assert.equal(profileSession.cleared,1);assert.equal(host.hasLease(a.lease),false);
    await host.ensureProxy(ownerB,{mode:"direct"});
    const other=profileSessions.get(partitions.at(-1));
    assert.notEqual(other,profileSession);assert.equal(other.cleared,0);
    assert.deepEqual(other.proxyConfigs,[{mode:"direct"}]);
    await host.clearOwnerProfile(ownerB);
    assert.equal(other.cleared,1);
    assert.equal(profileSession.cleared,1);
    await assert.rejects(host.ensureProxy(ownerA,{mode:"http",host:"evil;DIRECT",port:80}),/Invalid browser proxy/);
  } finally {host.dispose();}
});

test("unobserved element refs cannot dispatch page script or native input", async () => {
  const {host,latestView}=createHarness();
  try {
    const {lease}=host.acquire(ownerA);
    host.navigate(lease,"https://example.com/fixture");
    await host.setControl(lease,"ai");
    const contents=latestView().webContents;
    contents.executeJavaScriptInIsolatedWorld=()=>{assert.fail("Retired DOM implementation must never run");};
    for (const action of [{kind:"click",ref:ownerA+":1"},{kind:"fill",ref:ownerA+":1",value:"test"}]) {
      assert.deepEqual(await host.interact(lease,action),{outcome:"rejected",reason:"stale_snapshot"});
    }
    await assert.rejects(host.interact(lease,{kind:"scroll",snapshotId:ownerA,x:0,y:100}),/Invalid browser action/);
  } finally {host.dispose();}
});

test("navigation returns on DOM readiness and observation does not wait for a slow resource",async()=>{
  const {host,latestView}=createHarness();
  try {
    const {lease}=host.acquire(ownerA);
    await host.setControl(lease,"ai");
    const contents=latestView().webContents;
    let finish;
    contents.loadURL=url=>{
      contents.url=url;
      contents.loading=true;
      contents.emit("did-start-navigation",{isMainFrame:true,isSameDocument:false});
      contents.emit("did-navigate");
      return new Promise(resolve=>{finish=()=>{contents.loading=false;resolve();};});
    };
    const nav=host.interact(lease,{kind:"navigate",url:"https://example.com/slow"});
    contents.emit("dom-ready");
    const result=await nav;
    assert.equal(result.outcome,"dispatched");
    assert.equal(result.loading,true);
    contents.executeJavaScriptInIsolatedWorld=async()=>({selection:"early text"});
    assert.equal((await host.observe(lease,"page")).selection,"early text");
    const oldFinish=finish;
    const next=host.interact(lease,{kind:"navigate",url:"https://example.com/next"});
    contents.emit("dom-ready");
    assert.equal((await next).url,"https://example.com/next");
    assert.equal(contents.loading,true);
    oldFinish();
    finish();
  } finally {host.dispose();}
});


test("observation binds the new document after real navigation readiness, not the old page", async () => {
  const {host,latestView}=createHarness();
  const {lease}=host.acquire(ownerA);
  await host.setControl(lease,"ai");
  await host.navigate(lease,"https://example.com/old");
  const wc=latestView().webContents;
  wc.loading=true;
  wc.emit("did-start-navigation",{isMainFrame:true,isSameDocument:false});
  let settled=false;
  const ready=host.prepareObservation(lease).then(value=>{settled=true;return value;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(settled,false);
  wc.url="https://example.com/new";
  wc.emit("did-navigate");
  wc.emit("dom-ready");
  const identity=await ready;
  assert.equal(identity.url,"https://example.com/new");
  assert.deepEqual(identity,host.getObservationIdentity(lease));
  host.dispose();
});

test("observation waiting for document readiness cannot cross human handoff", async () => {
  const {host,latestView}=createHarness();
  const {lease}=host.acquire(ownerA);
  await host.setControl(lease,"ai");
  await host.navigate(lease,"https://example.com/old");
  const wc=latestView().webContents;
  wc.loading=true;
  wc.emit("did-start-navigation",{isMainFrame:true,isSameDocument:false});
  const ready=host.prepareObservation(lease);
  const rejected=assert.rejects(ready,/authority changed/);
  await host.setControl(lease,"human");
  await host.setControl(lease,"ai");
  wc.emit("dom-ready");
  await rejected;
  host.dispose();
});

function pluginDocument(t) {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = path.join(__dirname, "../.test-artifact");
  fs.mkdirSync(root, { recursive: true });
  const pluginRoot = fs.mkdtempSync(path.join(root, "plugin-control-"));
  const { host, latestView } = createHarness({ pluginRoot });
  t.after(() => { host.dispose(); fs.rmSync(pluginRoot, { recursive: true, force: true }); });
  const { lease } = host.acquire(ownerA);
  const wc = latestView().webContents;
  const site = "https://example.org";
  wc.url = site + "/hello";
  wc.emit("dom-ready");
  wc.isLoadingMainFrame = () => false;
  return { host, lease, site, wc, pluginRoot };
}

test("handing control back to AI cannot revive an outstanding draft", async t => {
  const { host, lease, site, wc } = pluginDocument(t);
  const read = Promise.withResolvers();
  wc.executeJavaScriptInIsolatedWorld = () => read.promise;
  await host.setControl(lease, "ai");
  const pending = host.interact(lease, { kind: "plugin", pluginAction: "request",
    id: "sample", name: "Sample", version: 1, selector: "h2", script: "return {lines:rows};" });
  await host.setControl(lease, "human");
  await host.setControl(lease, "ai");
  read.resolve({ rows: ["Title"] });
  assert.deepEqual(await pending, { outcome: "rejected", reason: "PAGE_CHANGED" });
  assert.equal((await host.pluginRequest(lease, site, { kind: "list" })).proposal, undefined);
});

test("plugin changes require a current human-controlled document through commit", async t => {
  const { host, lease, site, wc, pluginRoot } = pluginDocument(t);
  const fs = require("node:fs");
  const { pkg, source, digest } = await host.pluginRequest(lease, site, { kind: "preview", builtin: true });
  const install = () => host.pluginRequest(lease, site, { kind: "change",
    command: { action: "install", id: pkg.id, source, pkg, approvedDigest: digest } });
  await assert.rejects(host.pluginRequest(lease, "https://elsewhere.org", { kind: "list" }), /PAGE_CHANGED/);
  const pending = install();
  await host.setControl(lease, "ai");
  await assert.rejects(pending, /CONTROL_REQUIRED/);
  await assert.rejects(install(), /CONTROL_REQUIRED/);
  await host.setControl(lease, "human");
  const navigating = install();
  wc.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  await assert.rejects(navigating, /PAGE_CHANGED/);
  assert.deepEqual(fs.readdirSync(pluginRoot), []);
  host.acquire(ownerB);
  await assert.rejects(install(), /lease/);
});
