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
import {resetDatabaseClients} from "@/db";
import {initializeModelConfigDatabase} from "@/db/model-config.db";
import {modelConfigRepository} from "@/db/repositories";
import {providerSettingsService} from "@/services/provider-settings.service";
import {createTimestampedTestArtifactPath} from "@/test-support/artifacts";
import {resolveDurableMainModel,preflightConfiguredDurableChat} from "./configured-model";

const priorDb=process.env.DATABASE_URL;
let root:string;
beforeEach(()=>{
  root=createTimestampedTestArtifactPath("durable","configured-model");
  fs.mkdirSync(root,{recursive:true});
  process.env.DATABASE_URL="file:"+path.join(root,"application.sqlite");
  resetDatabaseClients();initializeModelConfigDatabase();
});
afterEach(()=>{
  resetDatabaseClients();
  if(priorDb===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=priorDb;
  fs.rmSync(root,{recursive:true,force:true});
});
const bind=(type:"llm"|"agentTask"|"task",connection:string,model:string,params:Record<string,unknown>)=>
  modelConfigRepository.upsertDefault({type,name:model,providerConnectionId:connection,remoteModelId:model,params:JSON.stringify(params)});
const connection=(baseUrl:string)=>providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"Native contract fixture",baseUrl,apiKey:"fixture-only"});

test("Main overrides and independent Child params reach real Pi AI streaming requests",async()=>{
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
  await new Promise<void>((resolve,reject)=>{endpoint.once("error",reject);endpoint.listen(0,"127.0.0.1",resolve);});
  try{
    const port=(endpoint.address() as {port:number}).port;
    const c=connection("http://127.0.0.1:"+port+"/v1");
    bind("llm",c.id,"fixture-main",{maxTokens:512,temperature:0.7,topP:0.9,frequencyPenalty:0.1,presencePenalty:0.2});
    bind("agentTask",c.id,"fixture-child",{maxTokens:256,temperature:0.1,topP:0.8,frequencyPenalty:0.3,presencePenalty:0.4});
    bind("task",c.id,"unrelated-task",{maxTokens:128});
    const selection=resolveDurableMainModel(true,{maxTokens:123,temperature:0.2,topP:0.55,frequencyPenalty:0.6,presencePenalty:0.7});
    const main=selection.models.getModel(selection.model.provider,selection.model.modelId)!;
    const child=selection.models.getModel(selection.childModel!.provider,selection.childModel!.modelId)!;
    expect(main.id).toBe("fixture-main");expect(child.id).toBe("fixture-child");
    expect(main.maxTokens).toBe(123);expect(child.maxTokens).toBe(256);
    const context={systemPrompt:"Fixture",messages:[{role:"user" as const,content:"Answer briefly",timestamp:0}]};
    for(const model of [main,child]){
      const answer=await selection.models.completeSimple(model,context);
      expect(answer.stopReason).toBe("stop");expect(answer.usage.totalTokens).toBe(16);
    }
    expect(received).toHaveLength(2);
    const [m,cReq]=received;
    expect(m.url).toBe("/v1/chat/completions");expect(cReq.url).toBe(m.url);
    expect(m.auth).toBe("Bearer fixture-only");expect(cReq.auth).toBe(m.auth);
    expect(m.body).toMatchObject({model:"fixture-main",temperature:0.2,top_p:0.55,frequency_penalty:0.6,presence_penalty:0.7});
    expect(cReq.body).toMatchObject({model:"fixture-child",temperature:0.1,top_p:0.8,frequency_penalty:0.3,presence_penalty:0.4});
    expect(m.body.max_tokens??m.body.max_completion_tokens).toBe(123);
    expect(cReq.body.max_tokens??cReq.body.max_completion_tokens).toBe(256);
    const changed=resolveDurableMainModel(true,{maxTokens:123,temperature:0.2,topP:0.56,frequencyPenalty:0.6,presencePenalty:0.7});
    expect(changed.model.provider).not.toBe(selection.model.provider);
    expect(changed.childModel).toEqual(selection.childModel);
    const local=providerSettingsService.saveProviderConnection("ollama",{baseUrl:"http://127.0.0.1:"+port,apiKey:""})!;
    bind("llm",local.id,"local-model",{maxTokens:192,think:"low",temperature:0.3});
    const localBinding=resolveDurableMainModel();
    const localModel=localBinding.models.getModel(localBinding.model.provider,localBinding.model.modelId)!;
    const localAnswer=await localBinding.models.completeSimple(localModel,context);
    expect(localAnswer.stopReason).toBe("stop");expect(localAnswer.usage.totalTokens).toBe(16);
    expect(received[2].url).toBe("/v1/chat/completions");
    expect(received[2].body).toMatchObject({model:"local-model",max_tokens:192,reasoning_effort:"low",temperature:0.3});
    expect(received[2].body).not.toHaveProperty("store");
  }finally{endpoint.closeAllConnections?.();await new Promise<void>(resolve=>endpoint.close(()=>resolve()));}
},20000);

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
    const c=connection("http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1");
    bind("llm",c.id,"idle-fixture",{maxTokens:256});
    const binding=resolveDurableMainModel(),model=binding.models.getModel(binding.model.provider,binding.model.modelId)!;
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

