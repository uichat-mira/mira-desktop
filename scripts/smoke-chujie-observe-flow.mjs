import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";

export async function smokeChujieObserve({electronApp,page,backendOrigin}) {
  const code = "CHUJIE-" + randomUUID().slice(0,12).toUpperCase();
  let observed = false, plannerCalls = 0;
  const site = http.createServer((req,res) => {
    if (req.url === "/page") {
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
      res.end("<!doctype html><title>P5.1 Observe fixture</title><h1>Delivery manifest</h1><p>Tracking code: "+code+"</p><p>Destination: Europa.</p><button>Confirm delivery</button>");
      return;
    }
    if (req.url === "/v1/models") {
      res.setHeader("Content-Type","application/json");
      res.end(JSON.stringify({object:"list",data:[{id:"observe-fixture",object:"model"}]})); return;
    }
    if(req.url !== "/v1/chat/completions"){res.writeHead(404);res.end();return;}
    let raw="";
    req.on("data",c=>raw+=c);
    req.on("end",()=>{
      const body=JSON.parse(raw);
      const messages=JSON.stringify(body.messages);
      const hasObservation=messages.includes(code);
      let answer;
      if(messages.includes("FINALIZATION PACKET:")){
        assert.ok(hasObservation,"final generation must receive page evidence");
        answer="Tracking code: "+messages.match(/CHUJIE-[A-F0-9-]+/)[0]+". Destination: Europa.";
      }else if(messages.includes("completionProof")&&messages.includes("use_tool")){
        plannerCalls++;
        if(hasObservation){
          observed=true;
          answer=JSON.stringify({type:"answer",reason:"The native snapshot contains the tracking code and destination.",completionProof:[{criterion:"Read the page tracking code and destination",evidenceRefs:["tool:0"]}],unresolvedGaps:[]});
        }else{
          assert.ok(messages.includes("chujie_look"),"native Observe must be exposed to the planner");
          answer=JSON.stringify({type:"use_tool",toolId:"chujie_look",args:{mode:"snapshot"},reason:"Read the current native page."});
        }
      }else{
        // Unrelated title/context generation is not the subject of this test.
        answer="Native Observe fixture";
      }
      const id="chatcmpl-fixture";
      const common={id,created:Math.floor(Date.now()/1000),model:"observe-fixture"};
      if(body.stream){
        res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
        for(const chunk of [
          {...common,object:"chat.completion.chunk",choices:[{index:0,delta:{role:"assistant",content:answer},finish_reason:null}]},
          {...common,object:"chat.completion.chunk",choices:[{index:0,delta:{},finish_reason:"stop"}]},
        ])res.write("data: "+JSON.stringify(chunk)+"\n\n");
        res.end("data: [DONE]\n\n");
      }else{
        res.setHeader("Content-Type","application/json");
        res.end(JSON.stringify({...common,object:"chat.completion",choices:[{index:0,message:{role:"assistant",content:answer},finish_reason:"stop"}],usage:{prompt_tokens:20,completion_tokens:20,total_tokens:40}}));
      }
    });
  });
  await new Promise((resolve,reject)=>{site.once("error",reject);site.listen(0,"127.0.0.1",resolve);});
  try {
    const origin="http://127.0.0.1:"+site.address().port;
    const token=await page.evaluate(()=>JSON.parse(localStorage.getItem("rag-demo-auth-session")).token);
    const headers={Authorization:"Bearer "+token,"Content-Type":"application/json"};
    const config=await fetch(backendOrigin+"/language-models/providers",{method:"POST",headers,body:JSON.stringify({name:"Local smoke fixture",endpoint:origin+"/v1",protocol:"openai-completions",apiKey:"fixture-only",models:[{id:"observe-fixture",name:"observe-fixture"}]})});
    assert.equal(config.status,200);
    const provider=(await config.json()).data;
    for(const role of ["main","utility"]){
      const bound=await fetch(backendOrigin+"/language-models/bindings/"+role,{method:"PUT",headers,body:JSON.stringify({binding:{providerId:provider.id,modelId:"observe-fixture"}})});
      assert.equal(bound.status,200,await bound.text());
    }
    await page.evaluate(()=>window.dispatchEvent(new Event("role-model-config-changed")));
    const title="P51 fixture "+randomUUID().slice(0,8);
    const created=await fetch(backendOrigin+"/threads",{method:"POST",headers,body:JSON.stringify({title,agentEnabled:true})});
    assert.equal(created.status,200);
    const threadId=(await created.json()).data.id;
    await page.reload();
    await page.getByText(title,{exact:true}).first().waitFor({timeout:30000});
    await page.getByText(title,{exact:true}).first().click();
    const toggle=page.getByRole("button",{name:/^(显示辅助工作区|Show auxiliary workspace)$/});
    if(await toggle.isVisible())await toggle.click();
    await page.getByRole("button",{name:/^(打开 浏览器|Open Browser)$/}).click();
    const address=page.getByRole("textbox",{name:/^(网址|Address)$/});
    await address.fill(origin+"/page");await address.press("Enter");
    await page.getByRole("tab",{name:"P5.1 Observe fixture"}).waitFor();
    const viewId=await electronApp.evaluate(({webContents},url)=>webContents.getAllWebContents().find(w=>w.getURL()===url)?.id,origin+"/page");
    assert.ok(viewId);
    await page.getByRole("button",{name:/人类接管 · 交还 AI|Human control · give to AI/}).click();
    await page.getByRole("button",{name:/AI 接管 · 人类接管|AI control · take over/}).waitFor();
    await page.getByRole("button",{name:/^(隐藏辅助工作区|Hide auxiliary workspace)$/}).click();
    const composer=page.locator("textarea").last();
    await composer.waitFor({timeout:15000});
    console.log("Real Workbench page hidden; submitting Agent turn with local protocol fixture");
    await composer.fill("Use chujie_look snapshot to read the current Chujie Browser page. Return its tracking code and destination. Do not click or use external browser.");
    await page.getByRole("button",{name:/^(Send|发送)$/}).click({timeout:15000});
    const deadline=Date.now()+90000;
    let last="";
    while(Date.now()<deadline){
      const r=await fetch(backendOrigin+"/threads/"+threadId,{headers});
      const body=await r.json();
      const assistant=body.data?.messages?.filter(m=>m.role==="assistant").at(-1);
      if(assistant){
        const meta=typeof assistant.metadata==="string"?JSON.parse(assistant.metadata||"{}"):assistant.metadata;
        const status=meta?.agent?.status??"";
        if(status!==last){console.log("Agent status:",status);last=status;}
        if(["completed","failed","blocked","waiting_user","waiting_approval","cancelled"].includes(status)){
          console.log("Fixture final answer:",assistant.content?.slice(0,500));
          assert.equal(status,"completed");
          assert.ok(assistant.content.includes(code));
          assert.ok(observed && plannerCalls>=2);
          await page.getByText(new RegExp(code)).first().waitFor({timeout:15000});
          const hidden=await electronApp.evaluate(({BrowserWindow},id)=>BrowserWindow.getAllWindows().flatMap(w=>w.contentView.children).some(v=>v.webContents?.id===id&&!v.getVisible()),viewId);
          assert.equal(hidden,true);
          console.log("P5.1 actual Chat UI / owned Backend / native Workbench / Harness / local MODEL PROTOCOL FIXTURE passed");
          return;
        }
      }
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    throw new Error("Agent did not finish");
  } finally{site.closeAllConnections?.();await new Promise(resolve=>site.close(resolve));}
}
