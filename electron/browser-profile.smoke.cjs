"use strict";

const assert = require("node:assert/strict");
const { app, session, WebContentsView, View } = require("electron");
const { createDesktopBrowserHost } = require("./browser-host.cjs");

const userData = process.env.MIRA_BROWSER_SMOKE_USER_DATA;
const url = process.env.MIRA_BROWSER_SMOKE_URL;
const phase = process.env.MIRA_BROWSER_SMOKE_PHASE;
if (!userData || !url || !["seed", "verify"].includes(phase)) throw new Error("Isolated smoke configuration required");
app.setPath("userData", userData);
app.commandLine.appendSwitch("disable-gpu");

const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";

async function run() {
  const host = createDesktopBrowserHost({ WebContentsView, View, session });
  const open = async (id) => {
    const { lease } = host.acquire(id);
    const contents = host.resolveView(lease).webContents;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Profile navigation timed out")), 7000);
      contents.once("did-finish-load", () => { clearTimeout(timer); resolve(); });
      host.navigate(lease, url);
    });
    return { lease, contents };
  };
  const seed = async ({ contents }, value) => {
    await contents.session.cookies.set({ url, name: "fixture", value, expirationDate: Date.now() / 1000 + 3600 });
    await contents.executeJavaScript(`localStorage.setItem("fixture", ${JSON.stringify(value)})`);
    await contents.session.cookies.flushStore();
    contents.session.flushStorageData();
  };
  const check = async ({ contents }, expected) => {
    assert.equal((await contents.session.cookies.get({ url, name: "fixture" }))[0]?.value ?? null, expected);
    assert.equal(await contents.executeJavaScript('localStorage.getItem("fixture")'), expected);
  };
  try {
    if (phase === "seed") {
      const a = await open(A);
      await seed(a, "alpha");
      const second = await open(A);
      await check(second, "alpha");
      host.release(a.lease);
      host.release(second.lease);
      const b = await open(B);
      await check(b, null);
      await seed(b, "beta");
    } else {
      const a = await open(A);
      await check(a, "alpha");
      const b = await open(B);
      await check(b, "beta");
      assert.throws(() => host.getState(a.lease), /Invalid browser lease/);
      const a2 = await open(A);
      await host.clearProfile(a2.lease);
      const clean = await open(A);
      await check(clean, null);
      const unchanged = await open(B);
      await check(unchanged, "beta");
    }
    console.log("Browser Profile real Electron " + phase + " passed");
  } finally {
    host.dispose();
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error);
  app.exit(1);
});
