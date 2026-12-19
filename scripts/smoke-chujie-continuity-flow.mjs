import assert from "node:assert/strict";
import http from "node:http";
import {randomUUID} from "node:crypto";

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(label,fn,timeout=20000){
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){const result=await fn();if(result)return result;await pause(100)}
  throw new Error("Timed out: "+label);
}

// Only the model protocol is scripted. The Browser, Workbench, actual
// Chat/Agent runtime, owned Backend, IPC and user interaction are real.
export async function smokeChujieContinuity({electronApp,page,backendOrigin}){
  const marker="PAGE-"+randomUUID().slice(0,8).toUpperCase();
  const receipt="RECEIPT-"+randomUUID().slice(0,8).toUpperCase();
  let origin,phase=0,tabId,fixtureError,gateReached=false,releaseGate;
  const gate=new Promise(resolve=>{releaseGate=resolve});
  const site=http.createServer((req,res)=>{
    if(req.url==="/page"){
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
      res.end('<!doctype html><title>P52 continuity fixture</title><h1>'+marker+'</h1><button id="confirm">Confirm fixture</button><p id="status">Pending</p><script>window.fixtureMarker='+JSON.stringify(marker)+';document.querySelector("#confirm").onclick=()=>{document.querySelector("#status").textContent='+JSON.stringify(receipt)+'}</script>');return;
    }
    if(req.url==="/v1/models"){res.setHeader("Content-Type","application/json");res.end(JSON.stringify({object:"list",data:[{id:"continuity-fixture",object:"model"}]}));return}
    if(req.url!=="/v1/chat/completions"){res.writeHead(404);res.end();return}
    let raw="";
    req.on("data",chunk=>raw+=chunk);
    req.on("end",async()=>{
      try{
        const body=JSON.parse(raw);
        const messages=JSON.stringify(body.messages).replaceAll('\\"','"');
        let answer;
        const action=(toolId,args,reason)=>JSON.stringify({type:"use_tool",toolId,args,reason});
        if(!messages.includes("confirm the fixture and report the receipt")){
          answer=messages.includes("completionProof")&&messages.includes("use_tool") ? JSON.stringify({type:"answer",reason:"No tool required",completionProof:[{criterion:"Acknowledge initialization",evidenceRefs:[]}],unresolvedGaps:[]}) : "P52-READY";
        }else if(messages.includes("FINALIZATION PACKET:")){
          assert.ok(messages.includes(receipt),"Finalization must contain actual page receipt; phase="+phase+"; "+messages.slice(-3500));
          answer="Verified "+receipt;
        }else if(messages.includes("completionProof")&&messages.includes("use_tool")){
          if(phase===0){
            assert.ok(messages.includes("chujie_act"),"Native action must be disclosed with no existing Tab");
            answer=action("chujie_act",{tabId:"new",action:{kind:"navigate",url:origin+"/page"}},"Create a background tab");
          }else if(phase===1){
            tabId=messages.match(/"tabId"\s*:\s*"([a-f0-9-]{36})"/i)?.[1];
            assert.ok(tabId,"Created opaque target ID missing in tool evidence");
            answer=action("chujie_look",{mode:"snapshot",tabId},"Inspect newly created page");
          }else if(phase===2){
            assert.ok(messages.includes(marker),"Snapshot must contain actual marker");
            const ref=messages.match(/"ref"\s*:\s*"([a-f0-9-]{36}:\d+)"/i)?.[1];
            assert.ok(ref,"Scoped button ref missing");
            gateReached=true;
            await gate;
            if(fixtureError)throw fixtureError;
            answer=action("chujie_act",{tabId,action:{kind:"click",ref}},"Confirm after the user showed and hid the same tab");
          }else if(phase===3){
            answer=action("chujie_look",{mode:"snapshot",tabId},"Read the resulting page state");
          }else{
            assert.ok(messages.includes(receipt),"Actual receipt missing after click");
            answer=JSON.stringify({type:"answer",reason:"Page returned the receipt",completionProof:[{criterion:"Read verified receipt",evidenceRefs:["tool:3"]}],unresolvedGaps:[]});
          }
          console.log("Fixture planner phase",phase,"answer",answer);
          phase++;
        }else answer="Continuity fixture";
        const common={id:"chatcmpl-continuity",created:Math.floor(Date.now()/1000),model:"continuity-fixture"};
        if(body.stream){
          res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
          for(const [delta,finish_reason] of [[{role:"assistant",content:answer},null],[{},"stop"]])res.write("data: "+JSON.stringify({...common,object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n");
          res.end("data: [DONE]\n\n");
        }else{res.setHeader("Content-Type","application/json");res.end(JSON.stringify({...common,object:"chat.completion",choices:[{index:0,message:{role:"assistant",content:answer},finish_reason:"stop"}],usage:{prompt_tokens:20,completion_tokens:20,total_tokens:40}}))}
      }catch(e){fixtureError=e;res.writeHead(500);res.end("fixture assertion failed");}
    });
  });
  await new Promise((resolve,reject)=>{site.once("error",reject);site.listen(0,"127.0.0.1",resolve)});
  try{
    origin="http://127.0.0.1:"+site.address().port;
    // Credentials belong only to the isolated smoke instance.
    const token=await page.evaluate(()=>JSON.parse(localStorage.getItem("rag-demo-auth-session")).token);
    const headers={Authorization:"Bearer "+token,"Content-Type":"application/json"};
    const config=await fetch(backendOrigin+"/language-models/providers",{method:"POST",headers,body:JSON.stringify({name:"Local smoke fixture",endpoint:origin+"/v1",protocol:"openai-completions",apiKey:"fixture-only",models:[{id:"continuity-fixture",name:"continuity-fixture"}]})});
    assert.equal(config.status,200);
    const provider=(await config.json()).data;
    for(const role of ["main","utility"]){
      const bound=await fetch(backendOrigin+"/language-models/bindings/"+role,{method:"PUT",headers,body:JSON.stringify({binding:{providerId:provider.id,modelId:"continuity-fixture"}})});
      assert.equal(bound.status,200,await bound.text());
    }
    await page.evaluate(()=>window.dispatchEvent(new Event("role-model-config-changed")));
    await page.getByRole("button",{name:/新建对话|New conversation|New chat/i}).first().waitFor({timeout:30000});
    await page.getByRole("button",{name:/新建对话|New conversation|New chat/i}).first().click();
    const composer=page.locator("textarea").last();
    await composer.waitFor({timeout:20000});
    const agentOff=page.getByRole("button",{name:/Return to Agent|返回 Agent|切换到 Agent/});
    if(await agentOff.isVisible())await agentOff.click();
    await composer.fill("Initialize the isolated continuity test. Reply P52-READY.");
    await page.getByRole("button",{name:/^(Send|发送)$/}).click();
    const threadId=await until("UI-created test thread",async()=>{
      const payload=await (await fetch(backendOrigin+"/threads",{headers})).json();
      return payload.data?.[0]?.id;
    });
    await page.getByRole("button",{name:/^(Send|发送)$/}).waitFor({timeout:30000});
    console.log("Test Thread created through actual Chat UI",threadId);
    const hide=page.getByRole("button",{name:/^(隐藏辅助工作区|Hide auxiliary workspace)$/});
    const show=page.getByRole("button",{name:/^(显示辅助工作区|Show auxiliary workspace)$/});
    if(await hide.isVisible())await hide.click();
    await show.waitFor();
    const views=()=>electronApp.evaluate(({BrowserWindow},url)=>BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).filter(v=>v.webContents&&!v.webContents.isDestroyed()&&v.webContents.getURL()===url).map(v=>({id:v.webContents.id,visible:v.getVisible(),bounds:v.getBounds()})),origin+"/page");
    const state= id=>electronApp.evaluate(({webContents},id)=>webContents.fromId(id)?.executeJavaScript("[window.fixtureMarker,document.querySelector('#status').textContent]"),id);
    assert.deepEqual(await views(),[]);
    await page.locator("textarea").last().fill("Use chujie_act to open a new background Tab, inspect it with chujie_look, confirm the fixture and report the receipt. Keep the page in this Thread.");
    await page.getByRole("button",{name:/^(Send|发送)$/}).click();
    await until("actual snapshot reached planner gate",()=>{if(fixtureError)throw fixtureError;return gateReached},45000);
    const initial=await until("background native view",async()=>{const v=await views();return v.length===1&&v[0]});
    assert.equal(initial.visible,false);
    assert.ok(await show.isVisible());
    assert.deepEqual(await state(initial.id),[marker,"Pending"]);
    await show.click();
    await page.getByRole("tab",{name:"P52 continuity fixture"}).click();
    const visible=await until("user sees same native view",async()=>(await views()).find(v=>v.visible));
    assert.equal(visible.id,initial.id);
    assert.deepEqual(await state(initial.id),[marker,"Pending"]);
    console.log("User opened original Agent-created page",initial.id);
    await hide.click();
    const hidden=await until("user hides same view",async()=>(await views()).find(v=>!v.visible));
    assert.equal(hidden.id,initial.id);
    console.log("User hid original Agent-created page",hidden.id);
    releaseGate();
    const answer=await until("actual Agent completion",async()=>{
      if(fixtureError)throw fixtureError;
      const r=await fetch(backendOrigin+"/threads/"+threadId,{headers});
      const m=(await r.json()).data?.messages?.filter(m=>m.role==="assistant").at(-1);
      if(!m)return false;
      const meta=typeof m.metadata==="string"?JSON.parse(m.metadata||"{}"):m.metadata;
      const status=meta?.agent?.status;
      if(["failed","blocked","waiting_user","waiting_approval","cancelled"].includes(status))throw Error("Agent ended: "+status+" "+m.content);
      return status==="completed"&&m;
    },45000);
    assert.ok(answer.content.includes(receipt));assert.ok(phase>=5);
    assert.deepEqual(await state(initial.id),[marker,receipt]);
    assert.ok(await show.isVisible());
    // User can inspect the actual result without allocating a new view.
    await show.click();
    await page.getByRole("tab",{name:"P52 continuity fixture"}).click();
    assert.equal((await until("same completed page visible",async()=>(await views()).find(v=>v.visible))).id,initial.id);
    assert.deepEqual(await state(initial.id),[marker,receipt]);
    await hide.click();
    console.log("P5.2 CONTINUITY PASS",JSON.stringify({viewId:initial.id,receipt,plannerSteps:phase,actualModel:false}));
  }finally{releaseGate();site.closeAllConnections?.();await new Promise(resolve=>site.close(resolve))}
}
