"use strict";

const assert = require("node:assert/strict");
const { app, BrowserWindow, WebContentsView, View, session } = require("electron");
const { createDesktopBrowserHost } = require("./browser-host.cjs");
const { MIRA_BROWSER_SMOKE_USER_DATA:userData,MIRA_BROWSER_SMOKE_URL:url,MIRA_BROWSER_SMOKE_PHASE:phase }=process.env;
if (!userData||!url||!["login-seed","login-verify"].includes(phase)) throw new Error("Isolated authentication smoke configuration required");
app.setPath("userData",userData);
const A="10000000-0000-4000-8000-000000000011";
const B="10000000-0000-4000-8000-000000000012";
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(){
  const win=new BrowserWindow({show:false,width:1024,height:768});
  const host=createDesktopBrowserHost({WebContentsView, View,session});
  const loginUrl=new URL("/session-check",url).href;
  const open=async owner=>{
    const {lease}=host.acquire(owner);
    await host.setControl(lease,"ai");
    host.prepareBackground(lease,win.contentView);
    const view=host.resolveView(lease);
    const result=await host.interact(lease,{kind:"navigate",url:loginUrl});
    assert.equal(result.outcome,"dispatched",JSON.stringify(result));
    assert.equal(view.getVisible(),false);
    return {lease,view};
  };
  const snapshot=async lease=>{
    const deadline=Date.now()+5000;
    while(host.getState(lease).loading&&Date.now()<deadline)await delay(50);
    return host.observe(lease,"snapshot");
  };
  try {
    const a=await open(A);
    const initial=await snapshot(a.lease);
    assert.equal(initial.viewport.width,1024);
    assert.equal(initial.viewport.height,768);
    if(phase==="login-seed"){
      assert.match(initial.text,/Not authenticated/);
      const ref=initial.elements.find(e=>e.name==="Start disposable test session")?.ref;
      assert.ok(ref,"login link must come from snapshot");
      // Native click acknowledgement is not a navigation completion receipt.
      // Subscribe before dispatch; the expected real HTTP redirect must occur.
      const wc=a.view.webContents;
      let timer, listener;
      const navigated=new Promise((resolve,reject)=>{
        listener=()=>{clearTimeout(timer);wc.removeListener("did-finish-load",listener);resolve();};
        timer=setTimeout(()=>{wc.removeListener("did-finish-load",listener);reject(new Error("Login link did not complete navigation"));},5000);
        wc.on("did-finish-load",listener);
      });
      try {
        const [result]=await Promise.all([host.interact(a.lease,{kind:"click",ref}),navigated]);
        assert.equal(result.outcome,"dispatched",JSON.stringify(result));
      } finally {clearTimeout(timer);wc.removeListener("did-finish-load",listener);}
      assert.match((await snapshot(a.lease)).text,/Authenticated test session/);
      await a.view.webContents.session.cookies.flushStore();
      a.view.webContents.session.flushStorageData();
      const another=await open(A);
      assert.match((await snapshot(another.lease)).text,/Authenticated test session/);
      host.release(another.lease);
      host.release(a.lease);
    }else{
      assert.match(initial.text,/Authenticated test session/);
    }
    const b=await open(B);
    assert.match((await snapshot(b.lease)).text,/Not authenticated/);
    assert.equal(b.view.getVisible(),false);
    if(phase==="login-verify"){
      assert.throws(()=>host.getState(a.lease),/Invalid browser lease/);
      const restored=await open(A);
      assert.match((await snapshot(restored.lease)).text,/Authenticated test session/);
    }
    console.log("Real HTTP session + hidden native browser "+phase+" passed");
  }finally{host.dispose();win.destroy();}
}
app.whenReady().then(run).then(()=>app.quit()).catch(error=>{console.error(error);app.exit(1)});
