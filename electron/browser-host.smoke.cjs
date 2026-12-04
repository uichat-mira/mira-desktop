"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { app, BrowserWindow, WebContentsView, session } = require("electron");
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
      "<!doctype html><html><head><title>Mira Browser Host Smoke</title></head><body>ok</body></html>",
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
      WebContentsView,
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

    assert.equal(host.hide(reservation.lease), true);
    assert.equal(view.getVisible(), false);
    assert.equal(view.webContents.isDestroyed(), false);
    assert.equal(nativeWindow.contentView.children.includes(view), true);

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

    assert.equal(host.release(reservation.lease), true);
    assert.equal(nativeWindow.contentView.children.includes(view), false);
    assert.throws(
      () => host.getState(reservation.lease),
      /Invalid browser lease/,
    );

    process.stdout.write("Browser Host Electron presentation smoke passed\n");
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
