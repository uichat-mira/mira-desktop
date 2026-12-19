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
export async function smokeChujiePolicy({electronApp,page,backendOrigin}){
  const marker="PAGE-"+randomUUID().slice(0,8).toUpperCase();
  const receipt="RECEIPT-"+randomUUID().slice(0,8).toUpperCase();
  let origin,phase=0,tabId,fixtureError,pageHits=0,clickHits=0;
  const site=http.createServer((req,res)=>{
    if(req.url==="/clicked"&&req.method==="POST"){clickHits++;res.writeHead(204);res.end();return;}
    if(req.url==="/page"){
      pageHits++;
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
      res.end('<!doctype html><title>P54 policy fixture</title><h1>'+marker+'</h1><button id="confirm">Confirm fixture</button><p id="status">Pending</p><script>window.fixtureMarker='+JSON.stringify(marker)+';document.querySelector("#confirm").onclick=()=>{document.querySelector("#status").textContent='+JSON.stringify(receipt)+';fetch("/clicked",{method:"POST"})}</script>');return;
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
        if(!messages.includes("P54-POLICY-TASK")){
          answer=messages.includes("completionProof")&&messages.includes("use_tool") ? JSON.stringify({type:"answer",reason:"No tool required",completionProof:[{criterion:"Acknowledge initialization",evidenceRefs:[]}],unresolvedGaps:[]}) : "P54-READY";
        }else if(messages.includes("FINALIZATION PACKET:")){
          assert.ok(messages.includes(receipt),"Finalization must contain actual page receipt; phase="+phase+"; "+messages.slice(-3500));
          answer="Verified "+receipt;
        }else if(messages.includes("completionProof")&&messages.includes("use_tool")){
          const actualId=messages.match(/"tabId"\s*:\s*"([a-f0-9-]{36})"/i)?.[1];
          if(actualId)tabId=actualId;
          if(!pageHits){
            answer=action("chujie_act",{tabId:"new",action:{kind:"navigate",url:origin+"/page"}},"Create a background tab");
          }else if(messages.includes(receipt)){
            answer=JSON.stringify({type:"answer",reason:"Page returned the receipt",completionProof:[{criterion:"Read verified receipt",evidenceRefs:["tool:3"]}],unresolvedGaps:[]});
          }else if(messages.includes(marker)){
            const ref=[...messages.matchAll(/"ref"\s*:\s*"([a-f0-9-]{36}:\d+)"/ig)].at(-1)?.[1];
            assert.ok(ref,"Scoped button ref missing");
            if(clickHits>0){
              answer=action("chujie_look",{mode:"snapshot",tabId},"Read final result");
            }else{
              answer=action("chujie_act",{tabId,action:{kind:"click",ref}},"Confirm fixture after exact approval");
            }
          }else{
            assert.ok(tabId,"Created opaque target missing");
            answer=action("chujie_look",{mode:"snapshot",tabId},"Inspect newly created page");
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
    await composer.fill("Initialize the isolated continuity test. Reply P54-READY.");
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
    const last=async()=>{
      const r=await fetch(backendOrigin+"/threads/"+threadId,{headers});
      const m=(await r.json()).data?.messages?.filter(m=>m.role==="assistant").at(-1);
      const meta=typeof m?.metadata==="string"?JSON.parse(m.metadata||"{}"):m?.metadata;
      return {status:meta?.agent?.status,approval:meta?.agent?.pendingApproval,content:m?.content??"",runId:meta?.agent?.runId};
    };
    const chatHash=new URL(page.url()).hash;
    await page.evaluate(()=>location.hash="/settings/browser");
    const policy=page.getByRole("combobox",{name:/Browser action policy|浏览器操作策略/});
    await policy.waitFor();await policy.click();
    await page.getByRole("option",{name:/Confirm before acting|操作前确认/}).click();
    await page.getByText(/Browser action policy saved.|浏览器操作策略已保存。/).waitFor();
    const persisted=await (await fetch(backendOrigin+"/account/browser-policy",{headers})).json();
    assert.equal(persisted.data.mode,"confirm");
    await page.evaluate(hash=>location.hash=hash,chatHash);
    await composer.waitFor();
    const send=page.getByRole("button",{name:/^(Send|发送)$/});
    assert.deepEqual(await views(),[]);
    await composer.fill("P54-POLICY-TASK. Open a new background tab, observe the page, click Confirm fixture and report its receipt.");
    await send.click();
    const waitApproval=async previous=>until("approval requested",async()=>{
      if(fixtureError)throw fixtureError;
      const m=await last();
      if(["failed","blocked","cancelled"].includes(m.status))throw Error("Agent ended: "+JSON.stringify(m));
      return m.status==="waiting_approval"&&m.approval&&m.approval.id!==previous&&m;
    },45000);
    const approve=page.getByRole("button",{name:/^(Approve|批准|同意|通过)$/});
    const first=await waitApproval();
    assert.equal(first.approval.toolId,"chujie_act");
    assert.equal(pageHits,0);assert.deepEqual(await views(),[]);
    console.log("P54 FIRST APPROVAL: no navigation before approval",first.approval.id);
    await approve.waitFor();await approve.click();
    const second=await waitApproval(first.approval.id);
    assert.equal(second.runId,first.runId);
    const initial=await until("native page",async()=>{const v=await views();return v.length===1&&v[0]});
    assert.equal(pageHits,1);assert.deepEqual(await state(initial.id),[marker,"Pending"]);
    console.log("P54 SECOND APPROVAL: same run, native page not clicked",second.approval.id);
    for (const verb of ["approve","reject"]) {
      const stale=await fetch(backendOrigin+"/agent/runs/"+first.runId+"/"+verb,{method:"POST",headers,body:JSON.stringify({approvalId:first.approval.id})});
      assert.equal(stale.status,400);
      assert.equal((await last()).approval.id,second.approval.id);
    }
    assert.equal(clickHits,0);

    await approve.waitFor();await approve.click();
    const answer=await until("actual Agent completion",async()=>{
      if(fixtureError)throw fixtureError;
      const m=await last();
      if(["failed","blocked","cancelled"].includes(m.status))throw Error("Agent ended: "+JSON.stringify(m));
      return m.status==="completed"&&m;
    },45000);
    assert.equal(answer.runId,first.runId);
    assert.ok(answer.content.includes(receipt));
    assert.deepEqual(await state(initial.id),[marker,receipt]);
    assert.equal(pageHits,1);assert.equal(clickHits,1);
    console.log("P54 POLICY APPROVAL PASS",JSON.stringify({viewId:initial.id,runId:first.runId,receipt,actualModel:false}));
  }finally{site.closeAllConnections?.();await new Promise(resolve=>site.close(resolve))}
}
