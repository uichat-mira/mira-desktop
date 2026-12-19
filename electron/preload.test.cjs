"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { DESKTOP_BROWSER_CHANNELS } = require("./browser-host.cjs");

function loadPreload() {
  const source = fs.readFileSync(path.join(__dirname, "preload.cjs"), "utf8");
  const exposed = new Map();
  const invocations = [];
  const listeners = new Map();

  const contextBridge = {
    exposeInMainWorld(name, value) {
      exposed.set(name, value);
    },
  };

  const ipcRenderer = {
    invoke(channel, ...args) {
      invocations.push([channel, ...args]);
      if (channel === "desktop:get-native-host-status") {
        return Promise.resolve({ status: "installed", installed: true });
      }
      return Promise.resolve(true);
    },
    on(channel, listener) {
      listeners.set(channel, listener);
    },
    removeListener(channel, listener) {
      if (listeners.get(channel) === listener) listeners.delete(channel);
    },
  };

  const mockedRequire = (name) => {
    if (name === "electron") return { contextBridge, ipcRenderer };
    if (name === "./browser-host.cjs") return { DESKTOP_BROWSER_CHANNELS };
    if (name === "path") return path;
    if (name === "fs") {
      return {
        existsSync(candidate) {
          return candidate.endsWith("runtime.config.cjs");
        },
      };
    }
    if (name.endsWith("runtime.config.cjs")) {
      return { backend: { host: "127.0.0.1", port: 8888 } };
    }
    throw new Error("Unexpected preload require: " + name);
  };

  vm.runInNewContext(source, {
    require: mockedRequire,
    __dirname,
    process: {
      env: { NODE_ENV: "development" },
      platform: "darwin",
    },
  });

  return { exposed, invocations, listeners };
}

test("preload exposes capability-specific native bridges and no generic IPC passthrough", () => {
  const { exposed } = loadPreload();

  assert.deepEqual([...exposed.keys()].sort(), [
    "chujieNative",
    "cloudAccount",
    "desktopBrowser",
    "desktopRuntime",
    "desktopShell",
    "desktopWorkspaceFiles",
  ]);
  assert.equal(exposed.has("desktopApi"), false);
  assert.equal(exposed.has("electronAPI"), false);

  assert.deepEqual(Object.keys(exposed.get("desktopWorkspaceFiles")), ["perform"]);
  const desktopShell = exposed.get("desktopShell");
  assert.deepEqual(Object.keys(desktopShell), ["openExternal"]);

  const desktopBrowser = exposed.get("desktopBrowser");
  assert.deepEqual(Object.keys(desktopBrowser).sort(), [
    "acquire",
    "clearAccountCache",
    "clearAccountProfile",
    "clearProfile",
    "getState",
    "goBack",
    "goForward",
    "hide",
    "navigate",
    "onObservationQuery",
    "onOpenRequested",
    "present",
    "readSettings",
    "release",
    "reload",
    "revoke",
    "setControl",
    "stop",
    "subscribe",
    "updateProxy",
  ]);

  const chujieNative = exposed.get("chujieNative");
  assert.deepEqual(Object.keys(chujieNative).sort(), [
    "downloadBrowserExtension",
    "getNativeMessagingHostStatus",
    "installNativeMessagingHost",
    "uninstallNativeMessagingHost",
  ]);
});

