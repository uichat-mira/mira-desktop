"use strict";
const assert=require("node:assert/strict");
const {app,BrowserWindow,WebContentsView,View,session}=require("electron");
const {createDesktopBrowserHost}=require("./browser-host.cjs");
const {createServer}=require("node:http");
const {randomUUID}=require("node:crypto");
const userData=process.env.MIRA_BROWSER_SMOKE_USER_DATA;
assert.ok(userData,"Isolated browser smoke userData required");
app.setPath("userData",userData);
app.commandLine.appendSwitch("site-per-process");
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const title="Mira C02 isolated native input";
let server,host,win;
async function run(){
  try {
    server=createServer((req,res)=>{
      res.setHeader("Content-Type","text/html");
      if(req.url==="/same"||req.url==="/cross"){
        const label=req.url==="/same"?"Same":"Cross";
        res.end('<button style="position:absolute;left:20px;top:20px;width:120px;height:40px" onclick="document.body.dataset.clicked=String(event.isTrusted)">'+label+' button</button><label for="q">'+label+' query</label><input id="q" style="position:absolute;left:20px;top:90px" value="old" oninput="document.body.dataset.input=String(event.isTrusted)"><p id="result"></p><script>document.querySelector("#q").addEventListener("input",e=>document.querySelector("#result").textContent=e.isTrusted+":"+e.target.value);document.querySelector("button").addEventListener("click",e=>document.querySelector("#result").textContent="clicked "+e.isTrusted)</script>');
        return;
      }
      res.end('<title>C02 fixture</title><body style="margin:0;height:2000px"><button id="normal" style="position:absolute;left:30px;top:30px;width:150px;height:50px" onclick="window.clicks++">Normal button</button><button id="covered" style="position:absolute;left:30px;top:110px;width:150px;height:50px" onclick="window.coveredClicks++">Covered button</button><div style="position:absolute;left:20px;top:100px;width:180px;height:80px;background:red;z-index:1">Overlay</div><label style="position:absolute;top:190px" for="pw">Password fixture</label><input id="pw" type="password" style="position:absolute;left:150px;top:190px" value="private"><div id="shadow" style="position:absolute;left:30px;top:240px"></div><iframe style="position:absolute;left:300px;top:200px;width:300px;height:200px" src="/same"></iframe><iframe id="cross" style="position:absolute;left:650px;top:200px;width:300px;height:200px" src="http://localhost:'+server.address().port+'/cross"></iframe><div id="coverFrame" style="display:none;position:absolute;left:650px;top:200px;width:310px;height:210px;background:red;z-index:10">Frame cover</div><script>window.clicks=0;window.coveredClicks=0;window.events=[];document.addEventListener("click",e=>events.push([e.target.id,e.isTrusted]));const root=document.querySelector("#shadow").attachShadow({mode:"open"});root.innerHTML="<button>Shadow button</button>";root.querySelector("button").onclick=e=>document.body.dataset.shadow=String(e.isTrusted);</script></body>');
    });
    await new Promise(r=>server.listen(0,"127.0.0.1",r));
    win=new BrowserWindow({title,show:false,frame:false,focusable:false,width:1024,height:768});
    host=createDesktopBrowserHost({WebContentsView,View,session});
    const {lease}=host.acquire(randomUUID());
    host.prepareBackground(lease,win.contentView);
    const view=host.resolveView(lease),wc=view.webContents;
    await wc.loadURL("http://127.0.0.1:"+server.address().port);
    const addonPath=process.env.MIRA_BROWSER_TEST_APPKIT_ADDON;
    const appkit=addonPath?require(addonPath):null;
    const count=()=>wc.executeJavaScript("clicks");
    const ref=async name=>{
      const snapshot=await host.observe(lease,"snapshot");
      assert.ok(snapshot.elements,JSON.stringify(snapshot));
      const entry=snapshot.elements.find(e=>e.name===name);
      assert.ok(entry,name+" "+JSON.stringify(snapshot.elements));
      return entry.ref;
    };
    const act=async(name,kind="click",value)=>{
      const result=await host.interact(lease,{kind,ref:await ref(name),...(kind==="fill"?{value}:{})});
      console.log(name,kind,JSON.stringify(result));
      return result;
    };
    host.present(lease,{x:0,y:0,width:1024,height:768},win.contentView);
    // Foreground coverage requires a presented window even without the
    // optional AppKit event injector. Wait for actual renderer frames.
    win.showInactive();
    assert.equal(win.isVisible(),true);
    let frameTimer;
    try {
      await Promise.race([
        wc.executeJavaScript("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))"),
        new Promise((_,reject)=>{frameTimer=setTimeout(()=>reject(new Error("Presented View has not rendered")),3000);}),
      ]);
    } finally {clearTimeout(frameTimer);}
    if(appkit){
      const hit=appkit.dispatch(title,50,50);
      await wait(150);
      assert.equal(await count(),1,"AppKit baseline hit "+hit);
    }
    await host.setControl(lease,"ai");
    assert.equal(win.contentView.children.length,2); // browser and native shield
    if(appkit){appkit.dispatch(title,50,50);await wait(100);assert.equal(await count(),1);}
    const before=await count();
    assert.equal((await act("Normal button")).outcome,"dispatched");
    assert.equal(await count(),before+1);
    if(appkit){appkit.dispatch(title,50,50);await wait(100);assert.equal(await count(),before+1);}
    assert.equal(await win.isFocused(),false);
    assert.equal((await act("Covered button")).reason,"element_not_hittable");
    assert.equal(await wc.executeJavaScript("coveredClicks"),0);
    assert.equal((await act("Password fixture","fill","no")).reason,"unsupported_element");
    assert.equal(await wc.executeJavaScript("document.querySelector('#pw').value"),"private");
    host.hide(lease);
    assert.equal(view.getVisible(),false);
    assert.equal((await act("Shadow button")).outcome,"dispatched");
    assert.equal(await wc.executeJavaScript("document.body.dataset.shadow"),"true");
    for(const label of ["Same","Cross"]){
      assert.equal((await act(label+" query","fill","fresh")).outcome,"dispatched");
      assert.match((await host.observe(lease,"snapshot")).text,/true:fresh/);
      assert.equal((await act(label+" button")).outcome,"dispatched");
      assert.match((await host.observe(lease,"snapshot")).text,/clicked true/);
    }
    await wc.executeJavaScript("document.querySelector('#coverFrame').style.display='block'");
    assert.equal((await act("Cross button")).reason,"element_not_hittable");
    await wc.executeJavaScript("document.querySelector('#coverFrame').style.display='none'");
    const obsolete=await ref("Normal button");
    await wc.executeJavaScript("document.querySelector('#normal').replaceWith(document.querySelector('#normal').cloneNode(true))");
    const stale=await host.interact(lease,{kind:"click",ref:obsolete});
    assert.equal(stale.reason,"stale_snapshot",JSON.stringify(stale));
    host.present(lease,{x:0,y:0,width:1024,height:768},win.contentView);
    const old=await ref("Normal button");
    await host.setControl(lease,"human");
    assert.equal(win.contentView.children.length,1);
    await assert.rejects(host.observe(lease,"snapshot"),/human control/);
    await host.setControl(lease,"ai");
    assert.equal((await host.interact(lease,{kind:"click",ref:old})).reason,"stale_snapshot");
    // Real CDP mouse press is dispatched first; delay only its acknowledgement
    // to exercise the existing in-flight drain contract.
    const refForDrain=await ref("Normal button");
    const d=wc.debugger,send=d.sendCommand.bind(d);
    let pressed,release;
    const pressedSignal=new Promise(r=>{pressed=r;});
    const releaseSignal=new Promise(r=>{release=r;});
    d.sendCommand=async(method,params,sessionId)=>{
      const result=await send(method,params,sessionId);
      if(method==="Input.dispatchMouseEvent"&&params.type==="mousePressed"){pressed();await releaseSignal;}
      return result;
    };
    const inflight=host.interact(lease,{kind:"click",ref:refForDrain});
    await Promise.race([pressedSignal,inflight.then(result=>{throw new Error("Press not reached: "+JSON.stringify(result));})]);
    const handoff=host.setControl(lease,"human");
    assert.equal(host.getState(lease).control,"handoff");
    assert.equal(win.contentView.children.length,2);
    assert.equal((await host.interact(lease,{kind:"click",ref:refForDrain})).reason,"human_control");
    release();
    await inflight;
    assert.equal(await handoff,true);
    d.sendCommand=send;
    assert.equal(host.getState(lease).control,"human");
    assert.equal(win.contentView.children.length,1);
    assert.equal(wc.debugger.isAttached(),false);
    console.log("Native C02 production BrowserHost interaction and handoff passed");
  } finally {host?.dispose();win?.destroy();server?.closeAllConnections();server?.close();}
}
app.whenReady().then(run).then(()=>app.exit(0)).catch(error=>{console.error(error);app.exit(1)});

