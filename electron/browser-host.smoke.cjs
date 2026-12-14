"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { app, BrowserWindow, WebContentsView, View, session, nativeImage } = require("electron");
const { createDesktopBrowserHost } = require("./browser-host.cjs");

app.commandLine.appendSwitch("disable-gpu");
if (!process.env.MIRA_BROWSER_SMOKE_USER_DATA) throw new Error("Isolated browser smoke userData required");
app.setPath("userData", process.env.MIRA_BROWSER_SMOKE_USER_DATA);

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve(server.address());
    });
  });

const closeServer = (server) =>
  new Promise((resolve) => server.close(() => resolve()));

const waitForLoad = (contents) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Browser Host smoke timed out waiting for navigation"));
    }, 10_000);

    const finish = () => {
      cleanup();
      resolve();
    };
    const fail = (
      _event,
      errorCode,
      errorDescription,
      validatedUrl,
      isMainFrame,
    ) => {
      if (!isMainFrame) return;
      cleanup();
      reject(
        new Error(
          `Browser Host smoke load failed: ${errorCode} ${errorDescription} ${validatedUrl}`,
        ),
      );
    };
    const cleanup = () => {
      clearTimeout(timer);
      contents.removeListener("did-finish-load", finish);
      contents.removeListener("did-fail-load", fail);
    };

    contents.once("did-finish-load", finish);
    contents.on("did-fail-load", fail);
  });

