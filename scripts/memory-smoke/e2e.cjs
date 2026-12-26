const { app, BrowserWindow } = require("electron");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const delay = require("node:timers/promises").setTimeout;
const session = JSON.parse(fs.readFileSync(0, "utf8"));
const base = process.env.MEMORY_SMOKE_DIR;
const target = path.join(base, "renderer");
fs.mkdirSync(target, { recursive: true });
app.setPath("userData", target);
app.setPath("sessionData", target);
app.setPath("logs", base);
app.disableHardwareAcceleration();
app.dock?.hide();
let win;
const run = (js) => win.webContents.executeJavaScript(js, true);
const call = (fn, ...args) => run("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
async function wait(fn, query) {
  let trace;
  for (let i = 0; i < 120; i++) {
    trace = await call(fn, query);
    if (trace) return trace;
    await delay(75);
  }
  throw Error(
    "wait timeout: " + query + " in " + (await run("document.body.innerText.slice(-380)")),
  );
}
async function seen(label) {
  return wait((x) => document.body.innerText.includes(x), label);
}
async function capture(name) {
  await run("document.fonts.ready.then(()=>true)");
  await delay(320);
  const m = await call(() => {
    const w = document.querySelector("[data-memory-state]"),
      rect = w?.getBoundingClientRect();
    return {
      theme: document.documentElement.className,
      width: innerWidth,
      height: innerHeight,
      rendered: document.querySelectorAll("[data-uchat-item]").length,
      draft: document.querySelector("textarea")?.value,
      item: w?.closest("[data-uchat-item]")?.dataset.uchatItem,
      state: w?.dataset.memoryState,
      body: [document.body.clientWidth, document.body.scrollWidth],
      block: w && [
        w.clientWidth,
        w.scrollWidth,
        Math.floor(rect.left),
        Math.ceil(rect.right),
        Math.floor(rect.top),
        Math.ceil(rect.bottom),
      ],
      controls:
        w &&
        Array.from(w.querySelectorAll("button")).map((b) => [
          b.textContent.trim(),
          b.disabled,
          b.getBoundingClientRect().width,
          b.getBoundingClientRect().height,
        ]),
    };
  });
  console.log("view", name, JSON.stringify(m));
  const img = await win.webContents.capturePage();
  assert(!img.isEmpty());
  fs.writeFileSync(path.join(base, name + ".png"), img.resize({ width: m.width }).toPNG());
  assert(m.body[0] + 1 >= m.body[1]);

  if (m.block) {
    const [w, s, x, r, y, b] = m.block;
    assert(
      w > 0 && w + 1 >= s && x >= 0 && r <= m.width && y >= 0 && b <= m.height,
      "overflow or hidden",
    );
  }
}
async function press(label) {
  await wait((text) => {
    const b = Array.from(document.querySelectorAll("button")).find(
      (n) =>
        !n.disabled &&
        (n.textContent.trim() === text ||
          (n.querySelector("time") && n.innerText.trim().endsWith(text))),
    );
    if (!b) return false;
    b.focus();
    return document.activeElement === b;
  }, label);
  const d = win.webContents.debugger;
  for (const type of ["keyDown", "keyUp"])
    await d.sendCommand("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 36,
      ...(type === "keyDown" ? { text: "\r", unmodifiedText: "\r" } : {}),
    });
  await delay(150);
  console.log("keyboard Enter", label);
}
async function smoke() {
  await app.whenReady();
  win = new BrowserWindow({
    show: false,
    width: 1275,
    height: 920,
    useContentSize: true,
    webPreferences: {
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({
      cancel:
        !details.url.startsWith(session.origin + "/") &&
        !details.url.startsWith("data:") &&
        !details.url.startsWith("blob:"),
    });
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("console-message", (evt, level, msg) => {
    if (level > 1) console.log("renderer", msg?.slice(0, 280));
  });
  win.webContents.debugger.attach("1.3");
  console.log("Electron", process.versions.electron);
  const { scenes, token, user } = session;
  await win.loadURL(session.origin + "/");
  await Promise.race([
    win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }),
    delay(1200),
  ]);
  await call((input) => window.launch(input), { user, token });
  await seen("关于你");
  const checkWidth = async (margin) => {
    const box = await run(`(()=>{
    const main=document.querySelector("main");
    return {width:main.clientWidth,scroll:main.scrollWidth,boxes:["main>div:nth-child(2)","main header","main form","main article","main footer"].map(s=>{const b=document.querySelector(s).getBoundingClientRect();return [b.x,b.right]})}
   })()`);
    console.log("reading layout", JSON.stringify(box));
    assert.equal(box.width, box.scroll);
    for (const [x, right] of box.boxes.slice(1)) {
      assert.equal(x, margin);
      assert.equal(right, box.width - margin);
    }
  };
  await checkWidth(28);
  await capture("01-reading");
  const ask = async (text, expected) => {
    await call((q) => {
      const node = document.querySelector("input[type=search]");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(node, q);
      node.dispatchEvent(new Event("input", { bubbles: true }));
    }, text);
    await wait(() => !document.querySelector("form button[type=submit]").disabled);
    await run('document.querySelector("form button[type=submit]").click()');
    await wait(
      (x) => document.querySelector("main [role=status]")?.innerText.includes(x),
      expected,
    );
    console.log(
      "question",
      text,
      await run('document.querySelector("main [role=status]").innerText'),
    );
  };
  const clear = async () => {
    await run('document.querySelector("button[aria-label=清空搜索]").click()');
    await delay(200);
  };
  await ask("两分钟最多能发几次", "46 次");
  await press("查看依据");
  await seen("查看原话");
  await capture("01a-46");
  await press("查看原话");
  await wait((id) => window.focused === id, scenes.userMessageId);
  await delay(650);
  console.log(
    "focus",
    await run(
      "JSON.stringify([runtime.getThread(runtime.getState().activeThreadId).messages.length,document.activeElement?.closest('[data-uchat-item]')?.dataset?.uchatItem===window.focused,document.querySelector('[data-uchat-item]')?.innerText])",
    ),
  );
  await seen("澄灯每分钟 23 次");
  assert(
    await run(
      "document.activeElement?.closest('[data-uchat-item]')?.dataset.uchatItem===window.focused",
    ),
  );
  await capture("01b-long-history");
  await run("window.go('/memory')");
  await seen("关于你");
  await press("澄灯每分钟 23 次");
  await seen("澄灯接口说明");
  await run("document.activeElement.blur()");
  await capture("01b-expanded");
  await press("查看原话");
  await wait((id) => window.focused === id, scenes.userMessageId);
  await seen("澄灯每分钟 23 次");
  await capture("02-source");
  await run("document.querySelector('a[href=\"/memory\"]').click()");
  await seen("记一件事");
  const type = async (text) => {
    await wait(() => !!document.querySelector("textarea"));
    await call((text) => {
      const node = document.querySelector("textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(node, text);
      node.dispatchEvent(new Event("input", { bubbles: true }));
    }, text);
    await press(
      await run("document.querySelector('[role=dialog] button[type=submit]').innerText.trim()"),
    );
    await seen(text);
  };
  await press("记一件事");
  await capture("02b-add");
  await type("周报先写结论");

  await seen("由你记下");
  await press("修改");
  await type("周报先写结论和风险");
  await run("window.setMode('dark')");
  win.setContentSize(390, 764);
  await delay(300);
  await checkWidth(16);
  await press("澄灯每分钟 23 次");
  await press("修改");
  await type("澄灯每分钟 31 次");
  await ask("两分钟最多能发几次", "62 次");
  await press("查看依据");
  await seen("由你记下");
  await capture("03a-62");
  await ask("之前是每分钟 23 次吗", "当时的约定");
  await capture("03b-past");
  await clear();
  if (!(await run("document.body.innerText.includes('忘记')"))) await press("澄灯每分钟 31 次");
  await press("忘记");
  await seen("确认忘记");
  await capture("03-preview");
  await press("确认忘记");
  await seen("已忘记");
  assert(!(await run("document.body.innerText.includes('46 次')")));
  await capture("04-after");
  await ask("之前是每分钟 23 次吗", "我没找到足够的依据");
  await ask("两分钟最多能发几次", "我没找到足够的依据");
  assert(!/(23|46|31|62) 次/.test(await run("document.body.innerText")));
  await capture("04a-forgotten");
  await ask("澄灯请求还需要签名吗？", "每次请求都要签名");
  await press("查看依据");
  await seen("查看原话");
  await capture("04b-signature");
  await clear();
  await press("撤销");
  await seen("澄灯每分钟 31 次");
  await capture("05-restored");
  await run("window.enable(false).then(()=>true)");
  await run("window.dispatchEvent(new Event('focus'))");
  await seen("私人记忆已关闭");
  await press("记一件事");
  await type("昨天一起去了看展");
  await capture("06-disabled");
  await run("window.enable(true).then(()=>true)");
  await run("window.go('/chat')");
  await seen("第99次记录");
  for (const flag of [true, false]) {
    await call((v) => window.auto(v).then(() => true), flag);
    const prior = await run("runtime.getState().activeThreadId");
    assert.equal(prior, scenes.source);
    await run("runtime.setComposerText('OLD-DRAFT-763')");
    await press("临时对话");
    await seen("本次不读取或写入私人记忆");
    const temp = await run("runtime.getState().activeThreadId");
    assert(temp && temp !== prior);
    await seen("退出临时对话");
    assert.equal(await run("runtime.getState().composer.text"), "");
    assert.equal(
      await run("runtime.getThread(runtime.getState().activeThreadId).messages.length"),
      0,
    );
    await run("runtime.loadThreads().then(()=>true)");
    assert.equal(await run("runtime.getState().activeThreadId"), temp);
    await run("runtime.setComposerText('TEMP-DRAFT-763')");
    assert(
      await run(
        "document.querySelector('textarea').getBoundingClientRect().top>window.innerHeight/3",
      ),
    );
    await capture("07-temporary-" + flag);
    await press("退出临时对话");
    await wait((id) => runtime.getState().activeThreadId === id, prior);
    assert.equal(await run("runtime.getState().composer.text"), "OLD-DRAFT-763");
    await wait((id) => !runtime.getThread(id), temp);
    await capture("08-return-" + flag);
  }
  const stranded = await run("window.begin()");
  await seen("退出临时对话");
  await run("runtime.setComposerText('STRANDED-763')");
  fs.writeFileSync(path.join(base, "stranded.txt"), stranded);
  // Destroy the isolated renderer without exiting the temporary chat first.
  const previous = win;
  win = new BrowserWindow({
    show: false,
    width: 1275,
    height: 920,
    useContentSize: true,
    webPreferences: {
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  previous.destroy();
  await win.loadURL(session.origin + "/");
  await call((input) => window.launch(input), { user, token });
  await seen("关于你");
  await wait((id) => runtime.getState().activeThreadId === id, scenes.source);
  await run("window.go('/chat')");
  await seen("第99次记录");
  assert.equal(await call((id) => !!runtime.getThread(id), stranded), false);
  assert.equal(await run("runtime.getState().composer.text.includes('STRANDED-763')"), false);
  await capture("09-reopen");
}
smoke()
  .then(() => app.exit(0))
  .catch(async (e) => {
    console.error(e.message, e.stack?.split("\n").slice(-4).join("\n"));
    if (win) {
      console.log("DOM", await run("document.body.innerText.slice(-420)").catch(() => null));
      const img = await win.webContents.capturePage().catch(() => null);
      if (img) fs.writeFileSync(path.join(base, "failure.png"), img.toPNG());
    }
    app.exit(1);
  });
