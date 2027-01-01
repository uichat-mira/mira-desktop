import { utilityModel } from "@/language-models/utility-model.js";
import "@/db";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Harness, createRegistry, ReadOnlySession, AssistantEntry, ToolResultEntry, UsageDoc, type Cursor } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { BACKGROUND_CONTEXT as trajectoryContext } from "@earendil-works/chord/context";
import { nativeRunAccounting } from "./accounting";
import { test, expect, vi } from "vitest";
import { createModels, type Model } from "pi-ai-durable";
import { fauxProvider, fauxAssistantMessage, fauxText, fauxThinking } from "pi-ai-durable/providers/faux";
import { readTool } from "@/tools/native/read.tool";
import { threadService } from "@/services/thread.service";
import { agentRunStore } from "../run-store";
import { finishAgentRunControl } from "../run-control";
import { openPreparedDurableMain } from "./candidate";
import { registerDurableFixture, exposure, call, turn, task, marker } from "./durable-test-fixture";

let root: string;
const fixture = registerDurableFixture(value => { root = value; });

// DSK-041: official SQLite storage + readOnly Harness on the original
// isolated fixture DB, after the native driver has closed.
test("trajectory: committed Main/Child inputs, receipts and usage survive a read-only Harness on the original fixture", async () => {
  const spy = vi.spyOn(readTool, "execute");
  const f = await fixture(exposure(["read"],["read"]), [
    turn(call("main-ok","read",{path:"note.txt"})),
    turn(call("main-fail","read",{path:"missing.txt"})),
    turn(call("main-delegate","delegate_task",task)),
    fauxAssistantMessage("Finished.")
  ], [turn(call("child-ok","read",{path:"note.txt"})),fauxAssistantMessage(marker)]);
  try {
    const result = await f.handle.wait();
    expect(result.status).toBe("answered");
    expect(f.modelCalls()).toBe(6);
    expect(spy).toHaveBeenCalledTimes(3);
    await f.handle.close();
    const file = path.join(f.storageRoot,createHash("sha256").update(JSON.stringify([1,f.owner.id])).digest("hex")+".sqlite");
    const hash = () => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const before = hash();
    const fileNamesBefore=fs.readdirSync(f.storageRoot).sort();
    const ctx = trajectoryContext;
    const h = await Harness.open(await openNodeSqliteStorage(file), {models:f.models, registry:createRegistry(), readOnly:true},ctx);
    try {
      expect(h.wake()).toEqual({active:false});
      expect(()=>h.resume()).toThrow(ReadOnlySession);
      const main = await h.conversation(f.handle.conversationId,ctx);
      expect(main).toBeDefined();
      await expect(main!.submit({type:"input",content:"must not run"},ctx)).rejects.toThrow(ReadOnlySession);
      await expect(h.commit(tx=>tx.appendEntry(main!.id,{kind:"test.forbidden"}),ctx)).rejects.toThrow(ReadOnlySession);
      const scanStarted=performance.now();
      const all = await h.commit(async tx=>{
        const conversations = (await tx.scanConversations({},10)).items;
        const entries = [];
        const tasks = [];
        let pages = 0;
        for (const c of conversations) {
          let cursor:Cursor|undefined;
          do {
            const page = await tx.scanEntries({conversationId:c.id,order:"ascending"},2,cursor);
            entries.push(...page.items);
            pages++;
            cursor=page.next;
          } while(cursor!==undefined);
        }
        let cursor:Cursor|undefined;
        do {
          const page=await tx.scanTasks({},2,cursor);
          tasks.push(...page.items);
          cursor=page.next;
        } while(cursor!==undefined);
        return {conversations,entries,tasks,pages};
      },ctx);
      expect(all.conversations).toHaveLength(2);
      expect(all.conversations.find(c=>c.owner)?.owner?.conversationId).toBe(main!.id);
      expect(all.pages).toBeGreaterThan(2);
      const scanMs=performance.now()-scanStarted;
      expect(new Set(all.tasks.map(t=>t.id)).size).toBe(all.tasks.length);
      const tools=all.tasks.filter(t=>t.kind==="pi.tool");
      expect(tools.length).toBe(4);
      expect(tools.every(t=>t.state.status==="terminal" && typeof t.startedAt==="number" && typeof t.endedAt==="number" && t.endedAt>=t.startedAt)).toBe(true);
      const child=all.conversations.find(c=>c.owner)!;
      expect(tools.some(t=>t.id===child.owner?.taskId && t.conversationId===main!.id)).toBe(true);
      expect(new Set(all.entries.map(e=>e.id)).size).toBe(all.entries.length);
      const assistantCalls=all.entries.filter(AssistantEntry.is).flatMap(e=>(e.model??[]).flatMap(m=>m.role==="assistant"?m.content.filter(c=>c.type==="toolCall"):[]));
      expect(assistantCalls).toEqual(expect.arrayContaining([
        expect.objectContaining({id:"main-ok",name:"read",arguments:{path:"note.txt"}}),
        expect.objectContaining({id:"main-fail",name:"read",arguments:{path:"missing.txt"}}),
        expect.objectContaining({id:"child-ok",name:"read",arguments:{path:"note.txt"}})
      ]));
      const receipts=all.entries.filter(ToolResultEntry.is).flatMap(e=>(e.model??[]).filter(m=>m.role==="toolResult"));
      expect(receipts.find(m=>m.toolCallId==="main-ok")?.isError).toBe(false);
      expect(receipts.find(m=>m.toolCallId==="main-fail")?.isError).toBe(true);
      expect(receipts.find(m=>m.toolCallId==="child-ok")?.isError).toBe(false);
      expect(JSON.stringify(receipts.find(m=>m.toolCallId==="main-ok")?.content)).toContain(marker);
      expect(await nativeRunAccounting(h,ctx)).toEqual(result.accounting);
      for(const c of all.conversations) expect(await h.snapshot(UsageDoc,c.id,ctx)).toBeDefined();
      console.log("DSK-041 history fixture",{conversations:all.conversations.length,entries:all.entries.length,pages:all.pages,tasks:all.tasks.length,scanMs,modelCalls:f.modelCalls(),toolCalls:spy.mock.calls.length,committedResponses:result.accounting.committedResponses});
    } finally { await h.close(ctx); }
    // Independent process reads the same original fixture file with no
    // registered provider or task extensions.
    const probe=execFileSync(process.execPath,["--input-type=module","-e",`
      import { Harness,createRegistry,ToolResultEntry } from "@earendil-works/pi-durable";
      import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
      import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
      import { createModels } from "pi-ai-durable";
      const h=await Harness.open(await openNodeSqliteStorage(process.argv[1]),{models:createModels(),registry:createRegistry(),readOnly:true},ctx);
      try{
        const result=await h.commit(async tx=>{
          const cs=(await tx.scanConversations({},10)).items;
          const entries=(await Promise.all(cs.map(c=>tx.scanEntries({conversationId:c.id,order:"ascending"},128)))).flatMap(p=>p.items);
          return {conversations:cs.length,entries:entries.length,receipts:entries.filter(ToolResultEntry.is).length,wake:h.wake()};
        },ctx);
        console.log(JSON.stringify(result));
      }finally{await h.close(ctx);}
    `,file],{cwd:path.resolve(process.cwd()),encoding:"utf8",timeout:5000});
    expect(JSON.parse(probe)).toEqual({conversations:2,entries:16,receipts:4,wake:{active:false}});
    console.log("DSK-041 independent process original",probe.trim());
    expect(hash()).toBe(before);
    expect(fs.readdirSync(f.storageRoot).sort()).toEqual(fileNamesBefore);
    expect(f.modelCalls()).toBe(6);
    expect(spy).toHaveBeenCalledTimes(3);
    // The native file is retained independently of the application thread.
    expect(threadService.deleteThread(f.owner.threadId,1)).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
    expect(hash()).toBe(before);
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id,f.lease.leaseId);
    spy.mockRestore();
  }
}, 20000);

