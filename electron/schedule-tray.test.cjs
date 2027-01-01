const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { createScheduleTray } = require("./schedule-tray.cjs");

function fixture(platform) {
  let native;
  const actions = [];
  class Tray extends EventEmitter {
    constructor(icon) {
      super();
      native = this;
      this.icon = icon;
      this.destroyed = 0;
    }
    setToolTip(value) { this.tooltip = value; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyed++; }
  }
  const api = createScheduleTray({
    Tray,
    Menu: { buildFromTemplate: (items) => items },
    nativeImage: {
      createFromBitmap(pixels, options) {
        return {
          pixels, options,
          setTemplateImage(value) { this.template = value; },
        };
      },
    },
    platform,
    onOpen: () => actions.push("open"),
    onResults: () => actions.push("results"),
    onQuit: () => actions.push("quit"),
    onPause: (value) => actions.push(["pause", value]),
    onBackground: (value) => actions.push(["background", value]),
  });
  const get = (prefix) => native.menu.find((item) => item.label?.startsWith(prefix));
  return { api, native, actions, get };
}

const ready = { ready: true, background: false, paused: false, nextAt: null };

test("macOS uses the native menu bar click and a template icon", () => {
  const { api, native, actions, get } = fixture("darwin");
  assert.equal(native.icon.template, true);
  assert.ok(native.icon.pixels.includes(255));
  assert.equal(native.listenerCount("click"), 0);
  get("打开 Mira").click();
  get("彻底退出").click();
  assert.deepEqual(actions, ["open", "quit"]);
  api.destroy();
});

test("Windows click opens once; replacing menus and destroying the tray release old actions", () => {
  const { api, native, actions, get } = fixture("win32");
  assert.ok(!native.icon.template);
  for (let i = 0; i < 5; i++) api.update(ready);
  assert.equal(native.listenerCount("click"), 1);
  native.emit("click");
  const quit = get("彻底退出");
  api.destroy();
  api.destroy();
  quit.click();
  native.emit("click");
  assert.deepEqual(actions, ["open"]);
  assert.equal(native.listenerCount("click"), 0);
  assert.equal(native.destroyed, 1);
});

test("the results shortcut follows the active menu and exposes no record IDs", () => {
  const { api, get, actions } = fixture("darwin");
  assert.equal(get("查看定时任务结果").enabled, false);
  api.update(ready);
  const entry = get("查看定时任务结果");
  entry.click();
  api.update({ ...ready, ready: false });
  entry.click();
  assert.deepEqual(actions, ["results"]);
  api.destroy();
});

test("background mode is opt-in and the owner supplies the committed preference", () => {
  const { api, actions, get } = fixture("win32");
  assert.equal(get("关窗后继续").checked, false);
  assert.ok(get("关闭最后一个窗口将退出"));
  get("关窗后继续").click({ checked: true });
  api.update({ ...ready, background: true });
  assert.equal(get("关窗后继续").checked, true);
  assert.ok(get("关窗后 Mira 将继续运行"));
  get("关窗后继续").click({ checked: false });
  assert.deepEqual(actions, [["background", true], ["background", false]]);
  api.destroy();
});

test("session changes clear the next time and invalidate pending pause commands", () => {
  const { api, native, actions, get } = fixture("darwin");
  assert.equal(get("暂停").enabled, false);
  assert.ok(get("桌面会话尚未就绪"));
  api.update(ready);
  assert.ok(get("暂无待执行任务"));
  const nextAt = new Date(2026, 11, 25, 18, 7).getTime();
  api.update({ ...ready, nextAt, title: "private" });
  assert.match(get("下次运行").label, /18:07/);
  assert.doesNotMatch(JSON.stringify(native.menu) + native.tooltip, /private/);
  get("暂停").click();
  api.update({ ...ready, nextAt, paused: true });
  const resume = get("恢复");
  resume.click();
  api.update({ ...ready, nextAt, ready: false });
  resume.click();
  assert.ok(get("桌面会话尚未就绪"));
  assert.doesNotMatch(JSON.stringify(native.menu) + native.tooltip, /18:07/);
  assert.deepEqual(actions, [["pause", true], ["pause", false]]);
  api.destroy();
});