test("explicit Main and Child are not replaced by task; preflight uses effective Main limits",async()=>{
  const c=connection("https://fixture.invalid/v1");
  bind("task",c.id,"task-only",{maxTokens:100});
  expect(()=>resolveDurableMainModel()).toThrow();
  bind("llm",c.id,"main-only",{maxTokens:100,contextWindow:500});
  expect(()=>resolveDurableMainModel(true)).toThrow();
  await expect(preflightConfiguredDurableChat({messages:[{role:"user",content:"Hello"}],params:{maxTokens:100}})).resolves.toMatchObject({durableChildEnabled:false});
  modelConfigRepository.updateDefault("agentTask",{remoteModelId:"partial",providerCode:null,providerConnectionId:null});
  await expect(preflightConfiguredDurableChat({messages:[{role:"user",content:"Hello"}],params:{maxTokens:100}})).rejects.toThrow();
  bind("agentTask",c.id,"child-only",{maxTokens:100});
  await expect(preflightConfiguredDurableChat({messages:[{role:"user",content:"Hello"}],params:{maxTokens:500}})).rejects.toThrow(/exceeds the model window/);
  await expect(preflightConfiguredDurableChat({messages:[{role:"user",content:"Hello"}],params:{maxTokens:100}})).resolves.toMatchObject({durableChildEnabled:true});
});

test.each([
  ["openai","https://api.openai.com","https://api.openai.com/v1","gpt-4o"],
  ["google","https://generativelanguage.googleapis.com/v1beta","https://generativelanguage.googleapis.com/v1beta/openai","gemini-2.5-flash"],
  ["cloudflare","https://api.cloudflare.com/client/v4/accounts/1234567890/ai/v1","https://api.cloudflare.com/client/v4/accounts/1234567890/ai/v1","@cf/meta/llama-4-scout-17b-16e-instruct"],
  ["volcengine-code-plan","https://ark.cn-beijing.volces.com/api/plan/v3","https://ark.cn-beijing.volces.com/api/coding/v3","fixture-model"],
  ["volcengine-agent-plan","https://ark.cn-beijing.volces.com/api/coding/v3","https://ark.cn-beijing.volces.com/api/plan/v3","fixture-model"],
  ["volcengine","https://fixture.invalid","https://fixture.invalid/v1","fixture-model"],
  ["lmstudio","http://127.0.0.1:1234","http://127.0.0.1:1234/v1","fixture-model"],
  ["ollama","http://127.0.0.1:11434","http://127.0.0.1:11434/v1","fixture-model"],
  ["openai-compatible-custom","https://fixture.invalid","https://fixture.invalid/v1","fixture-model"],
] as const)("existing %s configuration binds to Pi's native compatible transport", (templateCode,baseUrl,expected,modelId)=>{
  const c=templateCode==="openai-compatible-custom"?connection(baseUrl):providerSettingsService.saveProviderConnection(templateCode,{baseUrl,apiKey:"fixture-only"})!;
  bind("llm",c.id,modelId,{maxTokens:512});
  const selection=resolveDurableMainModel();
  const model=selection.models.getModel(selection.model.provider,selection.model.modelId)!;
  expect(model.api).toBe("openai-completions");
  expect(model.baseUrl).toBe(expected);
  expect(model.id).toBe(modelId);
  if(["openai","google","cloudflare"].includes(templateCode))expect(model.input).toContain("image");
  else expect(model.input).toEqual(["text"]);
});

test("Ollama native-only options reject rather than silently downgrade",()=>{
  const c=providerSettingsService.saveProviderConnection("ollama",{baseUrl:"http://127.0.0.1:11434",apiKey:""})!;
  bind("llm",c.id,"local",{maxTokens:512,topK:20});
  expect(()=>resolveDurableMainModel()).toThrow(/think\/topK/);
  bind("llm",c.id,"local",{maxTokens:512,think:true});
  expect(()=>resolveDurableMainModel()).toThrow(/think\/topK/);
});

