"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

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

  return { exposed, invocations };
}

test("preload exposes capability-specific native bridges and no generic IPC passthrough", () => {
  const { exposed } = loadPreload();

  assert.deepEqual([...exposed.keys()].sort(), [
    "chujieNative",
    "cloudAccount",
    "desktopRuntime",
    "desktopShell",
  ]);
  assert.equal(exposed.has("desktopApi"), false);
  assert.equal(exposed.has("electronAPI"), false);

  const desktopShell = exposed.get("desktopShell");
  assert.deepEqual(Object.keys(desktopShell), ["openExternal"]);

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
  await exposed.get("chujieNative").downloadBrowserExtension();
  await exposed.get("chujieNative").installNativeMessagingHost();
  await exposed.get("chujieNative").getNativeMessagingHostStatus();
  await exposed.get("chujieNative").uninstallNativeMessagingHost();

  assert.deepEqual(invocations, [
    ["desktop:open-external", "https://example.com"],
    ["desktop:download-browser-extension"],
    ["desktop:install-native-host"],
    ["desktop:get-native-host-status"],
    ["desktop:uninstall-native-host"],
  ]);
});
