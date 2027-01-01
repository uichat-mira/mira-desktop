import assert from "node:assert/strict";
import http from "node:http";

export async function smokeBrowserSettings(electronApp,page) {
  const fixture=http.createServer((_req,res)=>{
    res.writeHead(200,{"content-type":"text/html","set-cookie":"p54_fixture=retained; Path=/; SameSite=Lax","cache-control":"no-store"});
    res.end("<title>P54 Settings Fixture</title><script>localStorage.setItem('p54','retained')</script>");
  });
  await new Promise((resolve,reject)=>{fixture.once("error",reject);fixture.listen(0,"127.0.0.1",resolve);});
  try {
    const origin="http://127.0.0.1:"+fixture.address().port;
    await page.getByRole("button",{name:/^(显示辅助工作区|隐藏辅助工作区|Show auxiliary workspace|Hide auxiliary workspace)$/}).waitFor();
    const route=page.url();
    const chatHash=new URL(route).hash;
    const token=await page.evaluate(()=>JSON.parse(localStorage.getItem("rag-demo-auth-session")).token);
    await page.evaluate(()=>location.hash="/settings/browser");
    await page.getByText(/^(触界浏览器|Chujie Browser)$/).first().waitFor();
    await page.getByRole("combobox",{name:/代理方式|Proxy mode/}).click();
    await page.getByRole("option",{name:/^(直接连接|Direct)$/}).click();
    await page.getByRole("button",{name:/^(保存|Save)$/}).click();
    await page.getByText(/^(浏览器代理已保存并生效。|Browser proxy saved and applied.)$/).waitFor();
    const state=await page.evaluate(token=>window.desktopBrowser.readSettings(token),token);
    assert.deepEqual(state.proxy,{mode:"direct"});
    await page.reload();
    await page.getByRole("combobox",{name:/代理方式|Proxy mode/}).waitFor();
    await page.getByRole("combobox",{name:/代理方式|Proxy mode/}).getByText(/^(直接连接|Direct)$/).waitFor();
    await page.evaluate(hash=>location.hash=hash,chatHash);
    const openButton=page.getByRole("button",{name:/^(显示辅助工作区|Show auxiliary workspace)$/});
    await page.getByRole("button",{name:/^(显示辅助工作区|隐藏辅助工作区|Show auxiliary workspace|Hide auxiliary workspace)$/}).waitFor();
    if(await openButton.isVisible())await openButton.click();
    console.log("P54 returning to chat",page.url());
    await page.getByRole("button",{name:/^(打开 浏览器|Open Browser)$/}).click();
    const address=page.getByRole("textbox",{name:/^(网址|Address)$/});
    await address.fill(origin+"/");await address.press("Enter");
    await page.getByRole("tab",{name:"P54 Settings Fixture"}).waitFor();
    const nativeId=await electronApp.evaluate(({webContents},origin)=>webContents.getAllWebContents().find(w=>w.getURL()===origin+"/")?.id,origin);
    assert.ok(nativeId);
    const native=await electronApp.evaluate(async({webContents},arg)=>{
      const w=webContents.fromId(arg.id);
      return {proxy:await w.session.resolveProxy("https://example.com"),cookies:(await w.session.cookies.get({url:arg.origin})).map(c=>c.name)};
    },{id:nativeId,origin});
    assert.equal(native.proxy,"DIRECT");assert.ok(native.cookies.includes("p54_fixture"));
    await page.getByRole("link",{name:/^(浏览器|Browser)$/}).click();
    await page.waitForURL(url=>url.hash.includes("/settings/browser"));
    await page.getByRole("button",{name:/^(清除|Clear)$/}).click();
    await page.getByText(/^(浏览器缓存已清除。|Browser cache cleared.)$/).waitFor();
    assert.equal(await electronApp.evaluate(async({webContents},arg)=>{
      const w=webContents.fromId(arg.id);
      return (await w.session.cookies.get({url:arg.origin})).some(c=>c.name==="p54_fixture");
    },{id:nativeId,origin}),true);
    await assert.rejects(page.evaluate(token=>window.desktopBrowser.updateProxy(token,{mode:"system"}),token),/Close all browser tabs/);
    await page.evaluate(hash=>location.hash=hash,chatHash);
    await page.getByRole("button",{name:/^(关闭 P54 Settings Fixture|Close P54 Settings Fixture)$/}).click();
    await page.evaluate(()=>location.hash="/settings/browser");
    await page.getByRole("combobox",{name:/代理方式|Proxy mode/}).click();
    await page.getByRole("option",{name:/^(跟随系统|System)$/}).click();
    await page.getByRole("button",{name:/^(保存|Save)$/}).click();
    await page.getByText(/^(浏览器代理已保存并生效。|Browser proxy saved and applied.)$/).waitFor();
    console.log("P54 REAL SETTINGS PASS: route/gear, persistence, actual session proxy, cache preserves cookies, live-tab gate");
    await page.evaluate(hash=>location.hash=hash,chatHash);
  }finally{fixture.closeAllConnections?.();await new Promise(resolve=>fixture.close(resolve));}
}
