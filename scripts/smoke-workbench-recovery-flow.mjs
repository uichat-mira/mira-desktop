import assert from "node:assert/strict";
import http from "node:http";

export async function smokeWorkbenchRecovery({ page, restart, getApp, backendOrigin, authToken }) {
  const title = "P42Test";
  const created = await fetch(backendOrigin + "/threads", {
    method: "POST", headers: { Authorization: "Bearer " + authToken, "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  assert.equal(created.status, 200);
  const threadId = (await created.json()).data.id;
  let requests = 0;
  let retainedCookie = false;
  const fixture = http.createServer((req, res) => {
    if (req.url === "/") {
      requests++;
      retainedCookie ||= (req.headers.cookie ?? "").includes("p42-fixture=retained");
    }
    res.writeHead(200, {
      "Content-Type": "text/html", "Cache-Control": "no-store",
      "Set-Cookie": "p42-fixture=retained; Max-Age=3600; Path=/",
    });
    res.end("<!doctype html><title>P4.2 retained page</title><p>Recovery fixture</p>");
  });
  await new Promise((resolve, reject) => {
    fixture.once("error", reject);
    fixture.listen(0, "127.0.0.1", resolve);
  });
  const url = "http://127.0.0.1:" + fixture.address().port + "/";
  const thread = (p) => p.getByText(title, { exact: true }).first();
  const savedTab = (p) => p.getByRole("tab", { name: "P4.2 retained page" });
  const openThread = async (p) => {
    // A retained login starts on Home, not the chat sidebar.
    await p.goto(new URL("/#/chat", p.url()).href);
    await thread(p).waitFor({ timeout: 30000 });
    if (!await savedTab(p).isVisible()) await thread(p).click();
  };
  try {
    await page.reload();
    await openThread(page);
    console.log("P4.2 fixture thread selected");
    const toggle = page.getByRole("button", { name: /^(显示辅助工作区|Show auxiliary workspace)$/ });
    if (await toggle.isVisible()) await toggle.click();
    await page.getByRole("button", { name: /^(新建工作面向|New workspace surface)$/ }).click();
    await page.getByRole("button", { name: /^(打开 触界|Open Reach)$/ }).click();
    const address = page.getByRole("textbox", { name: /^(网址|Address)$/ });
    await address.fill(url);
    await address.press("Enter");
    await savedTab(page).waitFor();
    const checkpointKey = await page.evaluate((id) =>
      Object.keys(localStorage).find((k) => k.startsWith("mira.workbench.v1.") && k.endsWith(encodeURIComponent("chat:thread:" + id))), threadId);
    assert.ok(checkpointKey, "real UI wrote the thread checkpoint");
    const saved = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), checkpointKey);
    assert.ok(saved.tabs.some((tab) => tab.checkpoint?.url === url));
    const beforeRestart = requests;
    assert.ok(beforeRestart > 0);
    retainedCookie = false;
    console.log("P4.2 checkpoint written; restarting");
    page = await restart();
    await openThread(page);
    await savedTab(page).waitFor();
    const restore = page.getByRole("button", { name: /^(恢复页面|Restore page)$/ });
    await restore.waitFor();
    assert.equal(requests, beforeRestart, "restart must not request saved site");
    const live = await getApp().evaluate(({ webContents }, target) => webContents.getAllWebContents()
      .filter((contents) => contents.getURL().startsWith(target)).length, url);
    assert.equal(live, 0, "dormant record must not own a native page");
    console.log("P4.2 dormant record restored without network; explicit restore");
    await restore.click();
    await page.getByRole("textbox", { name: /^(网址|Address)$/ }).waitFor();
    const deadline = Date.now() + 15000;
    while (requests <= beforeRestart && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(requests > beforeRestart, "explicit restore must actually request the saved site");
    let restoredLive = false;
    while (!restoredLive && Date.now() < deadline) {
      restoredLive = await getApp().evaluate(({ webContents }, target) => webContents.getAllWebContents()
        .some((contents) => contents.getURL() === target), url);
      if (!restoredLive) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(restoredLive, "restored site has a real native page");
    assert.ok(retainedCookie, "persistent browser profile cookie survives the real app restart");
    await page.getByRole("button", { name: /^(关闭 P4\.2 retained page|Close P4\.2 retained page)$/ }).click();
    assert.equal(await savedTab(page).count(), 0);
    console.log("P4.2 explicit restore and persistent cookie verified; closing and restarting");
    page = await restart();
    await openThread(page);
    // Wait for the restored thread's durable layout to be visible, not just the route.
    await page.getByRole("tab", { name: /^(开始|Start)$/ }).waitFor();
    assert.equal(await savedTab(page).count(), 0);
    const record = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)), checkpointKey);
    assert.equal(record.tabs.some((tab) => tab.definitionId === "browser"), false);
    console.log(JSON.stringify({ workbenchRecovery: "passed", realRestart: true, dormantNativeViews: 0, automaticRequests: 0, retainedCookie: true, closedTabNotResurrected: true }));
  } finally {
    fixture.closeAllConnections?.();
    await new Promise((resolve) => fixture.close(resolve));
  }
}
