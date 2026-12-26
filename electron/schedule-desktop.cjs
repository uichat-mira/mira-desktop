const fs = require("node:fs");
const path = require("node:path");
const { createScheduleTray } = require("./schedule-tray.cjs");

const { createScheduleNotices } = require("./schedule-notices.cjs");
const channel = "mira:schedule:v1";

// One controller per single-instance owner. Closing a window destroys its
// resources, not the local login proof held for a managed Backend restart.
function createScheduleDesktop({
  app,
  ipcMain,
  net,
  powerMonitor,
  autoUpdater,
  Tray,
  Menu,
  nativeImage,
  dialog,
  Notification,
  getWindow,
  createWindow,
  isAppFrame,
  platform = process.platform,
}) {
  const preference = path.join(app.getPath("userData"), "schedule-background");
  let tray,
    child,
    managed = false;
  let started = false,
    stopping = false,
    background = false,
    paused = false;
  let token = null,
    revision = 0,
    connected = false,
    online = false;
  let ready = false,
    nextAt = null;

  let quiet = false;
  const notices = createScheduleNotices({
    Notification,
    getWindow,
    open,
    isAppFrame,
    current: (epoch) => connected && !stopping && !paused && !!token && revision === epoch,
    receipt: (id, status) => send("receipt", { id, status }),
  });

  function render() {
    tray?.update({ background, paused, ready, nextAt, quiet });
  }
  function clearStatus() {
    ready = false;
    nextAt = null;
    render();
  }
  function detach() {
    child?.off("message", receive);
    child?.off("disconnect", detach);
    child?.off("close", detach);
    child = undefined;
    connected = false;
    notices.clear();
    clearStatus();
  }
  function send(type, request) {
    if (!connected) return;
    const target = child;
    online = net.isOnline();
    const message = { channel, type, revision, online };
    if (type === "session") message.token = paused ? null : token;
    if (type === "probe") message.request = request;
    if (type === "receipt") {
      message.id = request.id;
      message.status = request.status;
    }
    function failed(error) {
      if (error && child === target) {
        // The old login must not continue if its revocation can't be delivered.
        detach();
        if (target.connected) target.disconnect();
      }
    }
    try {
      target.send(message, failed);
    } catch (error) {
      failed(error);
    }
  }
  function sync() {
    ++revision;
    notices.clear();
    clearStatus();
    send("session");
  }
  function receive(m) {
    if (m?.channel !== channel || stopping) return;
    if (m.type === "ready" && !connected) {
      connected = true;
      sync();
      return;
    }
    if (m.type === "probe" && m.revision === revision && Number.isSafeInteger(m.request)) {
      send("probe", m.request);
      return;
    }
    if (m.type === "notify") return notices.show(m, quiet);
    if (m.type === "open") return notices.reveal(m);
    if (
      m.type !== "status" ||
      m.revision !== revision ||
      !token ||
      paused ||
      typeof m.ready !== "boolean" ||
      !(m.nextAt === null || Number.isSafeInteger(m.nextAt))
    )
      return;
    const time = m.ready ? m.nextAt : null;
    if (ready !== m.ready || nextAt !== time) {
      ready = m.ready;
      nextAt = time;
      render();
    }
    // The existing host clock bounds network rechecks while work exists.
    // No extra timer, polling with an empty queue, or hidden renderer.
    if (online !== net.isOnline()) send("network");
  }
  function attach(target) {
    if (stopping || target === child) return;
    detach();
    managed = true;
    child = target;
    child.on("message", receive);
    child.once("disconnect", detach);
    child.once("close", detach);
  }
  function onSession(event, value) {
    const win = getWindow();
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isAppFrame(event.senderFrame.url)
    )
      throw new Error("Mira main frame required");
    if (value !== null && (typeof value !== "string" || value.length < 20 || value.length > 4096)) {
      token = null;
      sync();
      throw new Error("Invalid local session");
    }
    if (value === token && (ready || paused || !token)) return;
    token = value;
    sync();
  }
  function resume() {
    send("resume");
  }
  function open() {
    if (!started || stopping) return;
    const win = getWindow();
    if (!win || win.isDestroyed()) return createWindow();
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  function closed() {
    if (!stopping && !(tray && background) && (platform !== "darwin" || managed)) app.quit();
  }
  function chooseBackground(enabled) {
    try {
      if (enabled) fs.writeFileSync(preference, "1", { mode: 0o600 });
      else fs.rmSync(preference, { force: true });
      background = enabled;
    } catch {
      dialog.showErrorBox("Mira", "无法保存后台运行设置，请检查应用数据目录的写入权限。");
      return render();
    }
    render();
    if (!enabled && !getWindow()) app.quit();
  }
  function start() {
    if (started || stopping) return;
    started = true;
    open();
    if (managed && (platform === "darwin" || platform === "win32")) {
      try {
        tray = createScheduleTray({
          Tray,
          Menu,
          nativeImage,
          platform,
          onOpen: open,
          onResults: () => notices.recent(revision),
          onQuit: () => app.quit(),
          onBackground: chooseBackground,
          onQuiet(value) {
            quiet = value;
            render();
          },
          onPause(value) {
            paused = value;
            sync();
          },
        });
        background = fs.existsSync(preference);
        render();
      } catch {
        tray?.destroy();
        tray = undefined;
        console.error("Schedule tray unavailable. Closing all windows will quit Mira.");
      }
    }
  }
  function dispose() {
    if (stopping) return;
    stopping = true;
    token = null;
    if (connected) sync();
    ipcMain.removeHandler("schedule:session");
    powerMonitor.off("resume", resume);
    autoUpdater.off("before-quit-for-update", dispose);
    app.off("activate", open);
    app.off("window-all-closed", closed);
    app.off("before-quit", dispose);
    tray?.destroy();
    tray = undefined;
    detach();
  }
  ipcMain.handle("schedule:session", onSession);
  powerMonitor.on("resume", resume);
  autoUpdater.on("before-quit-for-update", dispose);
  app.on("before-quit", dispose);
  app.on("activate", open);
  app.on("window-all-closed", closed);
  return { start, open, attach, dispose };
}

module.exports = { createScheduleDesktop };
