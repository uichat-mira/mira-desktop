import assert from "node:assert/strict";
import http from "node:http";

const until = async (label, predicate, timeout = 12_000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Browser Workbench smoke timed out: " + label);
};

export async function smokeBrowserWorkbench(electronApp, page) {
  const fixture = http.createServer((req, res) => {
    const second = req.url === "/second";
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(second
      ? '<!doctype html><title>Mira Smoke Second</title><p>second</p>'
      : '<!doctype html><title>Mira Smoke First</title><a href="/second" target="_blank">new tab</a><input id="draft"><script>globalThis.marker = 41</script>');
  });
  await new Promise((resolve, reject) => {
    fixture.once("error", reject);
    fixture.listen(0, "127.0.0.1", resolve);
  });
  try {
    const origin = "http://127.0.0.1:" + fixture.address().port;
    const views = () => electronApp.evaluate(({ BrowserWindow }, origin) =>
      BrowserWindow.getAllWindows().flatMap((win) =>
        win.contentView.children.filter((view) => view.webContents && !view.webContents.isDestroyed() &&
          view.webContents.getURL().startsWith(origin)).map((view) => ({
            id: view.webContents.id,
            url: view.webContents.getURL(),
            visible: view.getVisible(),
            bounds: view.getBounds(),
          })),
      ), origin);
    const firstView = async (visible) => (await views()).find((view) => view.url === origin + "/" && view.visible === visible);
    const openButton = page.getByRole("button", { name: /^(显示辅助工作区|Show auxiliary workspace)$/ });
    if (await openButton.isVisible()) await openButton.click();
    await page.getByRole("button", { name: /^(打开 浏览器|Open Browser)$/ }).click();
    const address = page.getByRole("textbox", { name: /^(网址|Address)$/ });
    await address.fill(origin + "/");
    await address.press("Enter");
    await page.getByRole("tab", { name: "Mira Smoke First" }).waitFor();
    const first = await until("first native view visible", () => firstView(true));
    assert.equal(await address.inputValue(), new URL(origin).host);
    await address.click();
    await until("focused address shows full URL", async () => (await address.inputValue()) === origin + "/");
    await address.fill("discard.example");
    await address.press("Escape");
    assert.equal(await address.inputValue(), new URL(origin).host);
    await page.getByRole("button", { name: /^(扩展程序|Extensions)$/ }).click();
    const extensionMenu = page.getByRole("menu");
    await extensionMenu.getByText(/^(尚不支持浏览器扩展|Browser extensions are not supported yet)$/).waitFor();
    await until("extension menu hides native page", () => firstView(false));
    await page.keyboard.press("Escape");
    await extensionMenu.waitFor({ state: "hidden" });
    assert.equal((await until("extension menu restores page", () => firstView(true))).id, first.id);
    await page.getByRole("button", { name: /^(更多浏览器操作|More browser actions)$/ }).click();
    const moreMenu = page.getByRole("menu");
    await moreMenu.getByText(/^(默认临时会话|Default temporary session)$/).waitFor();
    await moreMenu.getByText(/^(在系统浏览器打开|Open in system browser)$/).waitFor();
    await until("more menu hides native page", () => firstView(false));
    await page.keyboard.press("Escape");
    await moreMenu.waitFor({ state: "hidden" });
    assert.equal((await until("more menu restores page", () => firstView(true))).id, first.id);
    // Loading status and menu visibility can change geometry asynchronously.
    // Compare the current view to the current anchor, not an earlier snapshot.
    const aligned = await until("native bounds match current viewport", async () => {
      const currentView = await firstView(true);
      const anchor = await page.locator("[data-browser-native-viewport]").boundingBox();
      if (!currentView || !anchor || currentView.id !== first.id) return false;
      return ["x", "y", "width", "height"].every(
        (key) => Math.abs(currentView.bounds[key] - anchor[key]) <= 2,
      ) && currentView;
    });
    await electronApp.evaluate(async ({ webContents }, id) => {
      await webContents.fromId(id).executeJavaScript("document.querySelector('#draft').value = 'retained'; globalThis.marker = 42");
    }, first.id);
    await page.getByRole("button", { name: /^(隐藏辅助工作区|Hide auxiliary workspace)$/ }).click();
    await until("collapse hides native page", () => firstView(false));
    await page.getByRole("button", { name: /^(显示辅助工作区|Show auxiliary workspace)$/ }).click();
    const shown = await until("reopen restores same page", () => firstView(true));
    assert.equal(shown.id, first.id);
    const retained = await electronApp.evaluate(({ webContents }, id) =>
      webContents.fromId(id).executeJavaScript("[globalThis.marker, document.querySelector('#draft').value]"), first.id);
    assert.deepEqual(retained, [42, "retained"]);
    await page.getByRole("button", { name: /^(Create Workspace|创建工作空间)$/ }).first().click();
    await page.getByRole("dialog").waitFor();
    await until("real workspace modal hides page", () => firstView(false));
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal((await until("modal close restores page", () => firstView(true))).id, first.id);

    await electronApp.evaluate(({ webContents }, id) =>
      webContents.fromId(id).executeJavaScript("document.querySelector('a').click()"), first.id);
    await page.getByRole("tab", { name: "Mira Smoke Second" }).waitFor();
    const second = await until("popup becomes new native tab", async () =>
      (await views()).find((view) => view.url === origin + "/second" && view.visible));
    assert.notEqual(second.id, first.id);
    await until("first tab retained hidden", () => firstView(false));
    await page.getByRole("tab", { name: "Mira Smoke First" }).click();
    assert.equal((await until("tab switch restores first", () => firstView(true))).id, first.id);
    await page.getByRole("button", { name: /^(关闭 Mira Smoke First|Close Mira Smoke First)$/ }).click();
    await until("closed native page destroyed", async () =>
      electronApp.evaluate(({ webContents }, id) => !webContents.fromId(id), first.id));
    console.log(JSON.stringify({ browserWorkbench: "passed", nativeView: true, bounds: aligned.bounds, retained, actualModal: true, toolbarMenus: true, addressEditing: true, popup: true, tabClose: true }));
  } finally {
    fixture.closeAllConnections?.();
    await new Promise((resolve) => fixture.close(resolve));
  }
}
