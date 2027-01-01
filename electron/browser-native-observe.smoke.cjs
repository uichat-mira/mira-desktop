"use strict";

// C01 production BrowserHost vertical slice. No model, no real profile.
const {app,BrowserWindow,WebContentsView, View,session,nativeImage}=require('electron');
const {createDesktopBrowserHost}=require('./browser-host.cjs');
const {createServer}=require('node:http');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const userData=process.env.MIRA_BROWSER_SMOKE_USER_DATA;
assert.ok(userData,'Isolated native observation smoke userData required');
app.setPath('userData',userData);
app.commandLine.appendSwitch('site-per-process');
let host,win,server;
app.whenReady().then(async()=>{try{
 server=createServer((req,res)=>{res.setHeader('Content-Type','text/html');if(req.url==='/slow'){setTimeout(()=>{if(!res.destroyed){res.setHeader('Content-Type','image/png');res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0yQAAAAASUVORK5CYII=','base64'))}},7000);return}
 if(req.url==='/slow-document'){setTimeout(()=>{if(!res.destroyed)res.end('<title>Slow main document</title><h1>Slow main document receipt</h1>')},6200);return;}
 if(req.url==='/fast'){res.end('<title>Superseding navigation</title><h1>New navigation receipt</h1>');return;}
 if(req.url==='/frame'){res.end('<h2>Same frame receipt</h2>');return}
 if(req.url==='/cross'){res.end('<h2>Cross site receipt</h2>');return}
 res.end('<title>Native C01</title><body style="background:#c02040;color:white"><h1>Early content receipt</h1><input value="private-input-fixture"><textarea>private-textarea-fixture</textarea><input type="password" value="private-password-fixture"><div contenteditable="true">private-editable-fixture</div><div hidden>private-hidden-fixture</div><div id="shadow"></div><script>document.querySelector("#shadow").attachShadow({mode:"open"}).innerHTML="<button>Shadow receipt</button>"</script><iframe src="/frame"></iframe><iframe src="http://localhost:'+server.address().port+'/cross"></iframe><img src="/slow" width="1" height="1"></body>')});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 win=new BrowserWindow({show:false,width:1024,height:768});host=createDesktopBrowserHost({WebContentsView, View,session});const {lease}=host.acquire(randomUUID());host.prepareBackground(lease,win.contentView);await host.setControl(lease,'ai');const view=host.resolveView(lease),wc=view.webContents;const start=Date.now();
 const nav=await host.interact(lease,{kind:'navigate',url:'http://127.0.0.1:'+server.address().port});console.log('navigate',Date.now()-start,JSON.stringify(nav));assert.equal(nav.outcome,'dispatched');assert.equal(nav.loading,true);
 // Main document readiness is independent of pending iframe navigation.
 const early=await host.observe(lease,'snapshot');
 console.log('early snapshot',Date.now()-start,JSON.stringify(early));
 assert.equal(early.outcome,undefined);
 assert.ok(early.text.includes('Early content receipt'));
 assert.doesNotMatch(early.text,/private-/);
 assert.equal(wc.debugger.isAttached(),false);
 assert.equal(wc.isLoading(),true);
 // Test-only bounded polling: the cross-process child may commit after the
 // top-level DOM is ready. Verify actual child content without waiting for full load.
 let snapshot=early;
 const deadline=Date.now()+3000;
 while ((!snapshot.text?.includes('Cross site receipt') || !snapshot.text?.includes('Same frame receipt')) && Date.now()<deadline) {
   await new Promise(r=>setTimeout(r,75));
   snapshot=await host.observe(lease,'snapshot');
 }
 console.log('frames snapshot',Date.now()-start,JSON.stringify(snapshot));
 assert.equal(snapshot.outcome,undefined);
 for(const term of ['Early content receipt','Shadow receipt','Same frame receipt','Cross site receipt']) assert.ok(snapshot.text.includes(term),term);
 assert.doesNotMatch(snapshot.text,/private-/);
 assert.equal(snapshot.frameCount,3);
 assert.equal(wc.debugger.isAttached(),false);
 assert.equal(wc.isLoading(),true);
 const shot=await host.observe(lease,'screenshot');console.log('screenshot',Date.now()-start,JSON.stringify({...shot,screenshot:shot.screenshot?{...shot.screenshot,data:shot.screenshot.data.length}:undefined}));assert.equal(shot.outcome,undefined);assert.ok(shot.screenshot.data.length>1000);const image=nativeImage.createFromBuffer(Buffer.from(shot.screenshot.data,'base64'));const {width,height}=image.getSize();const pixels=image.toBitmap(),offset=(Math.floor(height*.9)*width+Math.floor(width*.9))*4;console.log('pixel',Array.from(pixels.subarray(offset,offset+4)));assert.ok(pixels[offset+2]>120&&pixels[offset+1]<100);assert.equal(view.getVisible(),false);assert.equal(win.isFocused(),false);assert.equal(wc.debugger.isAttached(),false);
 if(wc.isLoading())await new Promise(r=>wc.once('did-finish-load',r));console.log('full load',Date.now()-start);
 // A second explicit navigation should not wait for the old resource.
 const old=await host.interact(lease,{kind:'navigate',url:'http://127.0.0.1:'+server.address().port+'/?slow=2'});
 assert.equal(old.outcome,'dispatched');
 assert.equal(old.loading,true);
 const supersedingStart=Date.now();
 const next=await host.interact(lease,{kind:'navigate',url:'http://127.0.0.1:'+server.address().port+'/fast'});
 assert.equal(next.outcome,'dispatched',JSON.stringify(next));
 assert.match((await host.observe(lease,'snapshot')).text,/New navigation receipt/);
 console.log('superseding navigation',Date.now()-supersedingStart,JSON.stringify(next));
 const slowDocumentStart=Date.now();
 const slowDocument=await host.interact(lease,{kind:'navigate',url:'http://127.0.0.1:'+server.address().port+'/slow-document'});
 console.log('slow main document dispatch',Date.now()-slowDocumentStart,JSON.stringify(slowDocument));
 assert.equal(slowDocument.outcome,'dispatched');
 assert.equal(slowDocument.loading,true);
 assert.equal(slowDocument.documentReady,false);
 assert.match(slowDocument.requestedUrl,/slow-document$/);
 if(wc.isLoading())await new Promise(r=>wc.once('did-finish-load',r));
 assert.match((await host.observe(lease,'snapshot')).text,/Slow main document receipt/);
 const interrupted=host.observe(lease,'snapshot');
 const rejected=assert.rejects(interrupted,/target changed|human control/);
 assert.equal(wc.debugger.isAttached(),true);
 assert.equal(await host.setControl(lease,'human'),true);
 await rejected;
 assert.equal(wc.debugger.isAttached(),false);
 await assert.rejects(host.observe(lease,'snapshot'),/human control/);
 await host.setControl(lease,'ai');wc.debugger.attach('1.3');const foreign=await host.observe(lease,'snapshot');console.log('external debugger',JSON.stringify(foreign));assert.equal(foreign.reason,'native_observation_failed');assert.equal(wc.debugger.isAttached(),true);wc.debugger.detach();
 console.log('C01 runtime PASS');
 }finally{host?.dispose();win?.destroy();server?.closeAllConnections();server?.close();app.quit()}}).catch(e=>{console.error(e);app.exit(1)});

