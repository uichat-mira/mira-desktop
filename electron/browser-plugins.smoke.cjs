"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");
const fs = require("node:fs");
const path = require("node:path");
const { app, WebContentsView, View, session, BrowserWindow } = require("electron");
const { work, shell, sites: [a, b], phase } = JSON.parse(process.env.MIRA_PLUGIN_SMOKE);
const { createDesktopBrowserHost } = require(path.join(shell, "browser-host.cjs"));
app.setPath("userData", work);
app.commandLine.appendSwitch("disable-gpu");
app.dock?.hide();
const owner = "10000000-0000-4000-8000-000000000001";
const other = "20000000-0000-4000-8000-000000000002";

async function run() {
  const pluginRoot = path.join(work, "chujie-plugins");
  const win = new BrowserWindow({ show: false });
  const host = createDesktopBrowserHost({ session, WebContentsView, View, pluginRoot });
  const open = account => {
    const { lease } = host.acquire(account);
    const view = host.resolveView(lease);
    win.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 640, height: 440 });
    return { lease, wc: view.webContents };
  };
  const tab = open(owner);
  const { lease, wc } = tab;
  const id = "titles";
  const list = tabLease => host.pluginRequest(tabLease, a, { kind: "list" });
  const preview = pkg => host.pluginRequest(lease, a, { kind: "preview", pkg });
  const change = (action, extra = {}, tabLease = lease) =>
    host.pluginRequest(tabLease, a, { kind: "change", command: { action, id, ...extra } });
  const install = async (pkg, action = "install") => {
    const { digest } = await preview(pkg);
    return change(action, { pkg, approvedDigest: digest });
  };
  const inspect = (target, code) => target.executeJavaScriptInIsolatedWorld(1002, [{ code }], false);
  const panel = "globalThis.miraPanels.get('titles')";
  const text = target => inspect(target, "globalThis.miraPanels?.get('titles')?.output.textContent ?? ''");
  async function expectText(expected, target = wc) {
    for (let n = 0; n < 60; n++) {
      if (await text(target) === expected) return;
      await wait(80);
    }
    assert.equal(await text(target), expected, "Unexpected plugin panel content");
  }
  async function navigate(target, url) {
    const loaded = once(target.wc, "did-finish-load");
    assert.notEqual(host.navigate(target.lease, url), false);
    await loaded;
  }
  async function absent(target) {
    await wait(720);
    assert.equal(await target.executeJavaScript("document.querySelectorAll('[data-mira-plugin]').length"), 0);
    assert.equal(await inspect(target, "globalThis.miraPanels?.size ?? 0"), 0);
  }
  const v1 = { id, name: "Titles", version: 1, sites: [a], permissions: ["read", "panel", "storage"],
    selector: "h2", script: 'return { lines: rows.filter(t=>t.includes(query)).map(t=>"1:"+t), state:query || state };' };
  const v2 = { ...v1, version: 2, script: 'return {lines:rows.map(t=>"2:"+t+":"+state)};' };
  try {
    await navigate(tab, a);
    if (phase === "install") {
      if (wc.isLoadingMainFrame()) await once(wc, "did-stop-loading");
      const draft = { kind: "plugin", id: "assistant-sample", name: "Assistant", version: 1,
        selector: "h2,.fault", script: "if (rows.includes('Fail')) throw Error(); return {lines:rows};" };
      const act = (pluginAction, extra) => host.interact(lease, { ...draft, pluginAction, ...extra });
      await host.setControl(lease, "ai");
      await assert.rejects(act("request", { sites: [b] }), /Invalid browser action/);
      assert.equal((await act("request", { script: "throw Error('private')" })).outcome, "rejected");
      const probe = await act("test");
      assert.equal(probe.outcome, "dispatched", probe.reason);
      assert.equal(probe.matched, 1);
      assert.equal(probe.output, 1);
      assert.equal((await act("request")).needsHumanReview, true);
      const withdraw = { kind: "plugin", id: draft.id, pluginAction: "withdraw" };
      assert.equal((await host.interact(lease, withdraw)).withdrawn, true);
      assert.equal((await host.interact(lease, withdraw)).reason, "NO_PROPOSAL");
      await act("request");
      await host.setControl(lease, "human");
      const { proposal } = await list(lease);
      await change("dismiss", { id: draft.id, digest: proposal.digest });
      await assert.rejects(change("install", { id: draft.id, pkg: proposal.pkg,
        approvedDigest: proposal.digest, source: "assistant" }), /STALE_OPERATION/);
      await absent(wc);
      await assert.rejects(change("install", { pkg: v1 }), /APPROVAL_REQUIRED/);
      await assert.rejects(change("install", { pkg: { ...v1, sites: [a,b] }, approvedDigest: (await preview(v1)).digest }), /APPROVAL_REQUIRED/);
      await assert.rejects(preview({ ...v1, permissions: ["read","panel","network"] }), /INVALID_PERMISSION/);
      await assert.rejects(preview({ ...v1, sites: ["https://*.example.org"] }), /INVALID_SITE/);
      await install(v1);
      await expectText("1:Alpha");
      await wc.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<h2>Next</h2>')");
      await expectText("1:Alpha\n1:Next");
      await inspect(wc, panel + ".input.value='Next'");
      await expectText("1:Next");
      await navigate(tab, a + "/next");
      await expectText("1:Alpha");
      const loaded = once(wc, "did-finish-load");
      host.reload(lease);
      await loaded;
      await expectText("1:Alpha");
      await navigate(tab, b);
      await absent(wc);
      assert.equal(await inspect(wc, "typeof globalThis.miraPanels"), "undefined");
      await navigate(tab, a);
      await expectText("1:Alpha");
      await host.setControl(lease, "ai");
      assert.equal((await act("request")).needsHumanReview, true);
      await host.setControl(lease, "human");
      await navigate(tab, a + "/review");
      assert.equal((await list(lease)).proposal, undefined);
      if (wc.isLoadingMainFrame()) await once(wc, "did-stop-loading");
      await host.setControl(lease, "ai");
      assert.equal((await act("request")).needsHumanReview, true);
      await host.setControl(lease, "human");
      const fresh = (await list(lease)).proposal;
      await change("install", { id: draft.id, pkg: fresh.pkg, source: fresh.source, approvedDigest: fresh.digest });
      console.log("PASS install, approval, dynamic content, filter, navigation, reload, site isolation");
    } else {
      await expectText("1:Alpha");
      const sample = "assistant-sample";
      await host.setControl(lease, "ai");
      const status = { kind: "plugin", pluginAction: "status", id: sample };
      async function waitForStatus(predicate) {
        for (let i = 0; i < 60; i++) {
          const result = await host.interact(lease, status);
          if (predicate(result)) return result;
          await wait(80);
        }
        assert.fail("Plugin status did not settle");
      }
      const restored = await waitForStatus(result => result.running);
      assert.equal(restored.output, 1);
      assert.equal(restored.matched, 1);
      assert.equal(restored.version, 1);
      assert.equal(restored.installed, true);
      const failed = await host.interact(lease, { ...status, pluginAction: "request", name: "Assistant",
        version: 2, selector: "h2", script: "throw Error('not public')" });
      assert.equal(failed.reason, "PLUGIN_EXECUTION_FAILED");
      assert.equal((await host.interact(lease, status)).version, 1);
      await wc.executeJavaScript("document.body.insertAdjacentHTML('beforeend','<span class=fault>Fail</span>')");
      const stopped = await waitForStatus(result => result.error);
      assert.equal(stopped.error, "PLUGIN_EXECUTION_FAILED");
      assert.equal(stopped.running, false);
      assert.equal(stopped.matched, undefined);
      assert.equal(stopped.output, undefined);
      await wc.executeJavaScript("document.querySelector('.fault').remove()");
      await host.setControl(lease, "human");
      assert.equal((await list(lease)).proposal, undefined);
      await change("uninstall", { id: sample });
      const second = open(owner);
      await navigate(second, a);
      await expectText("1:Alpha", second.wc);
      for (const script of ["invalid !", "while(true){}", "return {lines:[require('fs')]}", "return {lines:[fetch('https://example.org')]}", "if(rows.includes('Alpha')) throw Error(); return {lines:[]}"]) {
        await assert.rejects(install({ ...v2, script }, "update"), /PLUGIN_EXECUTION_FAILED/);
        assert.equal(await text(wc), "1:Alpha");
      }
      await install(v2, "update");
      await expectText("2:Alpha:Next");
      await expectText("2:Alpha:Next", second.wc);
      await change("rollback");
      await expectText("1:Alpha");
      await change("disable");
      await Promise.all([absent(wc), absent(second.wc)]);
      await change("enable");
      await expectText("1:Alpha");
      await change("revoke", { site: a });
      await absent(wc);
      assert.equal(await wc.executeJavaScript("document.querySelector('input').value"), "draft");
      await change("uninstall");
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(pluginRoot, owner + ".json"), "utf8")), []);
      await install(v1);
      await host.setControl(lease, "ai");
      await assert.rejects(change("disable"), /CONTROL_REQUIRED/);
      await host.setControl(lease, "human");
      const download = once(wc.session, "will-download");
      wc.downloadURL(a + "/download");
      assert.equal((await download)[0].defaultPrevented, true);
      const foreign = open(other);
      await assert.rejects(list(lease), /lease/);
      await navigate(foreign, a);
      await absent(foreign.wc);
      assert.deepEqual((await list(foreign.lease)).plugins, []);
      const back = open(owner);
      await navigate(back, a);
      await expectText("1:Alpha", back.wc);
      await change("uninstall", {}, back.lease);
      await absent(back.wc);
      console.log("PASS restart, state, invalid updates, sandbox, rollback, two tabs, revocation, uninstall, takeover, download, accounts");
    }
  } finally { host.dispose(); win.destroy(); }
}
app.whenReady().then(run).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