async function run() {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(
      `<!doctype html><html><head><title>Mira Browser Host Smoke</title></head>
      <body style="background:#c02040;color:white"><h1>Observe fixture</h1><p id="selection">selected fixture text</p>
      <button id="action">Continue fixture</button><input type="password" value="private-password-fixture">
      <textarea>private-textarea-fixture</textarea><div contenteditable="true">private-editable-fixture</div>
      <p hidden>private-hidden-fixture</p></body></html>`,
    );
  });

  let host;
  let nativeWindow;
  try {
    const address = await listen(server);
    assert.equal(typeof address, "object");
    const targetUrl = `http://127.0.0.1:${address.port}/smoke`;

    nativeWindow = new BrowserWindow({
      show: false,
      width: 900,
      height: 700,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    host = createDesktopBrowserHost({
      WebContentsView, View,
      session,
      getApplicationUrl: () => "file:///mira/index.html",
    });

    const reservation = host.acquire("10000000-0000-4000-8000-000000000001");
    assert.match(reservation.lease, /^mira-browser:/);
    assert.equal(reservation.profileId, "default");
    assert.equal(reservation.state.url, null);

    const view = host.resolveView(reservation.lease);
    const loaded = waitForLoad(view.webContents);
    assert.equal(host.navigate(reservation.lease, targetUrl), true);
    await loaded;

    const state = host.getState(reservation.lease);
    assert.equal(state.url, targetUrl);
    assert.equal(state.title, "Mira Browser Host Smoke");
    assert.equal(state.crashed, false);
    assert.equal(state.error, undefined);

    assert.equal(
      host.present(
        reservation.lease,
        { x: 320, y: 72, width: 540, height: 560 },
        nativeWindow.contentView,
      ),
      true,
    );
    assert.equal(nativeWindow.contentView.children.includes(view), true);
    assert.deepEqual(view.getBounds(), {
      x: 320,
      y: 72,
      width: 540,
      height: 560,
    });
    assert.equal(view.getVisible(), true);
    await view.webContents.executeJavaScript(
      "globalThis.__miraBrowserSmokeState = 41",
    );

    await view.webContents.executeJavaScript(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.getElementById("selection"));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    })()`);
    await host.setControl(reservation.lease,"ai");
    const page = await host.observe(reservation.lease, "page");
    assert.equal(page.url, targetUrl);
    assert.equal(page.title, "Mira Browser Host Smoke");
    assert.equal(page.selection, "selected fixture text");
    const snapshot = await host.observe(reservation.lease, "snapshot");
    assert.match(snapshot.text, /Observe fixture/);
    assert.doesNotMatch(JSON.stringify(snapshot), /private-(password|textarea|editable|hidden)-fixture/);
    const button = snapshot.elements.find(element => element.name === "Continue fixture");
    assert.ok(button?.ref);
    assert.equal(await host.isCurrentElementRef(reservation.lease, button.ref), true);
    assert.equal(await view.webContents.executeJavaScript("typeof globalThis.__miraChujieObserveRefs"), "undefined");

    const verifyScreenshot = async (color = "red") => {
      const result = await host.observe(reservation.lease, "screenshot");
      assert.ok(result.screenshot,JSON.stringify(result));
      const bytes = Buffer.from(result.screenshot.data, "base64");
      assert.equal(result.screenshot.mimeType, "image/jpeg");
      assert.ok(bytes.length > 1000 && bytes.length < 1536 * 1024);
      const image = nativeImage.createFromBuffer(bytes);
      assert.equal(image.isEmpty(), false);
      const { width, height } = image.getSize();
      assert.ok(width > 0 && height > 0);
      const bitmap = image.toBitmap();
      // Chromium's native bitmap is BGRA. The bottom-right fixture region is
      // solid red; nonempty but blank/black captures must fail this check.
      const offset = (Math.floor(height * 0.9) * width + Math.floor(width * 0.9)) * 4;
      const channel = {red:2,green:1,blue:0}[color];
      assert.ok(bitmap[offset+channel] > 120 && [0,1,2].filter(i=>i!==channel).every(i=>bitmap[offset+i]<100),
        "screenshot must include current "+color+" fixture background: "+Array.from(bitmap.subarray(offset,offset+4)));
      assert.equal(view.webContents.debugger.isAttached(),false);
    };
    nativeWindow.showInactive();
    await new Promise(resolve => setTimeout(resolve, 300));
    console.log("Observe screenshot: presented");
    await verifyScreenshot();
    assert.equal(host.hide(reservation.lease), true);
    assert.equal(view.getVisible(), false);
    assert.equal(view.webContents.isDestroyed(), false);
    assert.equal(nativeWindow.contentView.children.includes(view), true);
    const hidden = await host.observe(reservation.lease, "snapshot");
    assert.match(hidden.text, /Observe fixture/);
    assert.equal(await host.isCurrentElementRef(reservation.lease, button.ref), false);
    console.log("Observe screenshot: hidden, updated green then blue");
    await view.webContents.executeJavaScript("document.body.style.background='#20b040'");
    await verifyScreenshot("green");
    await view.webContents.executeJavaScript("document.body.style.background='#2040d0'");
    await verifyScreenshot("blue");
    assert.equal(view.getVisible(), false);

    assert.equal(
      host.present(
        reservation.lease,
        { x: 300, y: 72, width: 560, height: 560 },
        nativeWindow.contentView,
      ),
      true,
    );
    assert.equal(view.getVisible(), true);
    assert.deepEqual(view.getBounds(), {
      x: 300,
      y: 72,
      width: 560,
      height: 560,
    });
    assert.equal(
      await view.webContents.executeJavaScript(
        "globalThis.__miraBrowserSmokeState",
      ),
      41,
    );

    const current = await host.observe(reservation.lease, "snapshot");
    const currentRef = current.elements.find(element => element.name === "Continue fixture").ref;
    await view.webContents.executeJavaScript('document.getElementById("action").remove()');
    assert.equal(await host.isCurrentElementRef(reservation.lease, currentRef), false);
    const beforeNavigation = await host.observe(reservation.lease, "snapshot");
    const oldRef = beforeNavigation.elements[0].ref;
    const reloaded = waitForLoad(view.webContents);
    await host.setControl(reservation.lease,"human");
    assert.equal(host.reload(reservation.lease), true);
    await reloaded;
    await host.setControl(reservation.lease,"ai");
    assert.equal(await host.isCurrentElementRef(reservation.lease, oldRef), false);
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(host.observe(reservation.lease, "page", { signal: cancelled.signal }), /cancelled/);
    assert.equal(host.release(reservation.lease), true);
    await assert.rejects(host.observe(reservation.lease, "snapshot"), /Invalid browser lease/);
    assert.equal(nativeWindow.contentView.children.includes(view), false);
    assert.throws(
      () => host.getState(reservation.lease),
      /Invalid browser lease/,
    );

    process.stdout.write("Browser Host Electron presentation + native Observe smoke passed\n");
  } finally {
    host?.dispose();
    nativeWindow?.destroy();
    await closeServer(server);
  }
}

app
  .whenReady()
  .then(run)
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
