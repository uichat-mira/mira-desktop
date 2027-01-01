const assert = require("node:assert/strict");
const test = require("node:test");
const {
  WINDOW_CHROME_HEIGHT,
  loadDevRenderer,
  getWindowShellOptions,
} = require("./window-shell.cjs");

test("macOS keeps native traffic lights in an inset hidden title bar", () => {
  assert.deepEqual(getWindowShellOptions("darwin"), {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
  });
});

test("Windows keeps native window controls through Window Controls Overlay", () => {
  assert.deepEqual(getWindowShellOptions("win32"), {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#00000000",
      height: WINDOW_CHROME_HEIGHT,
    },
  });
});

test("other platforms keep their existing default chrome until explicitly supported", () => {
  assert.deepEqual(getWindowShellOptions("linux"), {});
});

test("dev navigation opens a detached inspector only on request and after load", async () => {
  for (const flag of [undefined, "0", "1"]) {
    const calls = [];
    const window = {
      async loadURL(url) { calls.push(url); },
      isDestroyed: () => false,
      webContents: { openDevTools: options => calls.push(options) },
    };
    const url = "http://localhost/";
    const loaded = loadDevRenderer(window, url, { UI_CHAT_OPEN_DEVTOOLS: flag });
    assert.deepEqual(calls, [url]);
    await loaded;
    assert.deepEqual(calls, flag === "1" ? [url, { mode: "detach" }] : [url]);
  }
});

test("a closed or failed navigation never opens the inspector", async () => {
  const window = {
    async loadURL() {},
    isDestroyed: () => true,
    webContents: { openDevTools: () => assert.fail("unexpected inspector") },
  };
  const env = { UI_CHAT_OPEN_DEVTOOLS: "1" };
  await loadDevRenderer(window, "http://localhost/", env);
  window.loadURL = async () => { throw new Error("load failed"); };
  await assert.rejects(loadDevRenderer(window, "http://localhost/", env), /load failed/);
});
