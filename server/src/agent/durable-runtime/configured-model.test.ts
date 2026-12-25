import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import {beforeEach,afterEach,afterAll,test,expect,vi} from "vitest";

const attachmentFixture=vi.hoisted(()=>{
  const previous=process.env.UI_CHAT_ATTACHMENTS_DIR;
  const root=process.cwd()+"/../.test-artifact/agt-090/attachment-test-"+process.pid;
  process.env.UI_CHAT_ATTACHMENTS_DIR=root;
  return {previous,root};
});
afterAll(()=>{
  fs.rmSync(attachmentFixture.root,{recursive:true,force:true});
  if(attachmentFixture.previous===undefined)delete process.env.UI_CHAT_ATTACHMENTS_DIR;else process.env.UI_CHAT_ATTACHMENTS_DIR=attachmentFixture.previous;
});
import {resetDatabaseClients,getSqlite} from "@/db";
import { fixtureMainModel, fixtureLanguageModelProvider } from "@/test-support/language-model-fixture";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import {createTimestampedTestArtifactPath} from "@/test-support/artifacts";
import {resolveDurableMainModel,preflightConfiguredDurableChat} from "./configured-model";

const priorDb=process.env.DATABASE_URL;
let root:string;
beforeEach(()=>{
  root=createTimestampedTestArtifactPath("durable","configured-model");
  fs.mkdirSync(root,{recursive:true});
  process.env.DATABASE_URL="file:"+path.join(root,"application.sqlite");
  resetDatabaseClients();getSqlite().exec("CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(1),(2)");
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET","disposable-fixture-secret-for-native-runtime-only");
});
afterEach(()=>{
  resetDatabaseClients();vi.unstubAllEnvs();
  if(priorDb===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=priorDb;
  fs.rmSync(root,{recursive:true,force:true});
});
const connect = (endpoint:string,id:string) => fixtureMainModel(1,endpoint,id);

test("Main and Child share the explicit account binding, and overrides reach actual Pi wire",async()=>{
  const received:Array<{url:string|undefined,body:Record<string,unknown>,auth:string|undefined}>=[];
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",chunk=>raw+=chunk);req.on("end",()=>{
      const body=JSON.parse(raw);received.push({url:req.url,body,auth:req.headers.authorization});
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const base={id:"native-fixture",object:"chat.completion.chunk",created:1,model:body.model};
      const chunk=(delta:object,finish_reason:string|null)=>res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+"\n\n");
      chunk({role:"assistant",content:"Fixture answer"},null);chunk({},"stop");
      res.write("data: "+JSON.stringify({...base,choices:[],usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(resolve=>endpoint.listen(0,"127.0.0.1",resolve));
  try{
    const url="http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/custom/v1";
    const c=fixtureLanguageModelProvider(1,url,["fixture-main","fixture-utility"]);
    agentLanguageModelBindings.set(1,"main",{binding:{providerId:c.id,modelId:"fixture-main"}});
    agentLanguageModelBindings.set(1,"utility",{binding:{providerId:c.id,modelId:"fixture-utility"}});
    const selection=resolveDurableMainModel(1,true,{maxTokens:123,temperature:0.2,topP:0.55,frequencyPenalty:0.6,presencePenalty:0.7});
    expect(selection.model).toEqual(selection.childModel);
    const model=selection.sourceModel;
    expect(model.id).toBe("fixture-main");expect(model.maxTokens).toBe(123);
    const context={systemPrompt:"Fixture",messages:[{role:"user" as const,content:"Answer briefly",timestamp:0}]};
    for(const ref of [selection.model,selection.childModel!]){
      const answer=await selection.models.completeSimple(selection.models.getModel(ref.provider,ref.modelId)!,context);
      expect(answer.stopReason).toBe("stop");expect(answer.usage.totalTokens).toBe(16);
    }
    expect(received).toHaveLength(2);
    for(const req of received){
      expect(req.url).toBe("/custom/v1/chat/completions");expect(req.auth).toBe("Bearer fixture-only");
      expect(req.body).toMatchObject({model:"fixture-main",temperature:0.2,top_p:0.55,frequency_penalty:0.6,presence_penalty:0.7});
      expect(req.body.max_tokens??req.body.max_completion_tokens).toBe(123);
    }
    const auto = resolveDurableMainModel(1);
    await auto.models.completeSimple(auto.sourceModel,context);
    expect(received[2].body).not.toHaveProperty("max_tokens");
    expect(received[2].body).not.toHaveProperty("max_completion_tokens");
    const changed=resolveDurableMainModel(1,true,{maxTokens:123,temperature:0.2,topP:0.56,frequencyPenalty:0.6,presencePenalty:0.7});
    expect(changed.model.provider).not.toBe(selection.model.provider);
    expect(changed.childModel).toEqual(changed.model);
    const {name,endpoint:base,protocol,models} = c;
    languageModelProviders.update(1,c.id,{name,endpoint:base,protocol,models:models.map(m=>({...m,contextWindow:131072,maxTokens:65536}))});
    const custom = resolveDurableMainModel(1);
    expect(custom.sourceModel.contextWindow).toBe(131072);
    await custom.models.completeSimple(custom.sourceModel,context);
    expect(received[3].body.max_tokens ?? received[3].body.max_completion_tokens).toBe(65536);
    const thinkingLevelMap = {minimal:null,low:null,medium:null,high:"strong",xhigh:null,max:null};
    languageModelProviders.update(1,c.id,{name,endpoint:base,protocol,models:models.map(m=>({...m,reasoning:true,thinkingLevelMap}))});
    const mapped = resolveDurableMainModel(1);
    expect(mapped.effort.levels).toEqual(["off","high"]);
    await mapped.models.completeSimple(mapped.sourceModel,context,{reasoning:"high"});
    expect(received[4].body.reasoning_effort).toBe("strong");
    await mapped.models.completeSimple(mapped.sourceModel,context);
    expect(received[5].body).not.toHaveProperty("reasoning_effort");
    expect(()=>resolveDurableMainModel(2)).toThrow("Main model is not configured");
  }finally{endpoint.closeAllConnections?.();await new Promise<void>(resolve=>endpoint.close(()=>resolve()));}
},20000);

test("unknown Responses output is omitted and unknown Claude requires a configured limit", async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    bodies.push(JSON.parse(raw));
    res.writeHead(400, {"Content-Type":"application/json"});
    res.end(JSON.stringify({error:{message:"wire inspection only"}}));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  try {
    const url = "http://127.0.0.1:" + (server.address() as {port:number}).port;
    const send = async () => {
      const binding = resolveDurableMainModel(1);
      await binding.models.completeSimple(binding.sourceModel, {
        messages:[{role:"user",content:"Fixture",timestamp:0}],
      }, {maxRetries:0});
    };
    fixtureMainModel(1,url+"/v1","unknown-responses","openai-responses");
    await send();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty("max_output_tokens");
    const c = fixtureMainModel(1,url,"unknown-claude","anthropic-messages");
    expect(() => resolveDurableMainModel(1)).toThrow(/maximum output tokens/);
    languageModelProviders.update(1,c.id,{name:c.name,endpoint:c.endpoint,protocol:c.protocol,
      models:c.models.map(m=>({...m,maxTokens:65536}))});
    await send();
    expect(bodies[1]?.max_tokens).toBe(65536);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
});

test("actual Pi AI streaming survives total duration beyond idle limit, then bounds a stalled body",async()=>{
  let requests=0,closedStall=false;
  const endpoint=http.createServer((req,res)=>{
    req.resume();req.on("end",()=>{
      const mode=++requests;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const base={id:"idle-fixture",object:"chat.completion.chunk",created:1,model:"idle-fixture"};
      const chunk=(delta:object,finish_reason:string|null)=>res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+"\n\n");
      chunk({role:"assistant",content:"First"},null);
      if(mode===2){res.on("close",()=>{closedStall=true;});return;}
      let n=0;
      const progress=setInterval(()=>{
        if(++n===9){clearInterval(progress);chunk({},"stop");res.end("data: [DONE]\n\n");}
        else chunk({content:"."},null);
      },75);
      res.on("close",()=>clearInterval(progress));
    });
  });
  await new Promise<void>((resolve,reject)=>{endpoint.once("error",reject);endpoint.listen(0,"127.0.0.1",resolve);});
  try{
    connect("http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1","idle-fixture");
    const binding=resolveDurableMainModel(1),model=binding.models.getModel(binding.model.provider,binding.model.modelId)!;
    const context={messages:[{role:"user" as const,content:"Fixture",timestamp:0}]};
    const start=Date.now();
    const healthy=await binding.models.completeSimple(model,context,{timeoutMs:500,maxRetries:0,signal:AbortSignal.timeout(5000)});
    expect(healthy.stopReason).toBe("stop");expect(Date.now()-start).toBeGreaterThan(500);
    const stalled=await binding.models.completeSimple(model,context,{timeoutMs:500,maxRetries:0,signal:AbortSignal.timeout(5000)});
    expect(stalled.stopReason).toBe("error");
    expect(stalled.errorMessage).toMatch(/idle timeout after 500ms/i);
    await vi.waitFor(()=>expect(closedStall).toBe(true));
    expect(requests).toBe(2);
  }finally{endpoint.closeAllConnections();await new Promise<void>(r=>endpoint.close(()=>r()));}
},15000);

test("retired skill directives cannot reach model selection when replaying an old turn", async () => {
  const content = "MIRA_SKILL_DIRECTIVE_V1:" + JSON.stringify({ skillId: "fertility-assessment", phase: "ready" });
  await expect(preflightConfiguredDurableChat({
    userId: 1,
    messages: [{ role: "user", content: "Continue" }],
    requestContextMessages: [{ role: "system", content, parts: [], requestContextScope: "agent-execution" }],
  })).rejects.toThrow("This skill flow has been retired.");
});

test("Main is explicitly required; Child uses Main and unknown capabilities are not invented",async()=>{
  const c=fixtureLanguageModelProvider(1,"https://fixture.invalid/v1",["utility-only","unknown-main"]);
  agentLanguageModelBindings.set(1,"utility",{binding:{providerId:c.id,modelId:"utility-only"}});
  expect(()=>resolveDurableMainModel(1)).toThrow("Main model is not configured");
  agentLanguageModelBindings.set(1,"main",{binding:{providerId:c.id,modelId:"unknown-main"}});
  const selected=resolveDurableMainModel(1);
  expect(selected.sourceModel).toMatchObject({input:["text"],reasoning:false,contextWindow:0,maxTokens:0});
  expect(selected.childModel).toEqual(selected.model);
  const prepared=await preflightConfiguredDurableChat({userId:1,messages:[{role:"user",content:"Hello"}]});
  expect(prepared).toMatchObject({durableChildEnabled:true,nativeModelProvider:selected.model.provider});
});

test.each([
  ["openai-completions","https://fixture.invalid/custom/v1","gpt-4o"],
  ["openai-responses","https://api.openai.com/v1","gpt-4o"],
  ["anthropic-messages","https://api.anthropic.com","claude-haiku-4-5"],
] as const)("explicit %s protocol keeps exact URL and uses Pi catalog evidence",(protocol,baseUrl,id)=>{
  fixtureMainModel(1,baseUrl,id,protocol);
  const selected=resolveDurableMainModel(1);
  expect(selected.sourceModel).toMatchObject({api:protocol,baseUrl,id});
  expect(selected.sourceModel.input).toContain("image");
  expect(selected.sourceModel.contextWindow).toBeGreaterThan(0);
});

test("Pi templates keep gateway identity, respect manual overrides and isolate providers", () => {
  const id = "relay-model";
  const first = connect("https://first.invalid/v1",id);
  const {name,endpoint,protocol} = first;
  const piTemplate = "deepseek/deepseek-flash";
  const base = {id,name:id,piTemplate,discovered:{input:["text"],reasoning:false}};
  const save = (model:object) => languageModelProviders.update(1,first.id,{name,endpoint,protocol,models:[model]});
  save(base);
  const a = resolveDurableMainModel(1);
  expect(a.sourceModel).toMatchObject({id,baseUrl:endpoint,input:["text","image"],reasoning:true,compat:{thinkingFormat:"deepseek"},thinkingLevelMap:{high:"high"}});
  expect(a.models.getModel(a.childModel.provider,a.childModel.modelId)?.input).toContain("image");
  save({...base,input:["text"],reasoning:false});
  const b = resolveDurableMainModel(1);
  expect(b.sourceModel).toMatchObject({input:["text"],reasoning:false});
  expect(b.sourceModel.thinkingLevelMap).toBeUndefined();
  expect(b.model.provider).not.toBe(a.model.provider);
  save({id,name:id,discovered:{input:["text","image"],reasoning:true}});
  expect(resolveDurableMainModel(1).sourceModel).toMatchObject({input:["text","image"],reasoning:true});
  connect("https://second.invalid/v1",id);
  expect(resolveDurableMainModel(1).sourceModel).toMatchObject({input:["text"],reasoning:false});
});

test.each(["gpt-4o","custom-vision"])("Durable %s current image reaches Pi wire, historical image is omitted",async modelId=>{
  const sharp=(await import("sharp")).default;
  const {projectDurableContext}=await import("./configured-context");
  const {openDurableCandidate}=await import("./session");
  const data=(await sharp({create:{width:32,height:32,channels:3,background:"#fc0000"}}).png().toBuffer()).toString("base64");
  const dataUrl="data:image/png;base64,"+data;
  const received:Record<string,unknown>[]=[];
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",chunk=>raw+=chunk);req.on("end",()=>{
      const body=JSON.parse(raw);received.push(body);
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const base={id:"image-fixture",object:"chat.completion.chunk",created:1,model:body.model};
      const chunk=(delta:object,finish_reason:string|null)=>res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+"\n\n");
      chunk({role:"assistant",content:"Red square"},null);chunk({},"stop");
      res.write("data: "+JSON.stringify({...base,choices:[],usage:{prompt_tokens:122,completion_tokens:4,total_tokens:126}})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve,reject)=>{endpoint.once("error",reject);endpoint.listen(0,"127.0.0.1",resolve);});
  try{
    const provider=connect("http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1",modelId);
    if(modelId==="custom-vision"){
      const {name,endpoint,protocol}=provider;
      languageModelProviders.update(1,provider.id,{name,endpoint,protocol,models:[{id:modelId,name:modelId,input:["text","image"]}]});
    }
    const {attachmentStorageService}=await import("@/services/attachment-storage.service");
    const stored=await attachmentStorageService.save({buffer:Buffer.from(data,"base64"),mimeType:"image/png",originalName:"current.png"});
    const sourcePath=path.join(attachmentStorageService.root,stored.fileName);
    const messages:import("@/services/provider-proxy.message-protocol").NormalizedChatMessage[]=[
      {role:"user",content:"old image",parts:[{type:"text",text:"old image"},{type:"image",image:"https://must-not-fetch.invalid/old.png"}]},
      {role:"assistant",content:"old answer"},
      {role:"user",content:"Describe this",parts:[{type:"text",text:"Describe this"},{type:"image",image:stored.url,fileId:stored.id,filename:"current.png"}]},
    ];
    const {messages:snapshot}=await preflightConfiguredDurableChat({userId:1,messages});
    const binding=resolveDurableMainModel(1,true);
    const projected=projectDurableContext({messages:snapshot},binding.sourceModel);
    expect(projected.prompt).toEqual([{type:"text",text:"Describe this"},{type:"text",text:expect.stringContaining(JSON.stringify(sourcePath))},{type:"image",mimeType:"image/png",data}]);
    expect(JSON.stringify(projected.history)).not.toContain("must-not-fetch");
    expect(projected.history).toEqual([
      {role:"user",content:"old image",timestamp:0},
      expect.objectContaining({role:"assistant",content:[{type:"text",text:"old answer"}],api:"openai-completions",provider:binding.model.provider,model:binding.model.modelId,timestamp:0,stopReason:"stop",usage:expect.objectContaining({totalTokens:0})}),
    ]);
    const session=await openDurableCandidate({storageRoot:path.join(root,"session"),owner:{userId:1,runId:"image-fixture"},model:binding.model,models:binding.models});
    try{
      const {conversation,context}=session;
      await conversation.configure({instructions:"Describe images",maxTurns:2,compaction:{enabled:false}},context);
      for(const message of projected.history)await (await conversation.submit({type:"write",entry:{kind:"mira.history",model:[message]}},context)).wait(context);
      const submission=await conversation.submit({type:"input",content:projected.prompt,requestId:"image-fixture",whenBusy:"reject"},context);
      await submission.wait(context);await conversation.waitForIdle(context);
      const entries=(await conversation.context(context)).entries;
      expect(entries.flatMap(e=>e.model??[])).toEqual(expect.arrayContaining([expect.objectContaining({role:"user",content:projected.prompt}),expect.objectContaining({role:"assistant",usage:expect.objectContaining({totalTokens:126})})]));
      expect(received).toHaveLength(1);
      expect(received[0].messages).toEqual(expect.arrayContaining([expect.objectContaining({role:"user",content:"old image"}),expect.objectContaining({role:"assistant",content:"old answer"})]));
      expect(received[0]).toMatchObject({model:modelId,messages:expect.arrayContaining([expect.objectContaining({role:"user",content:expect.arrayContaining([{type:"text",text:"Describe this"},{type:"text",text:expect.stringContaining(JSON.stringify(sourcePath))},{type:"image_url",image_url:expect.objectContaining({url:dataUrl})}])})])});
    }finally{await session.close();}
  }finally{endpoint.closeAllConnections?.();await new Promise<void>(resolve=>endpoint.close(()=>resolve()));}
},20000);

