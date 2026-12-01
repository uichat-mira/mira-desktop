const assert = require("node:assert/strict");
const test = require("node:test");
const {
  WINDOW_CHROME_HEIGHT,
  getWindowShellOptions,
} = require("./window-shell.cjs");

test("macOS keeps native traffic lights in an inset hidden title bar", () => {
  assert.deepEqual(getWindowShellOptions("darwin"), {
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
    titleBarOverlay: true,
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
