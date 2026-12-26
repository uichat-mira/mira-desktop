const WINDOW_CHROME_HEIGHT = 44;

function getWindowShellOptions(platform = process.platform) {
  if (platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 16 },
    };
  }

  if (platform === "win32") {
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: {
        color: "#00000000",
        height: WINDOW_CHROME_HEIGHT,
      },
    };
  }

  return {};
}

async function loadDevRenderer(window, url, env = process.env) {
  await window.loadURL(url);
  if (env.UI_CHAT_OPEN_DEVTOOLS === "1" && !window.isDestroyed()) {
    window.webContents.openDevTools({ mode: "detach" });
  }
}

module.exports = {
  loadDevRenderer,
  WINDOW_CHROME_HEIGHT,
  getWindowShellOptions,
};
