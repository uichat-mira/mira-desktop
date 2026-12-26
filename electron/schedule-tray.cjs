// Draw a 16 pt clock at 2x. macOS tints the transparent template; the Windows
// dial provides its own contrast on both light and dark taskbars.
function clockIcon(nativeImage, mac) {
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = i % size + 0.5 - size / 2;
    const y = Math.floor(i / size) + 0.5 - size / 2;
    const radius = Math.hypot(x, y);
    const ring = Math.max(0, Math.min(1, 2 - Math.abs(radius - 13)));
    const hand = (Math.abs(x) < 2 && y >= -9 && y < 2) || (x > 0 && x < 7 && Math.abs(y) < 2);
    const ink = hand ? 1 : ring;
    if (mac) {
      pixels[i * 4 + 3] = Math.round(255 * ink);
    } else if (radius < 16) {
      pixels.fill(Math.round(32 + 223 * ink), i * 4, i * 4 + 3);
      pixels[i * 4 + 3] = 255;
    }
  }
  const icon = nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: 2 });
  if (mac) icon.setTemplateImage(true);
  return icon;
}

function nextLabel(ready, nextAt, paused) {
  if (paused) return "本机定时任务已暂停";
  if (!ready) return "桌面会话尚未就绪";
  if (nextAt == null) return "暂无待执行任务";
  const time = new Date(nextAt).toLocaleString("zh-CN", {
    dateStyle: "short",
    timeStyle: "short",
    hourCycle: "h23",
  });
  return "下次运行 " + time + "（本机时间）";
}

function createScheduleTray({ Tray, Menu, nativeImage, platform, onOpen, onResults, onQuit, onPause, onBackground, onQuiet }) {
  const mac = platform === "darwin";
  const tray = new Tray(clockIcon(nativeImage, mac));
  tray.setToolTip("Mira · 定时任务");
  // On macOS setContextMenu handles the menu bar click natively.
  const open = () => onOpen();
  if (!mac) tray.on("click", open);

  let destroyed = false;
  let generation = 0;
  function update({ background, ready, nextAt, paused, quiet = false }) {
    if (destroyed) return;
    // An event queued by a replaced menu must not act on a new session.
    const revision = ++generation;
    const current = (action) => (item) => {
      if (!destroyed && revision === generation) action(item);
    };
    const menu = Menu.buildFromTemplate([
      { label: "打开 Mira", click: current(open) },
      { label: "查看定时任务结果", enabled: ready && !paused, click: current(() => onResults()) },
      { type: "separator" },
      { label: nextLabel(ready, nextAt, paused), enabled: false },
      {
        label: paused ? "恢复本机定时任务" : "暂停本机定时任务（仅本次启动）",
        enabled: ready || paused,
        click: current(() => onPause(!paused)),
      },
      {
        type: "checkbox",
        label: "定时通知免打扰（仅本次启动）",
        checked: quiet,
        click: current((item) => onQuiet(item.checked)),
      },
      { type: "separator" },
      {
        type: "checkbox",
        label: "关窗后继续在后台运行",
        checked: background,
        click: current((item) => onBackground(item.checked)),
      },
      {
        label: background ? "关窗后 Mira 将继续运行" : "关闭最后一个窗口将退出 Mira",
        enabled: false,
      },
      ...(background ? [{ label: "关窗后终端和浏览器页面不可用", enabled: false }] : []),
      { type: "separator" },
      { label: "彻底退出 Mira", click: current(() => onQuit()) },
    ]);
    tray.setContextMenu(menu);
  }

  update({ background: false, ready: false, nextAt: null, paused: false });
  return {
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (!mac) tray.removeListener("click", open);
      tray.destroy();
    },
  };
}

module.exports = { createScheduleTray };
