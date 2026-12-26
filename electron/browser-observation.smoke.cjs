"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { app, BrowserWindow, WebContentsView, View, session, ipcMain } = require("electron");
const { createDesktopBrowserHost } = require("./browser-host.cjs");
const { attachBrowserObservationIpc } = require("./browser-observation-ipc.cjs");
const { MIRA_BROWSER_SMOKE_USER_DATA: userData, MIRA_BROWSER_SMOKE_URL: url, MIRA_BROWSER_SMOKE_NODE_PATH: node } = process.env;
if (!userData || !url || !node) throw new Error("Isolated smoke configuration required");
app.setPath("userData", userData);
app.commandLine.appendSwitch("disable-gpu");
async function run() {
  const server = path.join(__dirname,"..","server");
  const win = new BrowserWindow({show:false,width:900,height:700,webPreferences:{sandbox:false,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,"preload.cjs")}});
  const host = createDesktopBrowserHost({WebContentsView, View,session});
  const vision=process.env.MIRA_BROWSER_SMOKE_PHASE==="durable-vision";
  const durable=vision||process.env.MIRA_BROWSER_SMOKE_PHASE==="durable";
  const child = spawn(node,[path.join(server,"node_modules","tsx","dist","cli.mjs"),durable?"src/test-support/chujie-durable.smoke.ts":"src/test-support/chujie-observation.smoke.ts"],{
    cwd:server, stdio:["ignore","inherit","inherit","ipc"],
    env:{...process.env,NODE_ENV:"test",DATABASE_URL:"file:"+path.join(userData,durable?"durable-fixture.sqlite":process.env.MIRA_BROWSER_SMOKE_PHASE === "interact" ? "interact-fixture.sqlite" : "observe-fixture.sqlite"),JWT_SECRET:"isolated-observation-smoke-secret",SEED_ADMIN_USERNAME:"smoke-admin",SEED_ADMIN_PASSWORD:"isolated-fixture-password",UI_CHAT_ATTACHMENTS_DIR:path.join(userData,"attachments"),UI_CHAT_CLOUD_IPC_CHILD:"1"},
  });
  const observe = host.observe;
  host.observe = async (...args) => {
    try { return await observe(...args); }
    catch (error) { console.error("Native Observe smoke diagnostic:",args[1],error); throw error; }
  };
  const bridge = attachBrowserObservationIpc({child,ipcMain,host,getMainWindow:()=>win});
  const exit = new Promise((resolve,reject)=>{
    child.once("error",reject); child.once("exit",(code,signal)=>code===0?resolve():reject(new Error("Observation child exited: "+(code??signal))));
  });
  try {
    const ready = new Promise(resolve=>child.once("message",resolve));
    const fixture = await Promise.race([ready,exit.then(()=>{throw new Error("Child exited before setup");})]);
    assert.equal(fixture.type,"smoke-ready");
    await win.loadURL("data:text/html,<title>Workbench fixture</title>");
    const {lease} = host.acquire(fixture.profileId);
    const view=host.resolveView(lease);
    const loaded=new Promise(resolve=>view.webContents.once("did-finish-load",resolve));
    host.navigate(lease,url); await loaded;
    await host.setControl(lease,"ai");
    assert.equal(host.present(lease,{x:320,y:72,width:540,height:560},win.contentView),true);
    win.showInactive(); await new Promise(resolve=>setTimeout(resolve,300));
    host.hide(lease);
    const projection={activeTabId:"fixture-target",tabs:[{id:"fixture-target",title:"Profile fixture",url,status:"live",lease}]};
    if (process.env.MIRA_BROWSER_SMOKE_PHASE === "interact") {
      const other=host.acquire(fixture.profileId);
      const otherView=host.resolveView(other.lease);
      const otherLoaded=new Promise(resolve=>otherView.webContents.once("did-finish-load",resolve));
      host.navigate(other.lease,url); await otherLoaded;
      await host.setControl(other.lease,"ai");
      host.present(other.lease,{x:320,y:72,width:540,height:560},win.contentView);
      host.hide(other.lease);
      projection.tabs.push({id:"fixture-other",title:"Profile fixture",url,status:"live",lease:other.lease});
    }
    await win.webContents.executeJavaScript("window.desktopBrowser.onObservationQuery(request => request.threadId === "+JSON.stringify(fixture.threadId)+" && request.profileId === "+JSON.stringify(fixture.profileId)+" ? "+JSON.stringify(projection)+" : null); true");
    child.send({type:"smoke-go"});
    await exit;
    assert.equal(view.getVisible(),false);
    if(vision){
      assert.ok(!(await view.webContents.executeJavaScript("document.body.innerText")).includes(process.env.MIRA_BROWSER_SMOKE_MARKER));
      console.log("Canvas-only browser receipt verified independently of DOM text");
    }else if(durable){
      assert.equal(await view.webContents.executeJavaScript("document.querySelector('#result').textContent"),"Applied: "+process.env.MIRA_BROWSER_SMOKE_MARKER);
      console.log("Independent native DOM verification passed");
    }
    console.log("Real Electron preload / owned Node child IPC / Harness observation smoke passed (hidden view)");
  } finally {bridge.dispose(); if(child.exitCode===null) child.kill(); host.dispose(); win.destroy();}
}
app.whenReady().then(run).then(()=>app.quit()).catch(error=>{console.error(error);app.exit(1);});