test("image-only, uploaded snapshot and malformed/remote/foreign path boundaries",async()=>{
  const sharp=(await import("sharp")).default;
  const {attachmentStorageService}=await import("@/services/attachment-storage.service");
  const {projectDurableContext}=await import("./configured-context");
  connect("https://fixture.invalid/v1","gpt-4o");
  const image=await sharp({create:{width:16,height:16,channels:3,background:"blue"}}).png().toBuffer();
  const saved=await attachmentStorageService.save({buffer:image,mimeType:"image/png",originalName:"fixture.png"});
  const current=(value:string,fileId?:string):import("@/services/provider-proxy.message-protocol").NormalizedChatMessage[]=>[{role:"user",content:"",parts:[{type:"image",image:value,fileId}]}];
  try{
    const original=current(saved.url,saved.id);
    const {messages:snapshot}=await preflightConfiguredDurableChat({userId:1,messages:original});
    expect(original[0].parts?.[0]).toMatchObject({image:saved.url});
    const projected=projectDurableContext({messages:snapshot},resolveDurableMainModel(1).sourceModel);
    const model = resolveDurableMainModel(1).sourceModel;
    const expanded = projectDurableContext({messages:snapshot}, model, "SKILL_BODY");
    expect(expanded.prompt).toEqual([{type:"text", text:"SKILL_BODY\n\n"}, ...projected.prompt]);
    expect(JSON.stringify(snapshot)).not.toContain("SKILL_BODY");
    expect(() => projectDurableContext({messages:snapshot}, {...model, contextWindow:128, maxTokens:64},
      "SKILL_BODY ".repeat(1024))).toThrow(/exceeds the model window/);
    const storedPath=path.join(attachmentStorageService.root,saved.fileName);
    expect(projected.prompt).toEqual([
      {type:"text",text:expect.stringContaining(JSON.stringify(storedPath))},
      {type:"image",mimeType:"image/png",data:image.toString("base64")},
    ]);
    expect(fs.readFileSync(storedPath)).toEqual(image);
    expect(original[0].parts).toEqual([{type:"image",image:saved.url,fileId:saved.id}]);
    await attachmentStorageService.remove(saved.fileName);
    expect(projectDurableContext({messages:snapshot},resolveDurableMainModel(1).sourceModel).prompt).toEqual(projected.prompt);
    for(const bad of ["https://fixture.invalid/attachments/"+saved.fileName,"/attachments/../"+saved.fileName,"file:///etc/passwd","data:image/png;base64,not-base64","data:image/png;base64,AAAA"]){
      await expect(preflightConfiguredDurableChat({userId:1,messages:current(bad)})).rejects.toThrow();
    }
    await expect(preflightConfiguredDurableChat({userId:1,messages:current(saved.url,"different-id")})).rejects.toThrow(/Durable images require/);
    connect("https://fixture.invalid/v1","text-only-fixture");
    await expect(preflightConfiguredDurableChat({userId:1,messages:current("data:image/png;base64,"+image.toString("base64"))})).rejects.toThrow(/does not declare image input/);
  }finally{await attachmentStorageService.remove(saved.fileName);}
});

