import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";

/** Real Electron, owned backend, authenticated HTTP and native Durable.
 * The model is a disposable loopback protocol fixture, not a real model. */
export async function smokeDurableFixture({page,backendOrigin,workspaceRoot,artifactRoot}){
  const suffix=randomUUID().slice(0,8),filename="note-"+suffix+".txt",marker="NATIVE-"+randomUUID().slice(0,12);
  fs.writeFileSync(path.join(workspaceRoot,filename),marker+"\n");
  let nativeCalls=0,realRead=false;
  const model="durable-local-fixture";
  const site=http.createServer((req,res)=>{
    if(req.url==="/v1/models"){
      res.setHeader("Content-Type","application/json");
      return res.end(JSON.stringify({object:"list",data:[{id:model,object:"model"}]}));
    }
    if(req.url!=="/v1/chat/completions"){res.writeHead(404);return res.end();}
    let raw="";
    req.on("data",c=>raw+=c);
    req.on("end",()=>{
      try{
        const body=JSON.parse(raw),messages=body.messages??[],tools=body.tools??[];
        const read=tools.find(t=>t.function?.name==="read");
        const evidence=messages.some(m=>m.role==="tool"&&JSON.stringify(m.content).includes(marker));
        let content="Fixture response",toolCall;
        if(evidence){
          realRead=true;nativeCalls++;content="Read complete. "+marker;
        }else if(read){
          nativeCalls++;
          const params=read.function.parameters?.properties??{};
          content=nativeCalls===1?"I will inspect the workspace note. ":"";
          toolCall={id:"call_fixture_"+nativeCalls,type:"function",function:{name:"read",arguments:JSON.stringify("path" in params?{path:filename}:{})}};
        }
        const common={id:"chatcmpl-fixture-"+nativeCalls,created:Math.floor(Date.now()/1000),model};
        if(!body.stream){
          return res.end(JSON.stringify({...common,object:"chat.completion",choices:[{index:0,message:{role:"assistant",content},finish_reason:"stop"}],usage:{prompt_tokens:20,completion_tokens:20,total_tokens:40}}));
        }
        res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
        const chunk=(delta,finish_reason=null)=>res.write("data: "+JSON.stringify({...common,object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n");
        chunk({role:"assistant",content});
        const finish=()=>{
          if(res.destroyed)return;
          if(toolCall)chunk({tool_calls:[{index:0,...toolCall}]});
          chunk({},toolCall?"tool_calls":"stop");
          res.end("data: [DONE]\n\n");
        };
        setTimeout(finish,toolCall||evidence?3500:0);
      }catch{res.writeHead(500);res.end();}
    });
  });
  await new Promise((resolve,reject)=>{site.once("error",reject);site.listen(0,"127.0.0.1",resolve);});
  try{
    const origin="http://127.0.0.1:"+site.address().port;
    const session=await page.evaluate(()=>JSON.parse(localStorage.getItem("rag-demo-auth-session")));
    const headers={Authorization:"Bearer "+session.token,"Content-Type":"application/json"};
    const api=async(p,method="GET",body)=>{
      const response=await fetch(backendOrigin+p,{method,headers,...(body?{body:JSON.stringify(body)}:{})});
      assert.ok(response.ok,p+" status "+response.status);
      return (await response.json()).data;
    };
    await api("/providers/model-settings/import","PUT",{format:"uichat-mira-model-settings",version:1,exportedAt:new Date().toISOString(),
      connections:[{id:"durable-fixture",templateCode:"openai-compatible-custom",providerCode:null,displayName:"Loopback fixture",baseUrl:origin+"/v1",apiKey:"fixture-only"}],
      assignments:["llm","task","agentTask"].map(type=>({type,name:model,providerConnectionId:"durable-fixture",remoteModelId:model,params:{maxTokens:2048,contextWindow:128000}}))});
    const workspace=await api("/chat-workspaces","POST",{name:"Durable workspace "+suffix,rootPath:workspaceRoot});
    const title="D-"+suffix.slice(0,5),otherTitle="O-"+suffix.slice(0,5);
    const thread=await api("/threads","POST",{title,agentEnabled:true,workspaceId:workspace.id});
    const other=await api("/threads","POST",{title:otherTitle,agentEnabled:true});
    let posts=0,subscriptions=0;
    page.on("request",request=>{
      if(request.method()==="POST"&&request.url().endsWith("/proxy/chat/default"))posts++;
      if(request.method()==="GET"&&/\/agent\/runs\/[^/]+\/events$/.test(request.url()))subscriptions++;
    });
    const select=async name=>{
      const chars=Array.from(name.trim());
      const label=chars.length<=7?name.trim():chars.slice(0,7).join("")+"...";
      const button=page.getByRole("button",{name:label,exact:true}).first();
      await button.waitFor({timeout:30000});
      await button.click();
    };
    const detail=()=>api("/threads/"+thread.id);
    const latest=async()=> (await detail()).messages.filter(m=>m.role==="assistant").at(-1);
    const wait=async(fn,timeout=60000)=>{
      const until=Date.now()+timeout;
      while(Date.now()<until){const result=await fn();if(result)return result;await new Promise(r=>setTimeout(r,250));}
      throw Error("Durable fixture condition timeout");
    };
    await page.reload();await select(title);
    await page.locator("textarea").last().fill("Read the workspace file "+filename+" using the read tool and return its exact contents. No writes.");
    await page.getByRole("button",{name:/^(Send|发送)$/}).click();
    const initial=await wait(async()=>{const m=await latest();return m?.metadata?.agent?.runtime==="durable"?m:null;},30000);
    console.log(JSON.stringify({phase:"bound",runId:initial.metadata.agent.runId,messageId:initial.id}));
    await select(otherTitle);
    console.log(JSON.stringify({phase:"switched",threadId:other.id}));
    await page.reload();
    const restored=await detail();
    console.log(JSON.stringify({phase:"reload",threadId:thread.id,title:restored.title,runStatus:restored.messages.at(-1)?.metadata?.agent?.status}));
    await select(restored.title);
    const final=await wait(async()=>{
      const m=await latest();
      if(["blocked","failed","cancelled"].includes(m?.metadata?.agent?.status))throw Error("Durable status "+m.metadata.agent.status);
      return m?.metadata?.agent?.status==="completed"?m:null;
    });
    assert.equal(final.id,initial.id);
    assert.ok(realRead&&final.content.includes(marker),"Actual native read receipt missing");
    assert.equal(final.parts.filter(p=>p.type==="text"&&p.text.includes(marker)).length,1);
    assert.ok(final.parts.some(p=>p.type==="data"&&p.value?.toolId==="read"&&p.value?.status==="completed"));
    await page.getByText(marker,{exact:false}).first().waitFor({timeout:20000});
    assert.equal(posts,1);assert.ok(subscriptions>=1,"Renderer did not reattach");
    assert.equal((await api("/threads/"+other.id)).messages.length,0);
    const screenshot=path.join(artifactRoot,"agt-085-fixture-"+suffix+".png");
    await page.screenshot({path:screenshot});
    await page.reload();await select((await detail()).title);
    await page.getByText(marker,{exact:false}).first().waitFor({timeout:20000});
    assert.deepEqual((await latest()).parts,final.parts);
    assert.equal((await detail()).messages.filter(m=>m.role==="assistant").length,1);
    console.log(JSON.stringify({pass:true,model:"loopback fixture",posts,subscriptions,nativeCalls,realRead,runId:initial.metadata.agent.runId,screenshot,historyIdentical:true}));
  }finally{site.closeAllConnections?.();await new Promise(resolve=>site.close(resolve));}
}