test("preload maps named bridges to internal desktop IPC channels", async () => {
  const { exposed, invocations } = loadPreload();

  await exposed.get("desktopShell").openExternal("https://example.com");
  const desktopBrowser = exposed.get("desktopBrowser");
  await desktopBrowser.acquire("local-token");
  await desktopBrowser.clearProfile("lease-a");
  await desktopBrowser.readSettings("local-token");
  await desktopBrowser.updateProxy("local-token",{mode:"direct"});
  await desktopBrowser.clearAccountProfile("local-token");
  await desktopBrowser.clearAccountCache("local-token");
  await desktopBrowser.revoke();
  await desktopBrowser.navigate("lease-a", "https://example.com");
  await desktopBrowser.goBack("lease-a");
  await desktopBrowser.goForward("lease-a");
  await desktopBrowser.reload("lease-a");
  await desktopBrowser.stop("lease-a");
  await desktopBrowser.present("lease-a", {
    x: 10,
    y: 20,
    width: 640,
    height: 480,
  });
  await desktopBrowser.hide("lease-a");
  await desktopBrowser.getState("lease-a");
  await desktopBrowser.setControl("lease-a","human");
  await desktopBrowser.release("lease-a");
  await exposed.get("chujieNative").downloadBrowserExtension();
  await exposed.get("chujieNative").installNativeMessagingHost();
  await exposed.get("chujieNative").getNativeMessagingHostStatus();
  await exposed.get("chujieNative").uninstallNativeMessagingHost();

  assert.deepEqual(invocations, [
    ["desktop:open-external", "https://example.com"],
    [DESKTOP_BROWSER_CHANNELS.acquire, "local-token"],
    [DESKTOP_BROWSER_CHANNELS.clearProfile, "lease-a"],
    [DESKTOP_BROWSER_CHANNELS.readSettings,"local-token"],
    [DESKTOP_BROWSER_CHANNELS.updateProxy,"local-token",{mode:"direct"}],
    [DESKTOP_BROWSER_CHANNELS.clearAccountProfile,"local-token"],
    [DESKTOP_BROWSER_CHANNELS.clearAccountCache,"local-token"],
    [DESKTOP_BROWSER_CHANNELS.revoke],
    [
      DESKTOP_BROWSER_CHANNELS.navigate,
      "lease-a",
      "https://example.com",
    ],
    [DESKTOP_BROWSER_CHANNELS.back, "lease-a"],
    [DESKTOP_BROWSER_CHANNELS.forward, "lease-a"],
    [DESKTOP_BROWSER_CHANNELS.reload, "lease-a"],
    [DESKTOP_BROWSER_CHANNELS.stop, "lease-a"],
    [
      DESKTOP_BROWSER_CHANNELS.present,
      "lease-a",
      { x: 10, y: 20, width: 640, height: 480 },
    ],
    [DESKTOP_BROWSER_CHANNELS.hide, "lease-a"],
    [DESKTOP_BROWSER_CHANNELS.getState, "lease-a"],
    [DESKTOP_BROWSER_CHANNELS.setControl,"lease-a","human"],
    [DESKTOP_BROWSER_CHANNELS.release, "lease-a"],
    ["desktop:download-browser-extension"],
    ["desktop:install-native-host"],
    ["desktop:get-native-host-status"],
    ["desktop:uninstall-native-host"],
  ]);
});


test("desktopBrowser subscriptions are lease-scoped and removable", () => {
  const { exposed, listeners } = loadPreload();
  const desktopBrowser = exposed.get("desktopBrowser");

  const states = [];
  const opens = [];
  const unsubscribeState = desktopBrowser.subscribe("lease-a", (state) => {
    states.push(state);
  });
  const unsubscribeOpen = desktopBrowser.onOpenRequested("lease-a", (url) => {
    opens.push(url);
  });

  listeners.get(DESKTOP_BROWSER_CHANNELS.state)(
    {},
    { lease: "lease-b", state: { url: "https://ignored.example/" } },
  );
  listeners.get(DESKTOP_BROWSER_CHANNELS.state)(
    {},
    { lease: "lease-a", state: { url: "https://example.com/" } },
  );
  listeners.get(DESKTOP_BROWSER_CHANNELS.openRequested)(
    {},
    { lease: "lease-b", url: "https://ignored.example/" },
  );
  listeners.get(DESKTOP_BROWSER_CHANNELS.openRequested)(
    {},
    { lease: "lease-a", url: "https://example.org/" },
  );

  assert.deepEqual(states, [{ url: "https://example.com/" }]);
  assert.deepEqual(opens, ["https://example.org/"]);

  unsubscribeState();
  unsubscribeOpen();
  assert.equal(listeners.has(DESKTOP_BROWSER_CHANNELS.state), false);
  assert.equal(listeners.has(DESKTOP_BROWSER_CHANNELS.openRequested), false);
});
