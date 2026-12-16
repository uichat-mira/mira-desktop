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
export async function smokeChujieHandoff({electronApp,page,backendOrigin}){
  const marker="LOGIN-"+randomUUID().slice(0,8).toUpperCase();
  const receipt="RECEIPT-"+randomUUID().slice(0,8).toUpperCase();
  let origin,phase=0,tabId,fixtureError,loginHits=0,receiptHits=0;
  const cookie=randomUUID();
  const site=http.createServer((req,res)=>{
    const authed=(req.headers.cookie??"").split(";").some(x=>x.trim()==="p53_fixture="+cookie);
    if(req.url==="/login" && req.method==="POST"){
      loginHits++;res.writeHead(303,{"Set-Cookie":"p53_fixture="+cookie+"; Path=/; Max-Age=600; HttpOnly; SameSite=Lax",Location:"/account"});res.end();return;
    }
    if(req.url==="/page" || req.url==="/account" || req.url==="/receipt"){
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
      if(req.url==="/receipt"&&authed){receiptHits++;res.end("<title>P53 Receipt</title><h1>Completed</h1><p>Receipt: "+receipt+"</p>");return;}
      if(req.url==="/account"&&authed){res.end('<title>P53 Account</title><h1>Authenticated fixture</h1><a id="receipt" href="/receipt">Read final receipt</a>');return;}
      res.end('<title>P53 Human Login</title><h1>Human login required '+marker+'</h1><form method="post" action="/login"><button id="login" type="submit">Sign in as disposable user</button></form>');return;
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
        if(!messages.includes("P53-HANDOFF-TASK")){
          answer=messages.includes("completionProof")&&messages.includes("use_tool") ? JSON.stringify({type:"answer",reason:"No tool required",completionProof:[{criterion:"Acknowledge initialization",evidenceRefs:[]}],unresolvedGaps:[]}) : "P53-READY";
        }else if(messages.includes("FINALIZATION PACKET:")){
          if(!loginHits) answer="Please take human control, sign in, and return the same Tab to AI.";
          else {
            assert.ok(messages.includes(receipt),"Finalization must contain actual page receipt");
            answer="Verified "+receipt;
          }
        }else if(messages.includes("completionProof")&&messages.includes("use_tool")){
          const actualId=messages.match(/"tabId"\s*:\s*"([a-f0-9-]{36})"/i)?.[1];
          if(actualId)tabId=actualId;
          if(!loginHits){
            if(!actualId){
              assert.ok(messages.includes("chujie_act"),"Native action must be disclosed");
              answer=action("chujie_act",{tabId:"new",action:{kind:"navigate",url:origin+"/page"}},"Create a background tab");
            }else if(!messages.includes(marker)){
              answer=action("chujie_look",{mode:"snapshot",tabId},"Inspect newly created page");
            }else{
              answer=JSON.stringify({type:"ask_user",question:"Please take human control, sign in, and return the same Tab to AI.",reason:"Human login required"});
            }
          }else if(messages.includes(receipt)){
            answer=JSON.stringify({type:"answer",reason:"Page returned the receipt",completionProof:[{criterion:"Read verified receipt",evidenceRefs:["tool:2"]}],unresolvedGaps:[]});
          }else if(messages.includes(origin+"/receipt")){
            answer=action("chujie_look",{mode:"snapshot",tabId},"Observe actual receipt");
          }else if(messages.includes("Authenticated fixture")){
            const refs=[...messages.matchAll(/"ref"\s*:\s*"([a-f0-9-]{36}:\d+)"/ig)];
            assert.ok(refs.length,"Current scoped link ref missing");
            answer=action("chujie_act",{tabId,action:{kind:"click",ref:refs.at(-1)[1]}},"Read receipt from same authenticated tab");
          }else{
            assert.equal(loginHits,1);
            assert.ok(tabId);
            answer=action("chujie_look",{mode:"snapshot",tabId},"Inspect authenticated page after handoff");
          }
          console.log("Fixture planner request",phase++,answer);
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
    await composer.fill("Initialize the isolated continuity test. Reply P53-READY.");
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
    const send=page.getByRole("button",{name:/^(Send|发送)$/});
    const last=async()=>{
      const r=await fetch(backendOrigin+"/threads/"+threadId,{headers});
      const m=(await r.json()).data?.messages?.filter(m=>m.role==="assistant").at(-1);
      const meta=typeof m?.metadata==="string"?JSON.parse(m.metadata||"{}"):m?.metadata;
      return {status:meta?.agent?.status,content:m?.content??"",id:m?.id};
    };
    const firstBefore=await last();
    await composer.fill("P53-HANDOFF-TASK. Open the test login page, ask me to sign in, then read final receipt after I give control back.");
    await send.click();
    const waiting=await until("actual human request",async()=>{
      if(fixtureError)throw fixtureError;
      const m=await last();return m.id!==firstBefore.id&&m.status==="waiting_user"&&m;
    },45000);
    assert.match(waiting.content,/sign in|control/i);assert.equal(loginHits,0);
    await send.waitFor();
    const initial=await electronApp.evaluate(({webContents},url)=>webContents.getAllWebContents().find(w=>w.getURL()===url)?.id,origin+"/page");
    assert.ok(initial);console.log("Model requested human intervention",initial);
    await show.click();await page.getByRole("tab",{name:"P53 Human Login"}).click();
    const ai=page.getByRole("button",{name:/AI 接管 · 人类接管|AI control · take over/});
    const human=page.getByRole("button",{name:/人类接管 · 交还 AI|Human control · give to AI/});
    await ai.waitFor();await ai.click();await human.waitFor();
    console.log("Actual UI human takeover confirmed");
    await electronApp.evaluate(async({webContents},id)=>{
      const wc=webContents.fromId(id);
      const rect=await wc.executeJavaScript("document.querySelector('#login').getBoundingClientRect().toJSON()");
      wc.focus();const x=Math.round(rect.x+rect.width/2),y=Math.round(rect.y+rect.height/2);
      wc.sendInputEvent({type:"mouseDown",x,y,button:"left",clickCount:1});
      wc.sendInputEvent({type:"mouseUp",x,y,button:"left",clickCount:1});
    },initial);
    await page.getByRole("tab",{name:"P53 Account"}).waitFor({timeout:20000});
    assert.equal(loginHits,1);
    assert.equal(await electronApp.evaluate(({webContents},id)=>webContents.fromId(id)?.getURL(),initial),origin+"/account");
    console.log("Real native HTTP login, same View",initial);
    await human.click();await ai.waitFor();await hide.click();
    await composer.fill("P53-HANDOFF-TASK: I signed in and returned the same tab to AI. Continue the original task.");
    await send.click();
    const answer=await until("actual Agent completion",async()=>{
      if(fixtureError)throw fixtureError;
      const m=await last();
      if(m.id===waiting.id)return false;
      if(["failed","blocked","waiting_approval","cancelled"].includes(m.status))throw Error("Agent ended: "+m.status+" "+m.content);
      return m.status==="completed"&&m;
    },45000);
    assert.ok(answer.content.includes(receipt));assert.equal(receiptHits,1);
    assert.equal(await electronApp.evaluate(({webContents},id)=>webContents.fromId(id)?.getURL(),initial),origin+"/receipt");
    console.log("P53 HANDOFF SIMULATION PASS",JSON.stringify({viewId:initial,loginHits,receiptHits,receipt,actualModel:false}));
  }finally{site.closeAllConnections?.();await new Promise(resolve=>site.close(resolve))}
}
