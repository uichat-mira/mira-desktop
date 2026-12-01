const WINDOW_CHROME_HEIGHT = 44;

function getWindowShellOptions(platform = process.platform) {
  if (platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 16 },
      titleBarOverlay: true,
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

module.exports = {
  WINDOW_CHROME_HEIGHT,
  getWindowShellOptions,
};