test.each(["127.0.0.1", "model.invalid"])("native Pi streams via SOCKS5 to %s without local DNS or direct fallback",async(host)=>{
  const net=await import("node:net");
  const {generalSettingsRepository}=await import("@/db/repositories/general-settings.repository");
  let directRequests=0,proxyConnections=0,proxiedRequests=0,finished=false,release:()=>void=()=>{};
  let allowEnd:Promise<void>=Promise.resolve();
  const endpoint=http.createServer((req,res)=>{
    directRequests++;
    req.resume();req.once("end",async()=>{
      if(proxyConnections>0)proxiedRequests++;
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const base={id:"proxy-fixture",object:"chat.completion.chunk",created:1,model:"proxy-fixture"};
      const send=(delta:object,finish_reason:string|null)=>res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta,finish_reason}]})+"\n\n");
      send({role:"assistant",content:"First delta"},null);
      await allowEnd;
      send({content:" second"},null);send({},"stop");
      res.end("data: [DONE]\n\n");finished=true;
    });
  });
  const sockets=new Set<import("node:net").Socket>();
  let deny=false;
  // Test-only SOCKS5 relay restricted to this single loopback HTTP fixture.
  // Actual SocksProxyAgent and Pi transport are exercised; no internet route.
  const relay=net.createServer(socket=>{
    proxyConnections++;sockets.add(socket);socket.once("close",()=>sockets.delete(socket));
    socket.on("error",()=>{});
    if(deny){socket.destroy();return;}
    let phase=0,buffer=Buffer.alloc(0);
    const handshake=(chunk:Buffer)=>{
      buffer=Buffer.concat([buffer,chunk]);
      if(phase===0){
        if(buffer.length<2||buffer.length<2+buffer[1])return;
        if(buffer[0]!==5||!buffer.subarray(2,2+buffer[1]).includes(0)){socket.destroy();return;}
        buffer=buffer.subarray(2+buffer[1]);phase=1;socket.write(Buffer.from([5,0]));
      }
      if(phase===1&&buffer.length>=10){
        const address = host === "127.0.0.1"
          ? Buffer.from([1,127,0,0,1])
          : Buffer.concat([Buffer.from([3,host.length]),Buffer.from(host)]);
        const frameLength = 3 + address.length + 2;
        if(buffer.length < frameLength)return;
        const port=buffer.readUInt16BE(frameLength-2);
        if(buffer[0]!==5||buffer[1]!==1||!buffer.subarray(3,frameLength-2).equals(address)||port!==(endpoint.address() as {port:number}).port){socket.destroy();return;}
        socket.off("data",handshake);
        const upstream=net.createConnection({host:"127.0.0.1",port},()=>{
          socket.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));
          if(buffer.length>frameLength)upstream.write(buffer.subarray(frameLength));
          socket.pipe(upstream);upstream.pipe(socket);
        });
        sockets.add(upstream);upstream.once("close",()=>{sockets.delete(upstream);socket.destroy();});
        upstream.on("error",()=>socket.destroy());socket.once("close",()=>upstream.destroy());
      }
    };
    socket.on("data",handshake);
  });
  const listen=(server:import("node:net").Server)=>new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  await listen(endpoint);await listen(relay);
  try{
    connect("http://"+host+":"+(endpoint.address() as {port:number}).port+"/v1","proxy-fixture");
    generalSettingsRepository.update({socks5Host:"127.0.0.1",socks5Port:(relay.address() as {port:number}).port});
    const binding=resolveDurableMainModel(1),model=binding.models.getModel(binding.model.provider,binding.model.modelId)!;
    const context={messages:[{role:"user" as const,content:"Fixture",timestamp:0}]};
    allowEnd=new Promise<void>(resolve=>{release=resolve;});
    const stream=binding.models.streamSimple(model,context,{signal:AbortSignal.timeout(10000)});
    let delta=false;
    for await(const event of stream){
      if(event.type==="text_delta"&&!delta){delta=true;expect(finished).toBe(false);release();}
    }
    const answer=await stream.result();
    expect(delta).toBe(true);expect(answer.stopReason).toBe("stop");expect(proxiedRequests).toBe(1);expect(directRequests).toBe(1);
    // A configured proxy failure must never dispatch straight to the provider.
    deny=true;
    const rejected=await binding.models.completeSimple(model,context,{signal:AbortSignal.timeout(10000)});
    expect(rejected.stopReason).toBe("error");expect(proxyConnections).toBeGreaterThan(1);expect(directRequests).toBe(1);
  }finally{
    release();for(const socket of sockets)socket.destroy();
    endpoint.closeAllConnections?.();await Promise.all([new Promise<void>(r=>endpoint.close(()=>r())),new Promise<void>(r=>relay.close(()=>r()))]);
  }
},30000);

