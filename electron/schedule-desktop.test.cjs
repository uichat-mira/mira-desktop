const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const test = require("node:test");
const { createScheduleDesktop } = require("./schedule-desktop.cjs");

const channel = "mira:schedule:v1";
const login = "local.A.".repeat(5);
const at = Date.parse("2027-01-01T00:00:00Z");

function ownedChild() {
  const sent = [];
  return Object.assign(new EventEmitter(), {
    sent,
    send(message, done) {
      sent.push(message);
      done(null);
    },
    receive(message) {
      this.emit("message", { channel, ...message });
    },
    status(revision, nextAt = at) {
      this.receive({ type: "status", revision, ready: true, nextAt });
    },
  });
}

function fixture(t, platform = "darwin") {
  const root = path.join(__dirname, "../.test-artifact");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "schedule-desktop-"));
  const app = new EventEmitter(),
    powerMonitor = new EventEmitter(),
    autoUpdater = new EventEmitter();
  const child = ownedChild();
  let win, menu, session;
  const notices = [],
    sent = [];
  const state = { quits: 0, windows: 0, trays: 0, destroyed: 0, online: true, restores: 0 };
  app.getPath = () => dir;
  app.quit = () => {
    state.quits++;
    app.emit("before-quit");
  };
  function createWindow() {
    state.windows++;
    win = {
      webContents: Object.assign(new EventEmitter(), {
        mainFrame: { url: "app:test" },
        isLoadingMainFrame: () => state.loading,
        send: (...args) => sent.push(args),
      }),
      isDestroyed: () => false,
      isMinimized: () => true,
      restore: () => state.restores++,
      focus: () => {},
    };
  }
  const api = createScheduleDesktop({
    app,
    powerMonitor,
    autoUpdater,
    platform,
    getWindow: () => win,
    createWindow,
    ipcMain: {
      handle(name, fn) {
        assert.equal(name, "schedule:session");
        session = fn;
      },
      removeHandler(name) {
        assert.equal(name, "schedule:session");
        session = undefined;
      },
    },
    net: { isOnline: () => state.online },
    Notification: class extends EventEmitter {
      static isSupported() {
        return !state.unsupported;
      }
      constructor(options) {
        super();
        this.options = options;
      }
      show() {
        notices.push(this);
      }
      close() {
        this.emit("close");
      }
    },
    isAppFrame: (url) => url === "app:test",
    nativeImage: { createFromBitmap: () => ({ setTemplateImage() {} }) },
    Tray: class extends EventEmitter {
      constructor() {
        super();
        state.trays++;
      }
      setToolTip() {}
      setContextMenu(next) {
        menu = next;
      }
      destroy() {
        state.destroyed++;
      }
    },
    Menu: { buildFromTemplate: (x) => x },
  });
  t.after(() => {
    api.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  api.attach(child);
  api.start();
  child.receive({ type: "ready" });
  return {
    app,
    powerMonitor,
    autoUpdater,
    child,
    api,
    state,
    notices,
    sent,
    contents: () => win.webContents,
    item: (prefix) => menu.find((i) => i.label?.startsWith(prefix)),
    close() {
      win = undefined;
      app.emit("window-all-closed");
    },
    login(value, overrides = {}) {
      session({ sender: win.webContents, senderFrame: win.webContents.mainFrame, ...overrides }, value);
    },
  };
}
for (const platform of ["win32", "darwin"]) {
  test(platform + " quits by default and after opting out without a window", (t) => {
    const first = fixture(t, platform);
    first.close();
    assert.equal(first.state.quits, 1);
    const f = fixture(t, platform);
    f.item("关窗后继续").click({ checked: true });
    assert.ok(f.item("关窗后终端"));
    f.close();
    assert.equal(f.state.quits, 0);
    f.item("关窗后继续").click({ checked: false });
    assert.equal(f.state.quits, 1);
    assert.equal(f.state.destroyed, 1);
  });
}

test("reopening only restores the window; quit revokes the login and removes all listeners", (t) => {
  const f = fixture(t);
  f.login(login);
  f.item("关窗后继续").click({ checked: true });
  f.close();
  f.powerMonitor.emit("resume");
  assert.equal(f.child.sent.at(-1).type, "resume");
  f.item("打开 Mira").click();
  f.api.open();
  f.app.emit("activate");
  f.api.start();
  f.api.attach(f.child);
  assert.equal(f.state.windows, 2);
  assert.equal(f.state.trays, 1);
  assert.equal(f.state.restores, 2);
  assert.equal(f.child.listenerCount("message"), 1);
  assert.equal(f.powerMonitor.listenerCount("resume"), 1);
  f.item("彻底退出").click();
  assert.equal(f.state.quits, 1);
  assert.equal(f.child.sent.at(-1).token, null);
  assert.equal(f.child.listenerCount("message"), 0);
  assert.equal(f.powerMonitor.listenerCount("resume"), 0);
  assert.equal(f.state.destroyed, 1);
});

test("rejects other frames, clears old time immediately on switch and ignores stale status", (t) => {
  const f = fixture(t);
  assert.throws(() => f.login(login, { sender: {} }));
  assert.throws(() => f.login(login, { senderFrame: { url: "app:test" } }));
  assert.throws(() => f.login({ owner: 1 }));
  f.login(login);
  const a = f.child.sent.at(-1).revision;
  f.child.status(a);
  assert.ok(f.item("下次运行"));
  assert.throws(() => f.login("bad"));
  assert.equal(f.child.sent.at(-1).token, null);
  assert.equal(f.item("下次运行"), undefined);
  f.login("local.B.".repeat(5));
  f.child.status(a);
  assert.equal(f.item("下次运行"), undefined);
  const b = f.child.sent.at(-1).revision;
  f.child.status(b, null);
  assert.ok(f.item("暂无待执行"));
  f.login(null);
  f.child.status(b);
  assert.ok(f.item("桌面会话尚未就绪"));
});

test("only the current child receives reconnects, pause, restore and update shutdown", (t) => {
  const f = fixture(t);
  f.login(login);
  const second = ownedChild();
  f.api.attach(second);
  f.child.emit("close");
  second.receive({ type: "ready" });
  assert.equal(second.sent.at(-1).token, login);
  const rev = second.sent.at(-1).revision;
  f.state.online = false;
  second.status(rev);
  assert.equal(second.sent.at(-1).type, "network");
  assert.equal(second.sent.at(-1).online, false);
  f.state.online = true;
  second.receive({ channel, type: "probe", revision: rev, request: 2 });
  assert.deepEqual(second.sent.at(-1), { channel, type: "probe", revision: rev, request: 2, online: true });
  f.item("暂停本机").click();
  assert.equal(second.sent.at(-1).token, null);
  f.item("恢复本机").click();
  assert.equal(second.sent.at(-1).token, login);
  f.autoUpdater.emit("before-quit-for-update");
  f.app.emit("before-quit");
  f.app.emit("activate");
  assert.equal(f.state.windows, 1);
  assert.equal(f.state.destroyed, 1);
  assert.equal(second.sent.at(-1).token, null);
  assert.equal(second.listenerCount("disconnect"), 0);
});

test("offline reminder stays private with no window and opens only the verified current destination", (t) => {
  const f = fixture(t);
  f.state.online = false;
  f.item("关窗后继续").click({ checked: true });
  f.login(login);
  const revision = f.child.sent.at(-1).revision;
  f.child.status(revision);
  f.close();
  const delivery = { type: "notify", revision, id: "proof", event: "reminder", body: "private" };
  f.child.receive(delivery);
  f.child.receive(delivery);
  assert.equal(f.state.windows, 1);
  assert.equal(f.notices.length, 1);
  const [notice] = f.notices;
  assert.deepEqual(notice.options, { title: "Mira", body: "你有一条到期提醒", silent: true });
  notice.emit("show");
  notice.emit("click");
  const receipts = f.child.sent.filter((m) => m.type === "receipt");
  assert.deepEqual(
    receipts.map((m) => m.status),
    ["submitted", "opened"],
  );
  assert.ok(receipts.every((m) => m.online === false && m.id === "proof"));
  assert.equal(f.state.windows, 1);
  f.state.loading = true;
  const target = { planId: "plan", occurrenceId: "slot" };
  f.child.receive({ type: "open", ...target, revision });
  assert.equal(f.state.windows, 2);
  assert.equal(f.sent.length, 0);
  f.contents().emit("did-finish-load");
  assert.deepEqual(f.sent, [["mira:schedule:open", target]]);
});

test("quiet mode, unavailable and failed delivery never report a successful banner", (t) => {
  const f = fixture(t);
  f.login(login);
  const revision = f.child.sent.at(-1).revision;
  const send = (id) => f.child.receive({ type: "notify", revision, id, event: "result" });
  f.item("定时通知免打扰").click({ checked: true });
  send("muted");
  f.item("定时通知免打扰").click({ checked: false });
  f.state.unsupported = true;
  send("disabled");
  assert.equal(f.notices.length, 0);
  f.state.unsupported = false;
  send("denied");
  f.notices[0].emit("failed", {}, "untrusted detail");
  assert.deepEqual(
    f.child.sent.filter((m) => m.type === "receipt").map((m) => m.status),
    ["suppressed", "unavailable", "failed"],
  );
  assert.ok(!JSON.stringify(f.child.sent).includes("untrusted detail"));
});

test("switching login revokes clicks and an in-flight window load", (t) => {
  const f = fixture(t);
  f.login(login);
  const revision = f.child.sent.at(-1).revision;
  f.child.receive({ type: "notify", revision, id: "A", event: "approval" });
  f.state.loading = true;
  const reveal = { type: "open", revision, planId: "planA", occurrenceId: "old" };
  f.child.receive(reveal);
  f.login("local.B.".repeat(5));
  const size = f.child.sent.length;
  f.notices[0].emit("click");
  f.child.receive(reveal);
  f.contents().emit("did-finish-load");
  assert.equal(f.child.sent.length, size);
  assert.equal(f.sent.length, 0);
});