test("Pi catalog exact match and connection-specific declarations determine image support",async()=>{
  const {providerModelRepository}=await import("@/db/repositories");
  const c=connection("https://fixture.invalid/v1");
  bind("llm",c.id,"deepseek-v4.1-flash",{maxTokens:512});
  expect(resolveDurableMainModel().sourceModel.input).toContain("image");
  providerModelRepository.replaceForConnection(c.id,[{providerConnectionId:c.id,providerCode:"volcengine",remoteModelId:"deepseek-v4.1-flash",modelName:"deepseek-v4.1-flash",rawPayloadJson:JSON.stringify({input_modalities:["text"]}),isActive:true,syncedAt:new Date().toISOString()}]);
  expect(resolveDurableMainModel().sourceModel.input).toEqual(["text"]);
  bind("llm",c.id,"unrecognized-vision-model",{maxTokens:512});
  expect(resolveDurableMainModel().sourceModel.input).toEqual(["text"]);
  providerModelRepository.replaceForConnection(c.id,[{providerConnectionId:c.id,providerCode:"volcengine",remoteModelId:"unrecognized-vision-model",modelName:"fixture",rawPayloadJson:JSON.stringify({input_modalities:["text","image"]}),isActive:true,syncedAt:new Date().toISOString()}]);
  expect(resolveDurableMainModel().sourceModel.input).toContain("image");
});

test("Durable current image projection reaches native Session and Pi streaming wire, historical image is omitted",async()=>{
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
    const c=connection("http://127.0.0.1:"+(endpoint.address() as {port:number}).port);
    bind("llm",c.id,"gpt-4o",{maxTokens:512});bind("agentTask",c.id,"text-child",{maxTokens:128});
    const {attachmentStorageService}=await import("@/services/attachment-storage.service");
    const stored=await attachmentStorageService.save({buffer:Buffer.from(data,"base64"),mimeType:"image/png",originalName:"current.png"});
    const sourcePath=path.join(attachmentStorageService.root,stored.fileName);
    const messages:import("@/services/provider-proxy.message-protocol").NormalizedChatMessage[]=[
      {role:"user",content:"old image",parts:[{type:"text",text:"old image"},{type:"image",image:"https://must-not-fetch.invalid/old.png"}]},
      {role:"assistant",content:"old answer"},
      {role:"user",content:"Describe this",parts:[{type:"text",text:"Describe this"},{type:"image",image:stored.url,fileId:stored.id,filename:"current.png"}]},
    ];
    const {messages:snapshot}=await preflightConfiguredDurableChat({messages});
    const binding=resolveDurableMainModel(true);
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
      expect(received[0]).toMatchObject({model:"gpt-4o",messages:expect.arrayContaining([expect.objectContaining({role:"user",content:expect.arrayContaining([{type:"text",text:"Describe this"},{type:"text",text:expect.stringContaining(JSON.stringify(sourcePath))},{type:"image_url",image_url:expect.objectContaining({url:dataUrl})}])})])});
    }finally{await session.close();}
  }finally{endpoint.closeAllConnections?.();await new Promise<void>(resolve=>endpoint.close(()=>resolve()));}
},20000);