// DSK-042 exercises the actual Host admission, native driver, authenticated
// HTTP read surface and reopened original storage, not a fabricated trace.
test("trajectory HTTP: live parallel runs, paged Main/Child facts, original history, denied access and detached observer",async()=>{
  const {startDurableChat,cancelDurableChat,activeTrajectorySource}=await import("./chat-transport");
  const {observeTrajectory}=await import("./trajectory-service");
  const {default:Fastify}=await import("fastify");
  const {default:agentRoutes}=await import("../routes");
  const {sendRouteError}=await import("@/utils/route-errors");
  const {createLocalLoginAccessToken}=await import("@/db/auth.db");
  const {userRepository}=await import("@/db/repositories");
  const {getRequiredRemoteScope}=await import("@/services/remote-device-auth.service");
  const {cloudLocalRequestAuthority,CLOUD_INTERNAL_REQUEST_HEADER}=await import("@/services/cloud-local-request-authority.service");
  const {tailscaleRemoteAccessRepository}=await import("@/db/repositories/tailscale-remote-access.repository");
  const {cloudRemoteAccessMode}=await import("@/services/cloud-remote-access-mode.service");
  const prev=process.env.MIRA_AGENT_RUNTIME,prevRoot=process.env.UI_CHAT_DATABASE_DIR;
  process.env.MIRA_AGENT_RUNTIME="durable";process.env.UI_CHAT_DATABASE_DIR=root;
  const app=Fastify();app.setErrorHandler(sendRouteError);await app.register(agentRoutes);
  const admin=userRepository.findById(1)!;
  const other=userRepository.create({username:"trace-other-"+crypto.randomUUID(),passwordHash:"fixture",role:"user",isActive:true});
  const headers={authorization:"Bearer "+createLocalLoginAccessToken(admin)},foreign={authorization:"Bearer "+createLocalLoginAccessToken(other)};
  const title=vi.spyOn(utilityModel,"generateText").mockResolvedValue("Fixture title");
  const release=Promise.withResolvers<void>(),releaseB=Promise.withResolvers<void>();
  const atEnd=Promise.withResolvers<void>(),atB=Promise.withResolvers<void>();
  const main=fauxProvider({provider:"trajectory-main"}),child=fauxProvider({provider:"trajectory-child"}),b=fauxProvider({provider:"trajectory-other"});
  const models=createModels();for(const p of [main,child,b])models.setProvider(p.provider);
  main.setResponses([
    fauxAssistantMessage([fauxThinking("PRIVATE_REASONING"),fauxText("Public work. "),call("read-a","read",{path:"note.txt"})],{stopReason:"toolUse"}),
    turn(call("read-error","read",{path:"missing.txt"})),
    turn(call("delegate-a","delegate_task",task)),
    async()=>{atEnd.resolve();await release.promise;return fauxAssistantMessage("A complete.");}
  ]);
  child.setResponses([turn(call("child-read","read",{path:"note.txt"})),fauxAssistantMessage("PRIVATE_CHILD_REPORT "+marker)]);
  b.setResponses([async()=>{atB.resolve();await releaseB.promise;return fauxAssistantMessage("ONLY_OTHER_THREAD");}]);
  const fixtureText=marker+"\npassword: SYNTHETIC_TRAJECTORY_VALUE";
  fs.writeFileSync(path.join(root,"note.txt"),fixtureText);
  const spy=vi.spyOn(readTool,"execute");
  function start(provider:typeof main){
    const thread=threadService.createThread({userId:1,title:"Trajectory fixture"});
    const parent=threadService.createMessage(thread.id,1,{role:"user",content:"Fixture",parts:[{type:"text",text:"Fixture"}]});
    const model={provider:provider.getModel().provider,modelId:provider.getModel().id};
    const childModel={provider:child.getModel().provider,modelId:child.getModel().id};
    const sourceModel={...provider.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">;
    const run=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:crypto.randomUUID(),parentId:parent.id,goalText:"Fixture",runtimeInput:{messages:[{role:"user",content:"Fixture"}],workspaceRoot:root}},(input,options)=>
      openPreparedDurableMain(input,{...options,skills:false},{models,model,sourceModel,childModel},async()=>({toolExposure:exposure(["read"],["read"])})));
    run.stream.resume();return {thread,run,scope:{userId:1,threadId:thread.id,runId:run.run.id},url:"/threads/"+thread.id+"/trajectory/runs/"+run.run.id};
  }
  const A=start(main),B=start(b);
  const signals:string[]=[];
  let listener:ReturnType<typeof observeTrajectory>|undefined,detached:ReturnType<typeof observeTrajectory>|undefined;
  const get=(url:string,h=headers)=>app.inject({url,headers:h});
  const pages=async(url:string,conversationId=1)=>{
    const rows:import("@ui-chat-mira/core/trajectory").TrajectoryRow[]=[];
    let after:number|undefined,source:string|undefined,bytes=0,steps=0;
    do {
      const res=await get(url+"?conversationId="+conversationId+"&limit=2"+(after===undefined?"":"&after="+after));
      expect(res.statusCode,res.body).toBe(200);
      const page=res.json().data as import("@ui-chat-mira/core/trajectory").TrajectoryPage;
      expect(page.rows.length).toBeLessThanOrEqual(2);
      expect(page.nextAfter===undefined||page.nextAfter>(after??0)).toBe(true);
      bytes+=Buffer.byteLength(res.body);rows.push(...page.rows);source=page.source;after=page.nextAfter;
      expect(++steps).toBeLessThan(80);
    }while(after!==undefined);
    expect(new Set(rows.map(x=>x.id)).size).toBe(rows.length);
    expect(rows.map(x=>x.order)).toEqual(rows.map(x=>x.order).sort((a,b)=>a-b));
    return {rows,source,bytes,steps};
  };
  try{
    await Promise.all([atEnd.promise,atB.promise]);
    for(let i=0;i<100&&(!activeTrajectorySource(A.run.run)||!activeTrajectorySource(B.run.run));i++)await new Promise(r=>setTimeout(r,10));
    expect(activeTrajectorySource(A.run.run)).toBeTruthy();expect(activeTrajectorySource(B.run.run)).toBeTruthy();
    const listing=await get("/threads/"+A.thread.id+"/trajectory/runs");
    expect(listing.statusCode,listing.body).toBe(200);
    expect(listing.json().data.runs).toEqual([expect.objectContaining({runId:A.run.run.id})]);
    const live=await pages(A.url);expect(live.source).toBe("live");
    const childRow=live.rows.find(r=>r.kind==="child")!;
    expect(childRow).toBeDefined();
    const childPage=await pages(A.url,childRow.conversationId);
    expect(childPage.rows.some(r=>r.kind==="tool"&&r.toolId==="read"&&r.parentTaskId===childRow.parentTaskId)).toBe(true);
    expect(JSON.stringify([live,childPage])).not.toMatch(/PRIVATE_REASONING|PRIVATE_CHILD_REPORT|ONLY_OTHER_THREAD/);
    const read=live.rows.find(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="completed")!;
    const failed=live.rows.find(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="failed")!;
    expect(read).toBeDefined();expect(failed).toBeDefined();
    const detailUrl=A.url+"/rows/"+read.id+"?conversationId=1";
    const detail=await get(detailUrl);expect(detail.statusCode,detail.body).toBe(200);
    expect(detail.json().data.arguments.preview).toContain("note.txt");
    expect(detail.json().data.result.preview).toContain(marker);
    expect(detail.json().data.result.preview).toContain("password: SYNTHETIC_TRAJECTORY_VALUE");
    expect(detail.json().data.result.state).toBe("available");
    expect((await get(detailUrl,foreign)).statusCode).toBe(404);
    expect((await get(A.url+"/rows/"+failed.id+"?conversationId=1")).json().data.row.status).toBe("failed");
    expect((await get(A.url,foreign)).statusCode).toBe(404);
    expect((await get(A.url.replace(A.thread.id,B.thread.id))).statusCode).toBe(404);
    expect((await get(A.url+"?conversationId=999999")).statusCode).toBe(404);
    expect((await get(A.url+"?limit=41")).statusCode).toBe(400);
    expect((await get(A.url+"/rows/"+read.id+"?conversationId="+childRow.conversationId)).statusCode).toBe(404);
    expect((await app.inject({url:A.url})).statusCode).toBe(401);
    for(const url of [A.url,A.url+"/events",detailUrl,"/threads/"+A.thread.id+"/trajectory/runs"]){
      expect(getRequiredRemoteScope("GET",url)).toBeNull();
      expect(cloudLocalRequestAuthority.issue({owner:admin,accountId:"a",hostId:"h",mobileDeviceId:"m",revision:1,scopes:["agent:read","threads:read"]},"GET",url)).toBeNull();
      expect((await app.inject({url,headers:{[CLOUD_INTERNAL_REQUEST_HEADER]:"invalid"}})).statusCode).toBe(403);
    }
    cloudRemoteAccessMode.applyNativeSessionState("signed_out");
    const deviceId="trace-"+crypto.randomUUID(),credential="mira_device_"+deviceId+".fixture";
    tailscaleRemoteAccessRepository.createDevice({id:deviceId,userId:1,name:"Fixture",platform:"android",permissions:["agent:read","threads:read"],tokenHash:createHash("sha256").update(credential).digest("hex"),createdAt:new Date().toISOString()});
    expect((await get(A.url,{authorization:"Bearer "+credential})).statusCode).toBe(403);
    // Real loopback HTTP transport: abort an SSE viewer after receiving the
    // ready signal while both native drivers remain active.
    const address=await app.listen({host:"127.0.0.1",port:0});
    const controller=new AbortController();
    try {
      const response=await fetch(address+A.url+"/events",{headers,signal:controller.signal});
      expect(response.status).toBe(200);
      const reader=response.body!.getReader();
      const first=await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain('"kind":"ready"');
      controller.abort();
      await reader.cancel().catch(()=>{});
    } finally {controller.abort();}
    expect(activeTrajectorySource(A.run.run)).toBeTruthy();
    expect(activeTrajectorySource(B.run.run)).toBeTruthy();
    detached=observeTrajectory(A.scope);detached.resume();detached.destroy();
    listener=observeTrajectory(A.scope);listener.on("data",b=>signals.push(String(b)));
    const end=new Promise<void>(resolve=>listener!.once("end",resolve));
    release.resolve();await A.run.settled;await end;
    expect(signals.join("")).toContain('"kind":"closed"');
    expect(signals.join("")).toMatch(/"kind":"changed"|"kind":"closed","seq":/);
    expect(signals.join("")).toContain(A.run.run.id);
    expect(signals.join("")).not.toContain(B.run.run.id);
    const history=await pages(A.url);expect(history.source).toBe("history");
    expect(history.rows.some(r=>r.textPreview==="A complete.")).toBe(true);
    expect(history.rows.find(r=>r.id===read.id)).toEqual(read);
    const historicalDetail=await get(detailUrl);expect(historicalDetail.json().data).toEqual(detail.json().data);
    expect((await get(A.url+"/events")).body).toContain('"kind":"closed"');
    expect((await pages(B.url)).source).toBe("live");
    expect(main.state.callCount).toBe(4);expect(child.state.callCount).toBe(2);expect(b.state.callCount).toBe(1);expect(spy).toHaveBeenCalledTimes(3);
    const file=path.join(root,"durable-chat-candidate",createHash("sha256").update(JSON.stringify([1,A.run.run.id])).digest("hex")+".sqlite");
    expect(fs.existsSync(file)).toBe(true);
    const hash=createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    threadService.deleteMessage(A.run.run.assistantMessageId!,1);
    expect((await get(A.url)).statusCode).toBe(404);
    expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(hash);
    console.log("DSK-042 trajectory evidence",{rootRows:history.rows.length,childRows:childPage.rows.length,pages:history.steps,payloadBytes:history.bytes,modelCalls:main.state.callCount+child.state.callCount+b.state.callCount,readCalls:spy.mock.calls.length});
  }finally{
    detached?.destroy();listener?.destroy();release.resolve();releaseB.resolve();
    await Promise.allSettled([A.run.settled,B.run.settled]);
    await app.close();title.mockRestore();spy.mockRestore();
    if(prev===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=prev;
    if(prevRoot===undefined)delete process.env.UI_CHAT_DATABASE_DIR;else process.env.UI_CHAT_DATABASE_DIR=prevRoot;
  }
},30000);

