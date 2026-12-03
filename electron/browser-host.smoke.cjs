"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const { app, WebContentsView, session } = require("electron");
const { createDesktopBrowserHost } = require("./browser-host.cjs");

app.commandLine.appendSwitch("disable-gpu");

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
  try {
    const address = await listen(server);
    assert.equal(typeof address, "object");
    const targetUrl = `http://127.0.0.1:${address.port}/smoke`;

    host = createDesktopBrowserHost({
      WebContentsView,
      session,
      getApplicationUrl: () => "file:///mira/index.html",
    });

    const reservation = host.acquire();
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

    assert.equal(host.release(reservation.lease), true);
    assert.throws(
      () => host.getState(reservation.lease),
      /Invalid browser lease/,
    );

    process.stdout.write("Browser Host Electron smoke passed\n");
  } finally {
    host?.dispose();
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