test("image-only, uploaded snapshot and malformed/remote/foreign path boundaries",async()=>{
  const sharp=(await import("sharp")).default;
  const {attachmentStorageService}=await import("@/services/attachment-storage.service");
  const {projectDurableContext}=await import("./configured-context");
  const c=connection("https://fixture.invalid/v1");
  bind("llm",c.id,"gpt-4o",{maxTokens:512});bind("agentTask",c.id,"text-child",{maxTokens:128});
  const image=await sharp({create:{width:16,height:16,channels:3,background:"blue"}}).png().toBuffer();
  const saved=await attachmentStorageService.save({buffer:image,mimeType:"image/png",originalName:"fixture.png"});
  const current=(value:string,fileId?:string):import("@/services/provider-proxy.message-protocol").NormalizedChatMessage[]=>[{role:"user",content:"",parts:[{type:"image",image:value,fileId}]}];
  try{
    const original=current(saved.url,saved.id);
    const {messages:snapshot}=await preflightConfiguredDurableChat({messages:original});
    expect(original[0].parts?.[0]).toMatchObject({image:saved.url});
    const projected=projectDurableContext({messages:snapshot},resolveDurableMainModel().sourceModel);
    const storedPath=path.join(attachmentStorageService.root,saved.fileName);
    expect(projected.prompt).toEqual([
      {type:"text",text:expect.stringContaining(JSON.stringify(storedPath))},
      {type:"image",mimeType:"image/png",data:image.toString("base64")},
    ]);
    expect(fs.readFileSync(storedPath)).toEqual(image);
    expect(original[0].parts).toEqual([{type:"image",image:saved.url,fileId:saved.id}]);
    await attachmentStorageService.remove(saved.fileName);
    expect(projectDurableContext({messages:snapshot},resolveDurableMainModel().sourceModel).prompt).toEqual(projected.prompt);
    for(const bad of ["https://fixture.invalid/attachments/"+saved.fileName,"/attachments/../"+saved.fileName,"file:///etc/passwd","data:image/png;base64,not-base64","data:image/png;base64,AAAA"]){
      await expect(preflightConfiguredDurableChat({messages:current(bad)})).rejects.toThrow();
    }
    await expect(preflightConfiguredDurableChat({messages:current(saved.url,"different-id")})).rejects.toThrow(/Durable images require/);
    bind("llm",c.id,"text-only-fixture",{maxTokens:512});
    await expect(preflightConfiguredDurableChat({messages:current("data:image/png;base64,"+image.toString("base64"))})).rejects.toThrow(/does not declare image input/);
  }finally{await attachmentStorageService.remove(saved.fileName);}
});

test("configured SOCKS5 is honored by native Pi stream, including incremental output and no direct fallback",async()=>{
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
        const port=buffer.readUInt16BE(8);
        if(buffer[0]!==5||buffer[1]!==1||buffer[3]!==1||buffer.subarray(4,8).join(".")!=="127.0.0.1"||port!==(endpoint.address() as {port:number}).port){socket.destroy();return;}
        socket.off("data",handshake);
        const upstream=net.createConnection({host:"127.0.0.1",port},()=>{
          socket.write(Buffer.from([5,0,0,1,127,0,0,1,0,0]));
          if(buffer.length>10)upstream.write(buffer.subarray(10));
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
    const c=connection("http://127.0.0.1:"+(endpoint.address() as {port:number}).port+"/v1");
    bind("llm",c.id,"proxy-fixture",{maxTokens:256});
    generalSettingsRepository.update({socks5Host:"127.0.0.1",socks5Port:(relay.address() as {port:number}).port});
    const binding=resolveDurableMainModel(),model=binding.models.getModel(binding.model.provider,binding.model.modelId)!;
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
    const c=connection("http://127.0.0.1:"+(endpoint.address() as {port:number}).port);
    bind("llm",c.id,"gpt-4o",{maxTokens:256});
    const binding=resolveDurableMainModel();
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


test("Durable provider identity preserves the existing persisted model binding contract",async()=>{
  const {createHash}=await import("node:crypto");
  const {createInvocationInputHash}=await import("../approval-fingerprint");
  const {resolveProviderForRole}=await import("@/services/provider-proxy.service/resolution");
  const {toOpenAICompatibleChatOptions}=await import("@/services/provider-proxy.service/params");
  const c=connection("https://fixture.invalid/v1");
  for(const role of ["llm","agentTask"] as const)bind(role,c.id,"binding-fixture",{maxTokens:512,contextWindow:8192,temperature:0.25,topP:0.8});
  const selected=resolveDurableMainModel(true);
  for(const role of ["llm","agentTask"] as const){
    const resolved=resolveProviderForRole(role,"default");
    const baseUrl=resolved.baseUrl.replace(/\/+$/,"");
    // Original AGT-079 binding identity, independent of the new helper.
    const binding=createHash("sha256").update(JSON.stringify({role,connection:resolved.providerConnectionId,config:resolved.modelConfigId,provider:resolved.providerCode,protocol:"openai-completions",endpoint:baseUrl,model:resolved.model,contextWindow:8192,maxTokens:512,temperature:0.25})).digest("hex");
    const {max_tokens:_,thinking:_oldThinking,reasoning_effort:_oldEffort,...samplingParams}=toOpenAICompatibleChatOptions(resolved.params);
    const expected="mira-"+role+"-"+createInvocationInputHash({binding,samplingParams,baseUrl,input:["text"]});
    expect(role==="llm"?selected.model.provider:selected.childModel?.provider).toBe(expected);
  }
});