// DSK-045: same deterministic native workload with and without a visible
// reader. Measure, do not impose an invented machine-specific latency SLA.
test("trajectory scale: paired native executions, bounded live/history pages and large results",async()=>{
  const {startDurableChat,activeTrajectorySource,cancelDurableChat}=await import("./chat-transport");
  const {default:Fastify}=await import("fastify");
  const {default:agentRoutes}=await import("../routes");
  const {sendRouteError}=await import("@/utils/route-errors");
  const {createLocalLoginAccessToken}=await import("@/db/auth.db");
  const {userRepository}=await import("@/db/repositories");
  type Page=import("@ui-chat-mira/core/trajectory").TrajectoryPage;
  type Row=import("@ui-chat-mira/core/trajectory").TrajectoryRow;
  type Detail=import("@ui-chat-mira/core/trajectory").TrajectoryDetail;
  const previous=process.env.MIRA_AGENT_RUNTIME,previousRoot=process.env.UI_CHAT_DATABASE_DIR;
  process.env.MIRA_AGENT_RUNTIME="durable";process.env.UI_CHAT_DATABASE_DIR=root;
  const app=Fastify();app.setErrorHandler(sendRouteError);await app.register(agentRoutes);
  const headers={authorization:"Bearer "+createLocalLoginAccessToken(userRepository.findById(1)!)};
  const address=await app.listen({host:"127.0.0.1",port:0});
  const title=vi.spyOn(utilityModel,"generateText").mockResolvedValue("Scale fixture");
  const spy=vi.spyOn(readTool,"execute");
  const cycles=48;
  const contents=Array.from({length:128},(_,i)=>String(i).padStart(3,"0")+": "+"0123456789abcdef".repeat(8)).join("\n");
  fs.writeFileSync(path.join(root,"large.txt"),contents);
  const memory=()=>{const m=process.memoryUsage();return {rss:m.rss,heapUsed:m.heapUsed,external:m.external};};
  const measure=async<T>(url:string)=>{
    const start=performance.now();
    const response=await fetch(address+url,{headers,signal:AbortSignal.timeout(10000)});
    const raw=await response.text();
    expect(response.status,raw.slice(0,300)).toBe(200);
    return {data:JSON.parse(raw).data as T,bytes:Buffer.byteLength(raw),ms:performance.now()-start};
  };
  async function paired(observed:boolean){
    const main=fauxProvider({provider:"scale-main"});
    const models=createModels();models.setProvider(main.provider);
    const model={provider:main.getModel().provider,modelId:main.getModel().id};
    const sourceModel={...main.getModel(),api:"openai-completions",input:["text"]} as Model<"openai-completions">;
    const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
    let base="",liveRequests=0,liveBytes=0,signalBytes=0,signals=0;
    const livePageMs:number[]=[],liveDetailMs:number[]=[];
    const initialMemory=memory(),samples=[initialMemory];
    // The same 48-read workload must survive native compaction, which
    // dispatches its own model requests. Summary calls must not consume
    // a scripted generation response or introduce an extra tool call.
    let generations=0,summaryCalls=0;
    main.setResponses(Array.from({length:3*(cycles+1)},()=>async ctx=>{
      if(ctx.messages.some(m=>m.role==="system"&&typeof m.content==="string"&&m.content.includes("context summarization assistant"))){
        summaryCalls++;
        return fauxAssistantMessage("Preserve the goal to read large.txt repeatedly and the committed read evidence.");
      }
      const i=generations++;
      if(i===0){entered.resolve();await release.promise;}
      if(observed&&i%6===0){
        const page=await measure<Page>(base+"?limit=40");
        expect(page.data.source).toBe("live");
        liveRequests++;liveBytes+=page.bytes;livePageMs.push(page.ms);
        const row=page.data.rows.find(r=>r.kind==="tool"&&r.status==="completed");
        if(row){
          const detail=await measure<Detail>(base+"/rows/"+row.id+"?conversationId=1");
          liveRequests++;liveBytes+=detail.bytes;liveDetailMs.push(detail.ms);
          expect(detail.data.result.preview).toHaveLength(4096);
          expect(detail.data.result.truncated).toBe(true);
        }
      }
      samples.push(memory());
      return i===cycles?fauxAssistantMessage("Scale complete."):turn(call("scale-"+i,"read",{path:"large.txt"}));
    }));
    const thread=threadService.createThread({userId:1,title:"Scale fixture"});
    const parent=threadService.createMessage(thread.id,1,{role:"user",content:"Read fixture repeatedly",parts:[{type:"text",text:"Read fixture repeatedly"}]});
    const beforeCalls=spy.mock.calls.length;
    const run=startDurableChat({threadId:thread.id,userId:1,assistantMessageId:crypto.randomUUID(),parentId:parent.id,goalText:"Scale fixture",runtimeInput:{messages:[{role:"user",content:"Read fixture repeatedly"}],workspaceRoot:root}},(input,options)=>
      openPreparedDurableMain(input,{...options,child:false,skills:false},{models,model,sourceModel},async()=>({toolExposure:exposure(["read"],["read"])})));
    run.stream.resume();base="/threads/"+thread.id+"/trajectory/runs/"+run.run.id;
    const controller=new AbortController();
    let consume:Promise<void>|undefined;
    try{
      await entered.promise;
      for(let i=0;i<100&&!activeTrajectorySource(run.run);i++)await new Promise(r=>setTimeout(r,10));
      expect(activeTrajectorySource(run.run)).toBeTruthy();
      if(observed){
        const response=await fetch(address+base+"/events",{headers,signal:controller.signal});
        expect(response.status).toBe(200);
        const reader=response.body!.getReader(),decoder=new TextDecoder();
        const first=await reader.read();
        expect(decoder.decode(first.value)).toContain('"kind":"ready"');
        signalBytes+=first.value!.byteLength;signals++;
        consume=(async()=>{
          try{while(true){const result=await reader.read();if(result.done)break;signalBytes+=result.value.byteLength;signals+=(decoder.decode(result.value).match(/data: /g)??[]).length;}}
          finally{reader.releaseLock();}
        })();
      }
      const started=performance.now();
      release.resolve();await run.settled;await consume;
      const executionMs=performance.now()-started;
      expect(agentRunStore.get(run.run.id)?.status).toBe("completed");
      expect(generations).toBe(cycles+1);
      expect(summaryCalls).toBeGreaterThan(0);
      expect(main.state.callCount).toBe(cycles+1+summaryCalls);
      expect(spy.mock.calls.length-beforeCalls).toBe(cycles);
      const rows:Row[]=[],pageMs:number[]=[],payloads:number[]=[];
      let after:number|undefined;
      do{
        const page=await measure<Page>(base+"?limit=40"+(after===undefined?"":"&after="+after));
        expect(page.data.source).toBe("history");expect(page.data.rows.length).toBeLessThanOrEqual(40);
        expect(page.data.nextAfter===undefined||page.data.nextAfter>(after??0)).toBe(true);
        rows.push(...page.data.rows);pageMs.push(page.ms);payloads.push(page.bytes);after=page.data.nextAfter;
        expect(pageMs.length).toBeLessThan(100);
      }while(after!==undefined);
      expect(new Set(rows.map(r=>r.id)).size).toBe(rows.length);
      expect(rows.map(r=>r.order)).toEqual(rows.map(r=>r.order).sort((a,b)=>a-b));
      const reads=rows.filter(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="completed");
      expect(reads).toHaveLength(cycles);
      expect(rows.some(r=>r.textPreview==="Scale complete.")).toBe(true);
      const msg=threadService.getMessageById(run.run.assistantMessageId!,1)!;
      const chatReads=msg.parts.filter(p=>p.type==="data"&&p.name==="durable-activity"&&(p.value as {kind?:string;toolId?:string}).kind==="tool"&&(p.value as {toolId?:string}).toolId==="read");
      expect(chatReads).toHaveLength(cycles);
      const file=path.join(root,"durable-chat-candidate",createHash("sha256").update(JSON.stringify([1,run.run.id])).digest("hex")+".sqlite");
      const originalHash=createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      const details=[];
      for(const row of [reads[0],reads[Math.floor(reads.length/2)],reads.at(-1)!]){
        const target=await measure<Page>(base+"?limit=40&after="+(row.order-1));
        expect(target.data.rows[0]).toEqual(row);
        const d=await measure<Detail>(base+"/rows/"+row.id+"?conversationId=1");
        expect(d.data.result.preview).toContain("0123456789abcdef");
        expect(d.data.result.preview).toHaveLength(4096);expect(d.data.result.truncated).toBe(true);
        details.push({position:row.order,seekMs:target.ms,seekBytes:target.bytes,ms:d.ms,bytes:d.bytes});
      }
      // Repeat independent history opens to probe retention/file release.
      for(let i=0;i<12;i++)await measure<Detail>(base+"/rows/"+reads.at(-1)!.id+"?conversationId=1");
      expect(createHash("sha256").update(fs.readFileSync(file)).digest("hex")).toBe(originalHash);
      expect(generations).toBe(cycles+1);
      expect(summaryCalls).toBeGreaterThan(0);
      expect(main.state.callCount).toBe(cycles+1+summaryCalls);
      expect(spy.mock.calls.length-beforeCalls).toBe(cycles);
      const missing=file+".isolated-missing";
      fs.renameSync(file,missing);
      try{
        const response=await fetch(address+base,{headers});
        expect(response.status).toBe(409);await response.text();
        expect(fs.existsSync(file)).toBe(false);
      }finally{fs.renameSync(missing,file);}
      const peak=Object.fromEntries(Object.keys(initialMemory).map(k=>[k,Math.max(...samples.map(m=>m[k as keyof typeof m]))]));
      return {observed,executionMs,modelCalls:main.state.callCount,summaryCalls,generations,readCalls:cycles,fixtureBytes:Buffer.byteLength(contents),
        nativeBytes:fs.statSync(file).size,rows:rows.length,pages:pageMs.length,pageMs,payloads,details,
        liveRequests,liveBytes,livePageMs,liveDetailMs,signalBytes,signals,initialMemory,peak,afterMemory:memory()};
    }finally{
      release.resolve();controller.abort();await consume?.catch(()=>{});
      if(agentRunStore.get(run.run.id)?.status==="running")await cancelDurableChat(run.run,1).catch(()=>{});
      await run.settled.catch(()=>{});
    }
  }
  try{
    const closed=await paired(false),opened=await paired(true);
    expect(opened.rows).toBe(closed.rows);expect(opened.modelCalls).toBe(closed.modelCalls);
    expect(opened.readCalls).toBe(closed.readCalls);expect(opened.liveRequests).toBeGreaterThan(0);
    console.log("DSK-045 paired scale "+JSON.stringify({closed,opened}));
  }finally{
    await app.close();title.mockRestore();spy.mockRestore();
    if(previous===undefined)delete process.env.MIRA_AGENT_RUNTIME;else process.env.MIRA_AGENT_RUNTIME=previous;
    if(previousRoot===undefined)delete process.env.UI_CHAT_DATABASE_DIR;else process.env.UI_CHAT_DATABASE_DIR=previousRoot;
  }
},120000);
