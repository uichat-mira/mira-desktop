import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";

export async function smokePlugins({ page, electronApp, testArtifactRoot, restart }) {
  const folder = fs.mkdtempSync(path.join(testArtifactRoot, "plugin-ui-"));
  console.log("Plugin evidence", folder);
  const fixture = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<title>Plugin fixture</title><h2>Alpha</h2><h2>Bravo</h2><input value='draft'>");
  });
  await new Promise(resolve => fixture.listen(0,"127.0.0.1",resolve));
  const site = "http://127.0.0.1:" + fixture.address().port;
  const button = name => page.getByRole("button", { name, exact: true });
  const toolbar = () => button(/^(触界插件|Reach plugins)$/);
  const dialog = () => page.getByRole("dialog");
  const escape = () => page.keyboard.press("Escape");
  const shot = name => dialog().screenshot({ path: path.join(folder, name + ".png") });
  async function open(url) {
    page.setDefaultTimeout(14000);
    const show = button(/^(显示辅助工作区|Show auxiliary workspace)$/);
    await button(/^(显示辅助工作区|Show auxiliary workspace|新建工作面向|New workspace surface)$/).first().waitFor();
    if (await show.isVisible()) await show.click();
    await button(/^(新建工作面向|New workspace surface)$/).click();
    await button(/^(打开 触界|Open Reach)$/).click();
    const address = page.getByRole("textbox", { name: /^(网址|Address)$/ });
    await address.fill(url);
    await address.press("Enter");
    await page.waitForFunction(host => [...document.querySelectorAll("[data-browser-toolbar] input")].some(el => el.value === host), new URL(url).host);
    await toolbar().click({ timeout: 35000 });
    await dialog().waitFor();
  }
  const view = origin => electronApp.evaluate(async ({ BrowserWindow }, origin) => {
    for (const win of BrowserWindow.getAllWindows()) {
      for (const v of win.contentView.children) {
        const wc = v.webContents;
        if (!wc || !wc.getURL().startsWith(origin)) continue;
        return { visible: v.getVisible(), output: await wc.executeJavaScriptInIsolatedWorld(1002, [{
          code: "Array.from(globalThis.miraPanels?.values() ?? [], p => p.output.textContent)"
        }], false) };
      }
    }
  }, origin);
  const until = async check => {
    for (let i = 0; i < 80; i++) {
      if (await check()) return;
      await page.waitForTimeout(100);
    }
    throw new Error("Plugin state mismatch: " + check);
  };
  const install = () => button(/^(确认安装|Install)$/).click();
  const cancel = () => button(/^(取消|Cancel)$/).click();
  const pkg = { id: "titles", name: "Title filter", version: 1, selector: "h2", permissions: ["read","panel"],
    script: "return {lines: rows.map(t=>'• '+t)};", sites: [site] };
  const inspect = async data => {
    await dialog().locator("textarea").fill(JSON.stringify(data));
    await button(/^(核对变更|Review changes)$/).click();
  };
  const enter = () => button(/^(导入或更新插件|Import or update plugin)$/).click();
  try {
    await open(site);
    await until(async () => (await view(site))?.visible === false);
    await enter();
    await inspect({});
    await dialog().getByRole("alert").waitFor();
    await inspect(pkg);
    await cancel();
    await cancel();
    assert.equal(await dialog().getByRole("switch").count(), 0);
    await enter();
    await inspect({ ...pkg, script: "invalid !;" });
    await install();
    await dialog().getByRole("alert").waitFor();
    await cancel();
    await inspect(pkg);
    await install();
    const toggle = () => dialog().getByRole("switch", { name: pkg.name });
    await toggle().waitFor();
    await escape();
    await until(async () => (await view(site))?.visible);
    assert.equal(await toolbar().evaluate(el => document.activeElement === el), true);
    assert.deepEqual((await view(site)).output, ["• Alpha\n• Bravo"]);
    await toolbar().click();
    const update = { ...pkg, version: 2, sites: [site, "https://example.org"],
      permissions: [...pkg.permissions, "storage"], script: "return {lines:rows.slice(0,1)};" };
    await enter();
    await inspect(update);
    await dialog().getByText("+ https://example.org").waitFor();
    await shot("review");
    await cancel();
    await cancel();
    assert.deepEqual((await view(site)).output, ["• Alpha\n• Bravo"]);
    await enter();
    await inspect(update);
    await button(/^(确认更新|Update)$/).click();
    await toggle().waitFor();
    assert.deepEqual((await view(site)).output, ["Alpha"]);
    await dialog().locator("summary").first().click();
    await button(/^(回退|Roll back) v1$/).click();
    await button(/^(回退|Roll back)$/).click();
    await toggle().waitFor();
    assert.deepEqual((await view(site)).output, ["• Alpha\n• Bravo"]);
    await toggle().click();
    await until(async () => !(await view(site)).output.length);
    await toggle().click();
    await until(async () => (await view(site)).output.length);
    await escape();
    await button(/交还 AI|give to AI/).click();
    await toolbar().click();
    await dialog().getByText(/请先接回浏览器控制权|Take back browser control first/).waitFor();
    assert.equal(await dialog().getByRole("switch").count(), 0);
    await escape();
    await button(/AI 接管|AI control/).click();
    console.log("PASS cancel, invalid input, retry, expanded permissions, rollback, toggle, focus, occlusion, takeover");
    ({ page, electronApp } = await restart());
    await page.goto(new URL("/#/chat", page.url()).href);
    await open(site);
    await dialog().getByText(/本站运行中|Running here/).waitFor();
    await dialog().locator("summary").first().click();
    await button(/^(撤销授权|Revoke)$/).click();
    await button(/^(撤销授权|Revoke)$/).click();
    await dialog().getByText(/本站未授权|Not allowed here/).waitFor();
    assert.deepEqual((await view(site)).output, []);
    if (!await button(/^(允许在本站运行|Allow on this site)$/).isVisible()) await dialog().locator("summary").first().click();
    await button(/^(允许在本站运行|Allow on this site)$/).click();
    await button(/^(允许在本站运行|Allow on this site)$/).click();
    await until(async () => (await view(site)).output.length);
    if (!await button(/^(移除插件|Remove plugin)$/).isVisible()) await dialog().locator("summary").first().click();
    await button(/^(移除插件|Remove plugin)$/).click();
    await button(/^(移除插件|Remove plugin)$/).click();
    await toggle().waitFor({ state: "hidden" });
    assert.deepEqual((await view(site)).output, []);
    await escape();
    console.log("PASS restart, revoke, regrant, remove");
    if (process.argv.includes("--public-outline")) {
      const origin = "https://github.com";
      await open(origin + "/facebook/react/issues");
      await button(/^(添加|Add)$/).click();
      await install();
      await dialog().getByRole("switch").waitFor();
      await until(async () => (await view(origin))?.output[0]?.length > 0);
      await button(/^(打开面板|Open panel)$/).waitFor();
      await shot("managed");
      await button(/^(打开面板|Open panel)$/).click();
      await until(async () => (await view(origin))?.visible);
      const capture = await electronApp.evaluate(async ({ webContents }, origin) => {
        const wc = webContents.getAllWebContents().find(w => w.getURL().startsWith(origin));
        const expanded = await wc.executeJavaScriptInIsolatedWorld(1002, [{
          code: "globalThis.miraPanels.get('mira-outline').output.parentElement.open"
        }], false);
        if (!expanded) throw new Error("Toolbar did not open the outline");
        await new Promise(resolve => setTimeout(resolve, 500));
        return (await wc.capturePage()).toPNG().toString("base64");
      }, origin);
      fs.writeFileSync(path.join(folder, "outline.png"), Buffer.from(capture, "base64"));
      const typed = await electronApp.evaluate(async ({ webContents }, origin) => {
        const wc = webContents.getAllWebContents().find(w => w.getURL().startsWith(origin));
        const inspect = expr => wc.executeJavaScriptInIsolatedWorld(1002, [{
          code: "((input) => " + expr + ")(globalThis.miraPanels.get('mira-outline').input)"
        }], false);
        const point = await inspect("({ x: Math.round(input.getBoundingClientRect().left + 10), y: Math.round(input.getBoundingClientRect().top + 8) })");
        for (const type of ["mouseDown", "mouseUp"]) wc.sendInputEvent({ ...point, type, button: "left", clickCount: 1 });
        const states = [];
        for (const keyCode of "bug") {
          await new Promise(resolve => setTimeout(resolve, 150));
          if (!await inspect("input.matches(':focus') && document.hasFocus()")) break;
          for (const type of ["keyDown", "char", "keyUp"]) wc.sendInputEvent({ type, keyCode });
          await new Promise(resolve => setTimeout(resolve, 850));
          states.push(await inspect("input.value"));
        }
        return states;
      }, origin);
      assert.deepEqual(typed, ["b", "bu", "bug"]);
      await toolbar().click();
      await dialog().getByRole("switch").click();
      await until(async () => !(await view(origin)).output.length);
      await escape();
      console.log("PASS GitHub outline, stop");
    }
  } catch (error) {
    console.log("UI state", (await page.locator("body").innerText()).slice(-450));
    throw error;
  } finally { fixture.close(); }
}
