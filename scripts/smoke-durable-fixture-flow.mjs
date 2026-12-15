import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import {randomUUID} from "node:crypto";

/** Real Electron, owned backend, authenticated HTTP and native Durable.
 * The model is a disposable loopback protocol fixture, not a real model. */
export async function smokeDurableFixture({electronApp,page,backendOrigin,workspaceRoot,artifactRoot,databasePath}){
  const suffix=randomUUID().slice(0,8),filename="note-"+suffix+".txt",marker="NATIVE-"+randomUUID().slice(0,12);
  fs.writeFileSync(path.join(workspaceRoot,filename),marker+"\n");
  const childMode=process.argv.includes("--durable-child");
  const trajectoryMode=process.argv.includes("--trajectory");
  const finalizationMode=process.argv.includes("--uchat-finalization");
  const navigationMode=process.argv.includes("--trajectory-navigation");
  const filesMode=process.argv.includes("--workspace-files");
  const strengthMode=process.argv.includes("--agent-strength");
  const concurrencyMode=process.argv.includes("--thread-concurrency");
  const scaleMode=process.argv.includes("--trajectory-scale");
  const titleMode=process.argv.includes("--thread-title");
  const titleRequests=new Map(),mainRequests=new Map();
  const scaleCycles=24;
  const scaleFile=marker+"\n"+Array.from({length:64},(_,i)=>i+": "+"0123456789abcdef".repeat(8)).join("\n");
  let scaleRun;
  if(scaleMode)fs.writeFileSync(path.join(workspaceRoot,filename),scaleFile);
  const concurrentResponses=new Map();
  let nativeCalls=0,realRead=false,delegated=false;
  let finishObservedTool, finishObservedAnswer;
  const model=strengthMode?"deepseek-v4.1-flash":"durable-local-fixture";
  const effortRequests=[];
  const site=http.createServer((req,res)=>{
    if(req.url==="/v1/models"){
      res.setHeader("Content-Type","application/json");
      return res.end(JSON.stringify({object:"list",data:[{id:model,object:"model",...(strengthMode?{supported_endpoint_types:["openai"]}:{})}]}));
    }
    if(req.url!=="/v1/chat/completions"){res.writeHead(404);return res.end();}
    let raw="";
    req.on("data",c=>raw+=c);
    req.on("end",()=>{
      try{
        const body=JSON.parse(raw),messages=body.messages??[],tools=body.tools??[];
        if(titleMode){
          const wire=JSON.stringify(messages);
          const label=wire.match(/TITLE-DSK046-([ABC])/)?.[1];
          if(label&&body.stream){
            const isTitle=wire.includes("生成一个简短的中文标题");
            const requests=isTitle?titleRequests:mainRequests;
            assert.ok(!requests.has(label),"Duplicate "+(isTitle?"title":"main")+" request: "+label);
            if(isTitle)assert.equal(Boolean(tools.length),false);
            const base={id:"title-fixture-"+label+"-"+isTitle,object:"chat.completion.chunk",created:1,model};
            res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
            const chunk=(delta,finish_reason=null)=>res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+"\n\n");
            if(!isTitle)chunk({role:"assistant",content:"Partial-"+label+". "});
            requests.set(label,{tools:tools.length,finish:()=>{
              assert.ok(!res.destroyed,"Fixture stream unexpectedly closed: "+label);
              chunk({role:"assistant",content:isTitle?"标题"+label:"Final-"+label+"."});
              chunk({},"stop");res.end("data: [DONE]\n\n");
            }});
            return;
          }
        }
        if(scaleMode){
          const common={id:"chatcmpl-scale-"+(scaleRun?.calls??0),created:Math.floor(Date.now()/1000),model};
          if(!body.stream)return res.end(JSON.stringify({...common,object:"chat.completion",choices:[{index:0,message:{role:"assistant",content:"Scale fixture"},finish_reason:"stop"}]}));
          assert.ok(scaleRun,"Unexpected scale request");
          const index=scaleRun.calls++;
          scaleRun.modelArrivals.push(performance.now());
          assert.ok(index<=scaleCycles,"Extra model request");
          assert.ok(tools.some(t=>t.function?.name==="read"),"Read not offered");
          if(index>0)assert.ok(messages.some(m=>m.role==="tool"&&JSON.stringify(m.content).includes(marker)),"Missing real tool evidence");
          res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
          const chunk=(delta,finish_reason=null)=>res.write("data: "+JSON.stringify({...common,object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n");
          chunk({role:"assistant",content:index===scaleCycles?"Scale finished.":"Reading fixture. "});
          const finish=()=>{
            if(res.destroyed)return;
            if(index<scaleCycles)chunk({tool_calls:[{index:0,id:"call_scale_"+index,type:"function",function:{name:"read",arguments:JSON.stringify({path:filename})}}]});
            chunk({},index<scaleCycles?"tool_calls":"stop");res.end("data: [DONE]\n\n");
            if(index===scaleCycles)scaleRun.finalSentAt=performance.now();
          };
          if(index===0)scaleRun.release=finish;
          else if(scaleRun.holdAt.includes(index))scaleRun.hold={index,release:finish};
          else setTimeout(finish,60);
          return;
        }
        if(concurrencyMode){
          const label=JSON.stringify(messages).match(/THREAD-CONCURRENT-([ABC])/ )?.[1];
          assert.ok(label&&body.stream,"Unexpected concurrent fixture request");
          assert.ok(!concurrentResponses.has(label),"Duplicate model request: "+label);
          const common={id:"chatcmpl-thread-"+label,created:Math.floor(Date.now()/1000),model};
          res.writeHead(200,{"Content-Type":"text/event-stream","Cache-Control":"no-cache"});
          const chunk=(delta,finish_reason=null)=>res.write("data: "+JSON.stringify({...common,object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})+"\n\n");
          const entry={startedAt:Date.now(),closed:false,tools:tools.length,finish:()=>{
            assert.ok(!res.destroyed,"Fixture stream already closed: "+label);
            chunk({content:"Final-"+label+"."});chunk({},"stop");res.end("data: [DONE]\n\n");
          }};
          concurrentResponses.set(label,entry);
          res.on("close",()=>{entry.closed=true;});
          chunk({role:"assistant",content:"Partial-"+label+". "});
          return;
        }
        const read=tools.find(t=>t.function?.name==="read");
        const delegate=tools.find(t=>t.function?.name==="delegate_task");
        const evidence=messages.some(m=>m.role==="tool"&&JSON.stringify(m.content).includes(marker));
        let content="Fixture response",toolCall;
        if(strengthMode){
          nativeCalls++;content="Hello from the isolated effort fixture.";
          if(body.reasoning_effort!==undefined)effortRequests.push(body.reasoning_effort);
        }else if(evidence){
          realRead=true;nativeCalls++;content="Read complete. "+marker+(filesMode?" ["+filename+"](#mira-workspace/"+filename+")":"");
        }else if(childMode&&delegate&&!delegated){
          nativeCalls++;delegated=true;
          content="I will inspect the workspace note with a collaborator. ";
          toolCall={id:"call_fixture_delegate",type:"function",function:{name:"delegate_task",arguments:JSON.stringify({goal:"Read "+filename+" and return exact contents.",acceptanceCriteria:["Read the file and return its exact contents."]})}};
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
        if((trajectoryMode||finalizationMode)&&toolCall&&!finishObservedTool)finishObservedTool=finish;
        else if((trajectoryMode||finalizationMode)&&!childMode&&evidence&&!finishObservedAnswer)finishObservedAnswer=finish;
        else setTimeout(finish,toolCall||evidence?3500:0);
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
    if(strengthMode){
      const providers=await api("/providers");
      const connection=providers.find(p=>p.displayName==="Loopback fixture");
      assert.ok(connection,"Imported fixture connection missing");
      await api("/providers/"+encodeURIComponent(connection.id)+"/sync-models","POST",{});
      assert.deepEqual((await api("/agent-execution-settings")).effort.levels,["low","high","max"]);
    }
    const workspace=await api("/chat-workspaces","POST",{name:"Durable workspace "+suffix,rootPath:workspaceRoot});
    const title="D-"+suffix.slice(0,5),otherTitle="O-"+suffix.slice(0,5);
    const thread=await api("/threads","POST",{title,agentEnabled:true,workspaceId:workspace.id});
    const other=await api("/threads","POST",{title:otherTitle,agentEnabled:true});
    let posts=0,subscriptions=0,recoveries=0;
    page.on("request",request=>{
      if(request.method()==="POST"&&request.url().endsWith("/proxy/chat/default"))posts++;
      if(request.method()==="POST"&&/\/agent\/runs\/[^/]+\/recover$/.test(request.url()))recoveries++;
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
    if(titleMode){
      const reports=[];
      for(const [label,agentEnabled,late] of [["A",false,false],["B",true,false],["C",true,true]]){
        const owner=await api("/threads","POST",{title:"新对话",agentEnabled});
        await page.reload();
        const unnamed=page.getByRole("button",{name:"新对话",exact:true}).and(page.locator("[data-run-status]"));
        await unnamed.waitFor({timeout:30000});await unnamed.click();
        await page.locator("textarea").last().fill("TITLE-DSK046-"+label+" Reply in plain text.");
        await page.getByRole("button",{name:/^(Send|发送)$/}).click();
        await wait(()=>titleRequests.has(label)&&mainRequests.has(label),30000);
        const persisted=()=>api("/threads/"+owner.id);
        const first=await persisted();
        assert.equal(first.messages.filter(m=>m.role==="user").length,1);
        assert.equal(first.title,"新对话");
        assert.equal(mainRequests.get(label).tools>0,agentEnabled);
        const named=page.getByRole("button",{name:"标题"+label,exact:true}).and(page.locator("[data-run-status]"));
        if(late){
          mainRequests.get(label).finish();
          await wait(async()=> (await persisted()).messages.some(m=>m.role==="assistant"&&m.content.includes("Final-"+label+".")),30000);
          await wait(async()=>await unnamed.getAttribute("data-run-status")==="idle",30000);
          assert.equal((await persisted()).title,"新对话");
          titleRequests.get(label).finish();
          await named.waitFor({timeout:20000});
          assert.equal(await named.getAttribute("data-run-status"),"idle");
        }else{
          titleRequests.get(label).finish();
          await named.waitFor({timeout:20000});
          assert.equal(await named.getAttribute("data-run-status"),"running");
          assert.equal((await persisted()).title,"标题"+label);
          await page.getByText("Partial-"+label+".",{exact:false}).first().waitFor({timeout:20000});
          mainRequests.get(label).finish();
          await wait(async()=>await named.getAttribute("data-run-status")==="idle",30000);
          await page.getByText("Final-"+label+".",{exact:false}).first().waitFor({timeout:20000});
        }
        reports.push({label,agentEnabled,titleBeforeMain:!late,title:(await persisted()).title,posts});
        console.log(JSON.stringify({phase:"thread-title-verified",...reports.at(-1)}));
      }
      assert.equal(titleRequests.size,3);assert.equal(mainRequests.size,3);assert.equal(posts,3);
      console.log(JSON.stringify({pass:true,phase:"thread-title-parallel",reports}));
      return;
    }
    if(scaleMode){
      const reports=[];
      const surface=page.locator("[data-trajectory-surface]");
      const open=async()=>{
        const show=page.getByRole("button",{name:/^(显示辅助工作区|Show auxiliary workspace)$/});
        if(await show.isVisible())await show.click();
        await page.getByRole("button",{name:/^(新建工作面向|New workspace surface)$/}).click();
        await page.getByRole("button",{name:/^(打开 执行轨迹|Open Trajectory)$/}).click();
        await surface.waitFor();
      };
      const close=async()=>{
        await page.getByRole("button",{name:/^(关闭 执行轨迹|Close Trajectory)$/}).click();
        await surface.waitFor({state:"detached"});
      };
      const sample=()=>page.evaluate(()=>({
        dom:document.getElementsByTagName("*").length,
        rows:document.querySelectorAll("[data-trajectory-row]").length,
        heap:performance.memory?.usedJSHeapSize??null,
      }));
      await page.reload();
      for(const observed of process.argv.includes("--trajectory-scale-open-first")?[true,false]:[false,true]){
        const name=(observed?"V-":"H-")+suffix.slice(0,5);
        const owner=await api("/threads","POST",{title:name,agentEnabled:true,workspaceId:workspace.id});
        await page.reload();await select(name);
        const details=()=>api("/threads/"+owner.id);
        const tail=async()=>(await details()).messages.filter(m=>m.role==="assistant").at(-1);
        const meter={jsonRequests:0,sseConnections:0,jsonBytes:0};
        const pending=[],jsonRequestMs=[];
        const isTrace=request=>request.url().includes("/trajectory/runs");
        const onRequest=request=>{if(isTrace(request)){if(request.url().endsWith("/events"))meter.sseConnections++;else meter.jsonRequests++;}};
        const onFinished=request=>{
          if(isTrace(request)&&!request.url().endsWith("/events")){
            const timing=request.timing();
            if(timing.responseEnd>=0)jsonRequestMs.push(timing.responseEnd);
            pending.push(request.response().then(response=>response?.body()).then(body=>{meter.jsonBytes+=body?.length??0;}).catch(()=>{}));
          }
        };
        page.on("request",onRequest);page.on("requestfinished",onFinished);
        try{
          const before=await sample(),samples=[before],postsBefore=posts;
          scaleRun={calls:0,release:null,modelArrivals:[],finalSentAt:null,
            holdAt:observed&&process.argv.includes("--trajectory-scroll-anchor")?[12,18,23]:[],hold:null};
          await page.locator("textarea").last().fill("Read "+filename+" repeatedly for the isolated scale fixture.");
          await page.getByRole("button",{name:/^(Send|发送)$/}).click();
          await wait(()=>scaleRun.release,30000);
          let firstScreenMs=null;
          if(observed){
            const started=performance.now();
            await open();
            await surface.getByText(/^(实时|Live) ·/).waitFor({timeout:20000});
            await surface.locator("[data-trajectory-row^='generation:']").first().waitFor();
            firstScreenMs=performance.now()-started;
          }
          const started=performance.now();
          scaleRun.release();
          if(scaleRun.holdAt.length){
            const scroll=surface.locator("[data-trajectory-scroll]");
            const metrics=()=>scroll.evaluate(el=>{
              const bounds=el.getBoundingClientRect();
              const visible=[...el.querySelectorAll("[data-trajectory-row]")].find(row=>row.getBoundingClientRect().bottom>bounds.top+1);
              return {top:el.scrollTop,bottom:el.scrollHeight-el.clientHeight-el.scrollTop,
                row:visible?.getAttribute("data-trajectory-row"),offset:visible?.getBoundingClientRect().top-bounds.top};
            });
            const waitTail=()=>page.waitForFunction(()=>{
              const el=document.querySelector("[data-trajectory-scroll]");
              return el&&el.scrollHeight-el.clientHeight-el.scrollTop<=4;
            },undefined,{timeout:20000});
            await wait(()=>scaleRun.hold?.index===12,30000);
            await page.waitForFunction(()=>Number(document.querySelector("[data-trajectory-loaded-count]")?.getAttribute("data-trajectory-loaded-count"))>40,undefined,{timeout:20000});
            await waitTail();
            const following=await metrics();
            await scroll.evaluate(el=>{el.scrollTop=120;});
            await page.waitForFunction(()=>Math.abs(document.querySelector("[data-trajectory-scroll]")?.scrollTop-120)<=2);
            await page.waitForTimeout(100);
            const anchor=await metrics();
            assert.ok(anchor.bottom>100&&anchor.row,"Reader must be detached from tail");
            scaleRun.hold.release();
            await wait(()=>scaleRun.hold?.index===18,30000);
            await page.waitForTimeout(700);
            const reading=await metrics();
            assert.equal(reading.row,anchor.row,"New commits must not move the reading row");
            assert.ok(Math.abs(reading.offset-anchor.offset)<=2,"Reading anchor must remain at the same pixel offset");
            await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;});
            await waitTail();
            scaleRun.hold.release();
            await wait(()=>scaleRun.hold?.index===23,30000);
            await page.waitForTimeout(700);
            await waitTail();
            const resumed=await metrics();
            console.log(JSON.stringify({phase:"trajectory-live-scroll-anchor",following,anchor,reading,resumed}));
            scaleRun.hold.release();
          }
          const final=await wait(async()=>{
            samples.push(await sample());
            const m=await tail();
            if(["failed","blocked","cancelled"].includes(m?.metadata?.agent?.status))throw Error("Scale status "+m.metadata.agent.status);
            return m?.metadata?.agent?.status==="completed"?m:null;
          },120000);
          const executionMs=performance.now()-started;
          assert.ok(scaleRun.finalSentAt!==null);
          const providerSpanMs=scaleRun.finalSentAt-started;
          const modelIntervals=scaleRun.modelArrivals.slice(2).map((arrival,i)=>arrival-scaleRun.modelArrivals[i+1]);
          const anchors=final.parts.flatMap(p=>p.type==="data"&&p.name==="durable-activity"&&p.value?.kind==="tool"&&p.value?.toolId==="read"?[p.value]:[]);
          assert.equal(anchors.length,scaleCycles);assert.ok(anchors.every(a=>a.status==="completed"));
          assert.equal(scaleRun.calls,scaleCycles+1);assert.equal(posts-postsBefore,1);
          await Promise.all(pending);
          const executionTraffic={...meter};
          let scrollLoadMs=null,detailMs=null,screenshot=null;
          if(observed){
            const pageRows=surface.locator("[data-trajectory-row]");
            await surface.getByText(/^(历史|History) ·/).waitFor({timeout:20000});
            const scroll=surface.locator("[data-trajectory-scroll]");
            await scroll.waitFor();
            assert.equal(await surface.getByRole("button",{name:/^(上一页|Previous|下一页|Next)$/}).count(),0);
            const loaded=()=>surface.locator("[data-trajectory-loaded-count]").evaluate(el=>Number(el.getAttribute("data-trajectory-loaded-count")));
            const pageStart=performance.now();
            // Drive actual scroll events instead of the retired page controls.
            const countBefore=await loaded();
            await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;});
            await page.waitForFunction(()=>Number(document.querySelector("[data-trajectory-loaded-count]")?.getAttribute("data-trajectory-loaded-count"))>40,undefined,{timeout:20000});
            scrollLoadMs=performance.now()-pageStart;
            const loadedAfter=await loaded();
            assert.ok(loadedAfter>=countBefore);
            assert.ok(await pageRows.count()<loadedAfter,"Virtualized DOM must be smaller than the loaded trace");
            await scroll.evaluate(el=>{el.scrollTop=0;});
            await page.waitForFunction(()=>document.querySelector("[data-trajectory-scroll]")?.scrollTop===0);
            await pageRows.first().waitFor();
            console.log(JSON.stringify({phase:"trajectory-continuous-scroll",loadedAfter,rendered:await pageRows.count(),scrollLoadMs}));
            const read=surface.locator("[data-trajectory-row^='tool:']").filter({hasText:"read"}).first();
            await read.waitFor();await read.click();
            const detailStart=performance.now();
            await surface.getByRole("button",{name:/^(记录内容|Recorded content)$/}).first().click();
            await surface.locator("pre").filter({hasText:marker}).waitFor({timeout:20000});
            detailMs=performance.now()-detailStart;
            await surface.getByText(/预览限于 4096 字符|Preview limited to 4,096 characters/).waitFor();
            screenshot=path.join(artifactRoot,"dsk045-scale-"+suffix+".png");
            await page.getByRole("button",{name:/^(最大化工作台|Maximize workspace)$/}).click();
            await page.screenshot({path:screenshot});
            await close();
            const requests=meter.jsonRequests,sse=meter.sseConnections;
            await page.waitForTimeout(1200);
            assert.equal(meter.jsonRequests,requests,"Hidden trajectory kept requesting");
            assert.equal(meter.sseConnections,sse,"Hidden trajectory reconnected");
          }else{
            assert.equal(meter.jsonRequests,0);assert.equal(meter.sseConnections,0);
          }
          const after=await sample();
          assert.equal(after.rows,0);
          await Promise.all(pending);
          reports.push({observed,executionMs,providerSpanMs,modelIntervals,jsonRequestMs,firstScreenMs,scrollLoadMs,detailMs,executionTraffic,totalTraffic:{...meter},
            modelCalls:scaleRun.calls,readCalls:anchors.length,fixtureBytes:Buffer.byteLength(scaleFile),
            before,peak:{dom:Math.max(...samples.map(s=>s.dom)),rows:Math.max(...samples.map(s=>s.rows)),heap:samples.every(s=>s.heap!==null)?Math.max(...samples.map(s=>s.heap)):null},after,screenshot});
        }finally{page.off("request",onRequest);page.off("requestfinished",onFinished);}
      }
      console.log(JSON.stringify({pass:true,phase:"trajectory-renderer-scale",reports}));
      return;
    }
    if(concurrencyMode){
      const titles={A:title,B:otherTitle,C:"C-"+suffix.slice(0,5)};
      const third=await api("/threads","POST",{title:titles.C,agentEnabled:false});
      const rows={A:thread,B:other,C:third};
      const details=label=>api("/threads/"+rows[label].id);
      const tail=async label=>(await details(label)).messages.filter(m=>m.role==="assistant").at(-1);
      const runStatus=async label=>(await tail(label))?.metadata?.agent?.status;
      const button=label=>page.getByRole("button",{name:titles[label],exact:true}).first();
      await page.reload();
      for(const label of ["A","B","C"]){
        await select(titles[label]);
        await page.locator("textarea").last().fill("THREAD-CONCURRENT-"+label+" Reply in plain text.");
        const send=page.getByRole("button",{name:/^(Send|发送)$/});
        await send.waitFor({timeout:30000});
        assert.ok(await send.isEnabled(),"Another thread blocked Send: "+label);
        await send.click();
        await wait(()=>concurrentResponses.has(label),30000);
        await wait(async()=>await button(label).getAttribute("data-run-status")==="running",30000);
      }
      assert.ok([...concurrentResponses.values()].every(x=>!x.closed),"Model streams did not actually overlap");
      assert.equal(posts,3);
      assert.ok(concurrentResponses.get("A").tools>0&&concurrentResponses.get("B").tools>0);
      assert.equal(concurrentResponses.get("C").tools,0);
      console.log(JSON.stringify({phase:"three-overlapping-model-streams",posts,modelRequests:[...concurrentResponses].map(([label,e])=>({label,startedAt:e.startedAt,tools:e.tools}))}));
      const screenshot=path.join(artifactRoot,"dsk040-three-active-"+suffix+".png");
      await page.screenshot({path:screenshot});
      concurrentResponses.get("C").finish();
      await wait(async()=> (await tail("C"))?.content?.includes("Final-C."),30000);
      await wait(async()=>await button("C").getAttribute("data-run-status")==="idle",30000);
      await select(titles.A);
      await wait(async()=> (await runStatus("A"))==="running"&&(await runStatus("B"))==="running",30000);
      await page.reload();
      await select(titles.A);
      await wait(async()=>await button("A").getAttribute("data-run-status")==="running",30000);
      await select(titles.B);
      await wait(async()=>await button("B").getAttribute("data-run-status")==="running",30000);
      await wait(()=>subscriptions>=2,30000);
      assert.equal(posts,3,"Reload must not create another run");
      await select(titles.A);
      const cancel=page.getByRole("button",{name:/^(Stop generating|Stop generation|停止生成|取消生成|Cancel generation|Stop)$/i});
      await cancel.waitFor({timeout:30000});
      await cancel.click();
      await wait(async()=> (await runStatus("A"))==="cancelled",30000);
      assert.equal(await runStatus("B"),"running");
      assert.equal(concurrentResponses.get("B").closed,false);
      concurrentResponses.get("B").finish();
      await wait(async()=> (await runStatus("B"))==="completed",30000);
      await select(titles.B);
      await page.getByText("Final-B.",{exact:false}).first().waitFor({timeout:20000});
      assert.equal(posts,3);
      assert.equal(concurrentResponses.size,3);
      for(const label of ["A","B","C"]){
        const messages=(await details(label)).messages;
        assert.equal(messages.filter(m=>m.role==="user").length,1,label);
        assert.equal(messages.filter(m=>m.role==="assistant").length,1,label);
        assert.ok(!messages.some(m=>m.role==="assistant"&&["A","B","C"].some(otherLabel=>otherLabel!==label&&m.content?.includes("Final-"+otherLabel+"."))),"Cross-thread content: "+label);
      }
      console.log(JSON.stringify({pass:true,phase:"thread-concurrency",model:"loopback protocol fixture",posts,subscriptions,activeOverlap:3,A:await runStatus("A"),B:await runStatus("B"),C:(await tail("C"))?.content,screenshot}));
      return;
    }
    if(strengthMode){
      await page.reload();
      await page.evaluate(()=>location.hash="/settings/agent");
      const defaultSelector=page.getByRole("combobox",{name:/^(Default effort|默认努力程度)$/});
      await defaultSelector.waitFor({timeout:30000});
      await defaultSelector.click();
      await page.getByRole("option",{name:/^(High|高)$/}).click();
      await wait(async()=> (await api("/agent-execution-settings")).strength==="high");
      await page.evaluate(()=>location.hash="/chat");
      const strength=page.getByRole("button",{name:/^(Effort|努力程度)$/});
      await select(title);
      await wait(async()=>/High|高/.test(await strength.textContent()));
      await strength.click();
      await page.getByRole("menuitem",{name:/^(Effort|努力程度) ·/}).click();
      await page.getByRole("menuitem",{name:/^(Low|低)$/}).click();
      await wait(async()=> (await detail()).agentExecutionStrength==="low");
      await select(otherTitle);
      await wait(async()=>/High|高/.test(await strength.textContent()));
      assert.equal((await api("/threads/"+other.id)).agentExecutionStrength,null);
      await select(title);
      await strength.click();
      await page.getByRole("menuitem",{name:/^(Effort|努力程度) ·/}).click();
      await page.getByRole("menuitem",{name:/^(Default|默认) · (High|高)$/}).click();
      await wait(async()=> (await detail()).agentExecutionStrength===null);
      await page.getByRole("button",{name:/新建对话|New conversation|New chat/i}).first().click();
      await wait(async()=>/High|高/.test(await strength.textContent()));
      const before=await api("/threads");
      await strength.click();
      await page.getByRole("menuitem",{name:/^(Effort|努力程度) ·/}).click();
      await page.getByRole("menuitem",{name:/^(Low|低)$/}).click();
      await wait(async()=>/Low|低/.test(await strength.textContent()));
      assert.equal((await api("/threads")).length,before.length,"Draft selection created a thread");
      const prompt="Reply with a short greeting. Do not use tools.";
      await page.locator("textarea").last().fill(prompt);
      await page.getByRole("button",{name:/^(Send|发送)$/}).click();
      const created=await wait(async()=>{
        const rows=await api("/threads");
        const row=rows.find(t=>!before.some(old=>old.id===t.id));
        if(!row)return null;
        const full=await api("/threads/"+row.id);
        const answer=full.messages.filter(m=>m.role==="assistant").at(-1);
        if(answer?.metadata?.agent?.status==="failed"||answer?.metadata?.agent?.status==="blocked")throw Error("Draft send failed");
        return answer?.metadata?.agent?.status==="completed"?{row:full,answer}:null;
      });
      assert.equal(created.row.agentExecutionStrength,"low");
      const run=await api("/agent/runs/"+created.answer.metadata.agent.runId);
      assert.equal(run.status,"completed");
      const db=new DatabaseSync(databasePath,{readOnly:true});
      let nativeEffort;
      try {
        const stored=db.prepare("SELECT runtime_input_json FROM agent_runs WHERE id=? AND thread_id=?").get(run.id,created.row.id);
        nativeEffort=JSON.parse(stored.runtime_input_json).nativeEffort;
      }finally{db.close();}
      assert.equal(nativeEffort.main,"low");
      assert.ok(effortRequests.includes("low"),"Native request missing selected effort");
      assert.equal(posts,1);
      const userBubble=page.locator("[data-uchat-user-bubble]").last();
      await userBubble.waitFor();
      const alignment=await userBubble.evaluate(bubble=>{
        const content=bubble.querySelector("[data-uchat-user-content]");
        const paragraph=content?.querySelector("p");
        if(!paragraph)throw Error("User message paragraph missing");
        const range=document.createRange();range.selectNodeContents(paragraph);
        const text=range.getBoundingClientRect(),rect=bubble.getBoundingClientRect(),inner=content.getBoundingClientRect(),style=getComputedStyle(bubble);
        return {width:rect.width,rowWidth:bubble.parentElement.getBoundingClientRect().width,textWidth:text.width,textLeft:text.left,textRight:text.right,contentRight:inner.right,expectedRight:rect.right-parseFloat(style.paddingRight),contentWidth:inner.width};
      });
      assert.ok(Math.abs(alignment.width-alignment.rowWidth)<2,"User bubble did not fill row");
      assert.ok(Math.abs(alignment.textRight-alignment.expectedRight)<3,"User text is not right aligned: "+JSON.stringify(alignment));
      assert.ok(alignment.contentWidth<alignment.width,"Short message content stretched across the row");
      console.log(JSON.stringify({phase:"user-message-alignment",alignment}));
      const screenshot=path.join(artifactRoot,"g09d-strength-"+suffix+".png");
      await page.screenshot({path:screenshot});
      console.log(JSON.stringify({pass:true,phase:"agent-strength",global:"high",threadOverride:"low",reset:true,draftFirstSend:true,nativeEffort,effortRequests,posts,screenshot}));
      return;
    }
    await page.reload();await select(title);
    await page.locator("textarea").last().fill("Read the workspace file "+filename+" using the read tool and return its exact contents. No writes.");
    await page.getByRole("button",{name:/^(Send|发送)$/}).click();
    const initial=await wait(async()=>{const m=await latest();return m?.metadata?.agent?.runtime==="durable"?m:null;},30000);
    console.log(JSON.stringify({phase:"bound",runId:initial.metadata.agent.runId,messageId:initial.id}));
    const openTrajectory=async()=>{
      const show=page.getByRole("button",{name:/^(显示辅助工作区|Show auxiliary workspace)$/});
      if(await show.isVisible())await show.click();
      await page.getByRole("button",{name:/^(新建工作面向|New workspace surface)$/}).click();
      await page.getByRole("button",{name:/^(打开 执行轨迹|Open Trajectory)$/}).click();
      await page.locator("[data-trajectory-surface]").waitFor();
    };
    const surface=page.locator("[data-trajectory-surface]");
    const expandProcess=async messageId=>{
      const header=page.locator('[data-uchat-message-id="'+messageId+'"] [data-uchat-turn-process]');
      if(await header.count()&&await header.getAttribute("aria-expanded")==="false"){
        await header.click();
        assert.equal(await header.getAttribute("aria-expanded"),"true");
      }
    };
    const inspectActivity=async(messageId,activityId)=>{
      await expandProcess(messageId);
      const anchor=page.locator('[data-uchat-message-id="'+messageId+'"] [data-durable-activity-id="'+activityId+'"]');
      await anchor.getByRole("button",{name:/^(查看执行轨迹|Inspect in trajectory)$/}).first().click();
      await surface.locator('[data-trajectory-detail-row="'+activityId+'"]').waitFor({state:"visible",timeout:20000});
      await surface.locator("pre").filter({hasText:marker}).waitFor({timeout:20000});
    };
    const locateActivity=async(messageId,activityId)=>{
      await surface.getByRole("button",{name:/^(定位聊天活动|Locate in chat)$/}).click();
      await surface.waitFor({state:"detached"});
      await page.waitForFunction(({messageId,activityId})=>{
        const active=document.activeElement;
        return active?.getAttribute("data-durable-activity-id")===activityId&&
          active.closest("[data-uchat-message-id]")?.getAttribute("data-uchat-message-id")===messageId;
      },{messageId,activityId},{timeout:20000});
    };

    if(trajectoryMode){
      await wait(()=>finishObservedTool,20000);
      await openTrajectory();
      await surface.getByText(/^(实时|Live) ·/).waitFor({timeout:20000});
      await surface.locator("[data-trajectory-row^='generation:']").first().waitFor();
      const liveScreenshot=path.join(artifactRoot,"dsk043-live-"+suffix+".png");
      await page.screenshot({path:liveScreenshot});
      finishObservedTool();
      await surface.locator("[data-trajectory-row^='tool:']").filter({hasText:"read"}).first().waitFor({timeout:20000});
      if(navigationMode&&!childMode){
        const read=await wait(async()=>{const m=await latest();return m?.parts.find(p=>p.type==="data"&&p.value?.toolId==="read"&&p.value?.status==="completed")?.value;});
        await inspectActivity(initial.id,read.id);
        await locateActivity(initial.id,read.id);
        await inspectActivity(initial.id,read.id);
        console.log(JSON.stringify({phase:"trajectory-navigation-live",messageId:initial.id,activityId:read.id}));
      }
      await page.getByRole("button",{name:/^(关闭 执行轨迹|Close Trajectory)$/}).click();
      await surface.waitFor({state:"detached"});
      console.log(JSON.stringify({phase:"trajectory-live",liveScreenshot,observedNativeTool:true,closedWithoutCancel:true}));
    }
    let beforeReload;
    let rejectedSubscription=0;
    const liveRow=page.locator('[data-uchat-message-id="'+initial.id+'"]');
    const partial=liveRow.locator('[data-durable-text-id^="partial:"]').filter({hasText:"Read complete."});
    if(finalizationMode){
      await wait(()=>finishObservedTool,20000);
      finishObservedTool();
      await wait(()=>finishObservedAnswer,20000);
      await partial.waitFor({timeout:20000});
      await liveRow.locator("[data-durable-generation-id]").waitFor();
      beforeReload={calls:nativeCalls,text:await partial.innerText(),id:await partial.getAttribute("data-durable-text-id")};
      // Fail the first read-only subscription on a newly hydrated renderer.
      // The original POST and native model stream must remain untouched.
      await page.route("**/agent/runs/*/events",async route=>{
        if(route.request().url().endsWith("/agent/runs/"+initial.metadata.agent.runId+"/events")&&rejectedSubscription===0){
          rejectedSubscription++;
          await route.abort("failed");
        }else await route.continue();
      });
    }
    await select(otherTitle);
    console.log(JSON.stringify({phase:"switched",threadId:other.id}));
    await page.reload();
    const restored=await detail();
    console.log(JSON.stringify({phase:"reload",threadId:thread.id,title:restored.title,runStatus:restored.messages.at(-1)?.metadata?.agent?.status}));
    await select(restored.title);
    if(finalizationMode){
      await wait(()=>rejectedSubscription===1&&subscriptions>=2,20000);
      await partial.waitFor({timeout:20000});
      await liveRow.locator("[data-durable-generation-id]").waitFor();
      assert.equal(await partial.innerText(),beforeReload.text);
      assert.equal(await partial.getAttribute("data-durable-text-id"),beforeReload.id);
      assert.equal(await partial.count(),1);
      assert.equal(nativeCalls,beforeReload.calls);
      assert.equal(posts,1);assert.equal(recoveries,0);
      console.log(JSON.stringify({phase:"uchat-live-reconnect",subscriptions,rejectedSubscription,partialId:beforeReload.id,chars:beforeReload.text.length,nativeCalls,posts,recoveries}));
      finishObservedAnswer();
    }else if(trajectoryMode&&!childMode){
      await wait(()=>finishObservedAnswer&&subscriptions>=1,20000);
      finishObservedAnswer();
    }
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
    let recordedElapsed;
    if(finalizationMode){
      recordedElapsed=final.parts.find(p=>p.type==="data"&&p.value?.kind==="run_outcome")?.value.elapsedMs;
      assert.ok(Number.isSafeInteger(recordedElapsed)&&recordedElapsed>=0);
      await liveRow.locator('[data-durable-elapsed-ms="'+recordedElapsed+'"]').waitFor({timeout:20000});
      assert.equal(await liveRow.locator("[data-durable-generation-id]").count(),0);
      assert.equal(posts,1);assert.equal(recoveries,0);
    }
    assert.equal((await api("/threads/"+other.id)).messages.length,0);
    const screenshot=path.join(artifactRoot,(childMode?"agt-086-child-":"agt-085-fixture-")+suffix+".png");
    if(childMode){
      assert.ok(delegated,"Native delegation was not offered");
      const anchors=final.parts.flatMap(p=>p.type==="data"&&p.name==="durable-activity"?[p.value]:[]);
      const child=anchors.find(a=>a.kind==="child");
      assert.ok(child&&child.status==="completed","Owned native Child did not complete");
      const read=anchors.find(a=>a.kind==="tool"&&a.toolId==="read"&&a.conversationId===child.conversationId);
      assert.ok(read&&read.parentTaskId===child.taskId&&read.status==="completed","Child read ownership mismatch");
      // Host terminal persistence can precede the renderer's terminal frame.
      // Wait for the actual completed disclosure before expanding it.
      const completedHeader=page.locator('[data-uchat-message-id="'+final.id+'"] [data-uchat-turn-process]');
      await completedHeader.waitFor({timeout:20000});
      assert.equal(await completedHeader.getAttribute("aria-expanded"),"false");
      await expandProcess(final.id);
      const group=page.locator("[data-durable-activity-group]").first();
      await group.waitFor();
      const childRow=page.locator('[data-durable-activity-id="'+child.id+'"]');
      await childRow.waitFor();
      const button=childRow.locator("button[aria-expanded]").first();
      if(await button.getAttribute("aria-expanded")==="false")await button.click();
      await childRow.locator('[data-durable-activity-id="'+read.id+'"]').waitFor();
      const visibleOrder=await page.locator("[data-durable-activity-id]").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("data-durable-activity-id")));
      assert.deepEqual(visibleOrder,anchors.filter(a=>a.kind==="tool"||a.kind==="child").map(a=>a.id));
      assert.equal(await page.locator('[data-durable-outcome="answered"]').count(),1);
      await page.screenshot({path:screenshot});
      await button.click();
      assert.equal(await button.getAttribute("aria-expanded"),"false");
      await childRow.locator('[data-durable-activity-id="'+read.id+'"]').waitFor({state:"hidden"});
      assert.equal(await childRow.locator('[data-durable-activity-id="'+read.id+'"]').count(),1);
      await button.click();
      // Narrow the actual renderer viewport. The activity itself may not
      // introduce a horizontal scrollbar, regardless of long tool names.
      const original=page.viewportSize();
      await page.setViewportSize({width:760,height:760});
      await page.waitForTimeout(200);
      const layout=await group.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));
      assert.ok(layout.width>0&&layout.scroll<=layout.width+2,JSON.stringify(layout));
      await page.screenshot({path:path.join(artifactRoot,"agt-086-narrow-"+suffix+".png")});
      if(original)await page.setViewportSize(original);
      console.log(JSON.stringify({phase:"activity-verified",visibleOrder,child:child.id,read:read.id,layout}));
    }
    if(!childMode)await page.screenshot({path:screenshot});
    if(trajectoryMode){
      const openRead=async()=>{
        const read=surface.locator("[data-trajectory-row^='tool:']").filter({hasText:"read"}).first();
        await read.waitFor({timeout:20000});await read.click();
        await surface.getByRole("button",{name:/^(记录内容|Recorded content)$/}).first().click();
        await surface.locator("pre").filter({hasText:marker}).waitFor({timeout:20000});
      };
      const callsBefore=nativeCalls;
      await openTrajectory();await openRead();
      const narrow=path.join(artifactRoot,"dsk043-narrow-"+suffix+".png");
      await page.screenshot({path:narrow});
      await page.getByRole("button",{name:/^(最大化工作台|Maximize workspace)$/}).click();
      await page.locator("[data-workbench-layout='maximized']").waitFor();
      const wide=path.join(artifactRoot,"dsk043-wide-"+suffix+".png");
      await page.screenshot({path:wide});
      await page.getByRole("button",{name:/^(还原工作台|Restore workspace)$/}).click();
      await select(otherTitle);await openTrajectory();
      await surface.getByText(/本页没有智能体执行记录|No recorded agent runs/).waitFor();
      assert.equal(await surface.locator("pre").count(),0);
      await select((await detail()).title);
      await openTrajectory();await openRead();
      await page.getByRole("button",{name:/^(关闭 执行轨迹|Close Trajectory)$/}).click();
      await surface.waitFor({state:"detached"});
      assert.equal(nativeCalls,callsBefore);
      console.log(JSON.stringify({phase:"trajectory-verified",narrow,wide,history:true,threadIsolation:true,extraModelCalls:nativeCalls-callsBefore}));
    }

    await page.reload();await select((await detail()).title);
    await page.getByText(marker,{exact:false}).first().waitFor({timeout:20000});
    assert.deepEqual((await latest()).parts,final.parts);
    if(finalizationMode){
      await liveRow.locator('[data-durable-elapsed-ms="'+recordedElapsed+'"]').waitFor({timeout:20000});
      console.log(JSON.stringify({phase:"uchat-elapsed-history",recordedElapsed,posts,subscriptions,recoveries}));
    }
    if(childMode){
      const child=final.parts.find(p=>p.type==="data"&&p.value?.kind==="child").value;
      const header=page.locator('[data-uchat-message-id="'+final.id+'"] [data-uchat-turn-process]');
      await header.waitFor();
      assert.equal(await header.getAttribute("aria-expanded"),"false");
      await expandProcess(final.id);
      await page.locator('[data-durable-activity-id="'+child.id+'"]').waitFor();
      assert.equal(await page.locator('[data-durable-activity-id="'+child.id+'"] button[aria-expanded]').first().getAttribute("aria-expanded"),"false");
    }
    if(navigationMode){
      const callsBefore=nativeCalls,postsBefore=posts;
      const anchors=final.parts.flatMap(p=>p.type==="data"&&p.name==="durable-activity"?[p.value]:[]);
      const child=anchors.find(a=>a.kind==="child");
      const read=anchors.find(a=>a.kind==="tool"&&a.toolId==="read"&&(!childMode||a.conversationId===child?.conversationId));
      assert.ok(read,"No native read activity");
      if(childMode){
        const parent=page.locator('[data-uchat-message-id="'+final.id+'"] [data-durable-activity-id="'+child.id+'"]');
        const toggle=parent.locator("button[aria-expanded]").first();
        if(await toggle.getAttribute("aria-expanded")==="false")await toggle.click();
      }
      await inspectActivity(final.id,read.id);
      await page.getByRole("button",{name:/^(最大化工作台|Maximize workspace)$/}).click();
      await page.locator("[data-workbench-layout='maximized']").waitFor();
      const navScreenshot=path.join(artifactRoot,"dsk044-navigation-"+suffix+".png");
      await page.screenshot({path:navScreenshot});
      await locateActivity(final.id,read.id);
      await inspectActivity(final.id,read.id);
      await page.getByRole("button",{name:/^(关闭 执行轨迹|Close Trajectory)$/}).click();
      await surface.waitFor({state:"detached"});
      assert.equal(nativeCalls,callsBefore);assert.equal(posts,postsBefore);
      console.log(JSON.stringify({phase:"trajectory-navigation-verified",messageId:final.id,activityId:read.id,conversationId:read.conversationId,child:childMode,extraModelCalls:nativeCalls-callsBefore,extraPosts:posts-postsBefore,screenshot:navScreenshot}));
    }
    assert.equal((await detail()).messages.filter(m=>m.role==="assistant").length,1);
    if(filesMode){
      const subdir=path.join(workspaceRoot,"图形");
      fs.mkdirSync(subdir,{recursive:true});
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="orange"/></svg>';
      fs.writeFileSync(path.join(subdir,"pelican.svg"),svg);
      const link=page.locator("[data-workspace-reference]").first();
      await link.waitFor({timeout:20000});
      await link.click();
      await page.getByRole("tab",{name:filename,exact:true}).waitFor({timeout:20000});
      await page.locator("pre").filter({hasText:marker}).first().waitFor({timeout:20000});
      await page.getByRole("button",{name:"图形",exact:true}).click();
      await page.getByRole("button",{name:"pelican.svg",exact:true}).click();
      const preview=page.getByRole("img",{name:"pelican.svg",exact:true});
      await preview.waitFor({timeout:20000});
      assert.ok(await preview.evaluate(img=>img.complete&&img.naturalWidth===120),"SVG image did not render");
      const filesScreenshot=path.join(artifactRoot,"g08b-workspace-files-"+suffix+".png");
      await page.screenshot({path:filesScreenshot});
      // The isolated Electron process uses the actual preload, IPC handler,
      // Backend authorization and copy code. Only the OS picker is replaced
      // at its boundary, to avoid touching the user's live desktop.
      const destination=path.join(path.dirname(workspaceRoot),"g08b-copy-"+suffix+".txt");
      await electronApp.evaluate(({dialog},p)=>{
        globalThis.__g08bOriginalSave=dialog.showSaveDialog;
        dialog.showSaveDialog=async()=>({canceled:false,filePath:p});
      },destination);
      try{
        await link.click({modifiers:[process.platform==="darwin"?"Meta":"Control"]});
        await wait(()=>fs.existsSync(destination)&&fs.readFileSync(destination,"utf8")===marker+"\n",20000);
      }finally{
        await electronApp.evaluate(({dialog})=>{
          dialog.showSaveDialog=globalThis.__g08bOriginalSave;
          delete globalThis.__g08bOriginalSave;
        });
      }
      // Right-click uses the existing menu system, not a generic shell bridge.
      await link.click({button:"right"});
      await page.getByRole("menuitem",{name:/^(Save as…|另存为…)$/}).waitFor({timeout:10000});
      await page.keyboard.press("Escape");
      console.log(JSON.stringify({phase:"workspace-files-verified",svg:true,tree:true,click:true,saveBytesIdentical:true,osPicker:"test boundary",rightClick:true,screenshot:filesScreenshot}));
    }

    console.log(JSON.stringify({pass:true,model:"loopback fixture",posts,subscriptions,nativeCalls,realRead,runId:initial.metadata.agent.runId,screenshot,historyIdentical:true}));
  }finally{site.closeAllConnections?.();await new Promise(resolve=>site.close(resolve));}
}