test("Pi OpenAI-compatible tool result really serializes actual image_url and keeps it out of tool text",async()=>{
  const sharp=(await import("sharp")).default;
  const {projectNativeResult}=await import("./native-images");
  const data=(await sharp({create:{width:32,height:32,channels:3,background:"blue"}}).png().toBuffer()).toString("base64");
  const received:Record<string,unknown>[]=[];
  const endpoint=http.createServer((req,res)=>{
    let raw="";req.on("data",c=>raw+=c);req.on("end",()=>{
      const body=JSON.parse(raw);received.push(body);
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const base={id:"tool-image-fixture",object:"chat.completion.chunk",created:1,model:body.model};
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{role:"assistant",content:"Fixture reply"},finish_reason:null}]})+"\n\n");
      res.write("data: "+JSON.stringify({...base,choices:[{index:0,delta:{},finish_reason:"stop"}]})+"\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r=>endpoint.listen(0,"127.0.0.1",r));
  try{
    connect("http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1","gpt-4o");
    const binding=resolveDurableMainModel(1);
    const model=binding.models.getModel(binding.model.provider,binding.model.modelId)!;
    const projected=await projectNativeResult("Actual image result",[{data,mimeType:"image/png"}],true);
    expect(projected.imageError).toBe(false);
    const context={systemPrompt:"Inspect result",messages:[
      {role:"user" as const,content:"Inspect image",timestamp:0},
      {role:"assistant" as const,content:[{type:"toolCall" as const,id:"call_1",name:"fixture_image",arguments:{}}],api:model.api,provider:model.provider,model:model.id,usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"toolUse" as const,timestamp:1},
      {role:"toolResult" as const,toolCallId:"call_1",toolName:"fixture_image",content:projected.output,isError:false,timestamp:2}
    ]};
    const answer=await binding.models.completeSimple(model,context);
    expect(answer.stopReason).toBe("stop");
    expect(received).toHaveLength(1);
    expect(received[0].messages).toEqual(expect.arrayContaining([
      expect.objectContaining({role:"tool",content:expect.stringContaining("Actual image result")}),
      expect.objectContaining({role:"user",content:expect.arrayContaining([expect.objectContaining({type:"image_url",image_url:expect.objectContaining({url:"data:image/png;base64,"+data})})])})
    ]));
    const msgs=received[0].messages as Array<{role:string;content:unknown}>;
    expect(JSON.stringify(msgs.filter(m=>m.role==="tool"))).not.toContain(data);
  }finally{endpoint.closeAllConnections();await new Promise<void>(r=>endpoint.close(()=>r()));}
},20000);


