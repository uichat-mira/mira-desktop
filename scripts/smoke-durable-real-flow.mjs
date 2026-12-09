import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

/** Acceptance-only: actual renderer, Host route, configured remote model;
 * only synthetic notes. No provider fixture, tool mock or extra runtime. */
export async function smokeDurableReal({page,backendOrigin,workspaceRoot,artifactRoot}) {
  const model=process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
  const baseUrl=process.env.RESEARCH_BASE_URL,apiKey=process.env.RESEARCH_API_KEY;
  assert.ok(model&&baseUrl&&apiKey,"Authorized model unavailable");
  assert.equal(new URL(baseUrl).protocol,"https:");
  const suffix=randomUUID().slice(0,6),marker="MIRA-"+randomUUID().slice(0,12);
  const filename="note-"+suffix+".txt";
  fs.writeFileSync(path.join(workspaceRoot,filename),marker+"\n");
  const session=await page.evaluate(()=>JSON.parse(localStorage.getItem("rag-demo-auth-session")));
  const headers={Authorization:"Bearer "+session.token,"Content-Type":"application/json"};
  const api=async(p,method="GET",body)=>{
    const response=await fetch(backendOrigin+p,{method,headers,signal:AbortSignal.timeout(15000),...(body?{body:JSON.stringify(body)}:{})});
    assert.ok(response.ok,p+" status "+response.status);
    return (await response.json()).data;
  };
  await api("/providers/model-settings/import","PUT",{format:"uichat-mira-model-settings",version:1,exportedAt:new Date().toISOString(),
    connections:[{id:"agt-094-real",templateCode:"openai-compatible-custom",providerCode:null,displayName:"094 authorized model",baseUrl,apiKey}],
    assignments:["llm","task","agentTask"].map(type=>({type,name:model,providerConnectionId:"agt-094-real",remoteModelId:model,params:{maxTokens:type==="task"?2048:32768,contextWindow:128000,temperature:0}}))});
  const ws=await api("/chat-workspaces","POST",{name:"094 synthetic "+suffix,rootPath:workspaceRoot});
  const thread=await api("/threads","POST",{title:"A-"+suffix,agentEnabled:true,workspaceId:ws.id});
  const direct=await api("/threads","POST",{title:"Q-"+suffix,agentEnabled:false});
  let posts=0,subscriptions=0;
  page.on("request",request=>{
    if(request.method()==="POST"&&request.url().endsWith("/proxy/chat/default"))posts++;
    if(request.method()==="GET"&&/\/agent\/runs\/[^/]+\/events$/.test(request.url()))subscriptions++;
  });
  const select=async name=>{
    const chars=Array.from(name.trim());
    const label=chars.length<=7?name.trim():chars.slice(0,7).join("")+"...";
    const button=page.getByRole("button",{name:label,exact:true}).first();
    await button.waitFor({timeout:30000});await button.click();
  };
  const detail=id=>api("/threads/"+id);
  const latest=async id=>(await detail(id)).messages.filter(m=>m.role==="assistant").at(-1);
  const wait=async(fn,ms=120000)=>{
    const until=Date.now()+ms;
    while(Date.now()<until){const result=await fn();if(result)return result;await new Promise(r=>setTimeout(r,250));}
    throw Error("Actual UI condition timeout");
  };
  const send=async prompt=>{
    await page.locator("textarea").last().fill(prompt);
    await page.getByRole("button",{name:/^(Send|发送)$/}).click();
  };
  await page.reload();await select(direct.title);
  const directMarker="DIRECT-"+suffix;
  let start=performance.now();
  await send("Reply with exactly "+directMarker+". No tools.");
  const answer=await wait(async()=>{const m=await latest(direct.id);return m?.content?.includes(directMarker)?m:null;},60000);
  await page.getByText(directMarker,{exact:false}).first().waitFor({timeout:20000});
  assert.notEqual(answer.metadata?.agent?.runtime,"durable");
  console.log(JSON.stringify({phase:"ordinary",model,elapsedMs:Math.round(performance.now()-start),posts,agentRuntime:answer.metadata?.agent?.runtime??null}));
  await select(thread.title);
  start=performance.now();
  await send("Use delegate_task to have one Child read workspace file "+filename+" with the read tool and return its exact contents. Do not read it yourself. Wait for the Child's verified result then reply with the exact contents. No writes or commands.");
  const initial=await wait(async()=>{const m=await latest(thread.id);return m?.metadata?.agent?.runtime==="durable"?m:null;},30000);
  console.log(JSON.stringify({phase:"bound",runId:initial.metadata.agent.runId,messageId:initial.id}));
  await select(direct.title);await page.reload();await select((await detail(thread.id)).title);
  const final=await wait(async()=>{
    const m=await latest(thread.id);
    if(["blocked","failed","cancelled"].includes(m?.metadata?.agent?.status))throw Error("Durable status "+m.metadata.agent.status);
    return m?.metadata?.agent?.status==="completed"?m:null;
  },180000);
  assert.equal(final.id,initial.id);
  assert.ok(final.content.includes(marker),"Actual file receipt missing");
  const activities=final.parts.flatMap(p=>p.type==="data"&&p.name==="durable-activity"?[p.value]:[]);
  const child=activities.find(a=>a.kind==="child"&&a.status==="completed");
  assert.ok(child,"Native Child absent");
  const read=activities.find(a=>a.kind==="tool"&&a.toolId==="read"&&a.conversationId===child.conversationId&&a.status==="completed");
  assert.ok(read&&read.parentTaskId===child.taskId,"Child read identity absent");
  await page.getByText(marker,{exact:false}).first().waitFor({timeout:20000});
  const childRow=page.locator('[data-durable-activity-id="'+child.id+'"]');
  await childRow.waitFor({timeout:20000});
  const button=childRow.locator("button").first();
  if(await button.getAttribute("aria-expanded")==="false")await button.click();
  await childRow.locator('[data-durable-activity-id="'+read.id+'"]').waitFor({timeout:20000});
  const screenshot=path.join(artifactRoot,"agt-094-real-"+suffix+".png");
  await page.screenshot({path:screenshot});
  assert.equal(posts,2);
  assert.ok(subscriptions>=1,"Original Run not reattached");
  await page.reload();await select((await detail(thread.id)).title);
  await page.getByText(marker,{exact:false}).first().waitFor({timeout:20000});
  assert.deepEqual((await latest(thread.id)).parts,final.parts);
  assert.equal((await detail(thread.id)).messages.filter(m=>m.role==="assistant").length,1);
  console.log(JSON.stringify({pass:true,model,posts,subscriptions,runId:initial.metadata.agent.runId,child:child.id,read:read.id,historyIdentical:true,elapsedMs:Math.round(performance.now()-start),screenshot}));
}