test("Durable provider identity rejects changes to the persisted native session binding",async()=>{
  const {openDurableCandidate}=await import("./session");
  const c=connect("https://fixture.invalid/v1","binding-fixture");
  const original=resolveDurableMainModel(1);
  const owner={userId:1,runId:"identity-fixture"};
  const storageRoot=path.join(root,"identity");
  const opened=await openDurableCandidate({storageRoot,owner,model:original.model,models:original.models});
  await opened.close();
  const stable=resolveDurableMainModel(1);
  expect(stable.model).toEqual(original.model);
  const reopened=await openDurableCandidate({storageRoot,owner,model:stable.model,models:stable.models});await reopened.close();
  languageModelProviders.update(1,c.id,{name:c.name,endpoint:"https://other.invalid/v1",protocol:c.protocol,apiKey:"fixture-only",models:c.models});
  const changed=resolveDurableMainModel(1);
  expect(changed.model.provider).not.toBe(original.model.provider);
  await expect(openDurableCandidate({storageRoot,owner,model:changed.model,models:changed.models})).rejects.toThrow(/binding changed/);
});

test("only retain credentials for a same-protocol official OpenAI path correction", () => {
  const endpoint = "https://api.openai.com/v1";
  const input = { name: "OpenAI", protocol: "openai-responses", models: [], endpoint };
  const { id } = languageModelProviders.create(1, { ...input, endpoint: endpoint + "/responses", apiKey: "fixture-key" });
  for (const change of [{ protocol: "openai-completions" }, { endpoint: "https://api.openai.com.example.org/v1" },
    { endpoint: endpoint + "/other" }, { endpoint: "http://api.openai.com/v1" }]) {
    expect(() => languageModelProviders.update(1, id, { ...input, ...change })).toThrow(/explicit API key/);
  }
  languageModelProviders.update(1, id, input);
  expect(languageModelProviders.resolve(1, id)).toMatchObject({ endpoint, apiKey: "fixture-key" });
});
