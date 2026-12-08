import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import {beforeEach,afterEach,test,expect} from "vitest";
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
  }finally{endpoint.closeAllConnections?.();await new Promise<void>(resolve=>endpoint.close(()=>resolve()));}
},20000);

test("explicit Main and Child are not replaced by task; preflight uses effective Main limits",()=>{
  const c=connection("https://fixture.invalid/v1");
  bind("task",c.id,"task-only",{maxTokens:100});
  expect(()=>resolveDurableMainModel()).toThrow();
  bind("llm",c.id,"main-only",{maxTokens:100,contextWindow:500});
  expect(()=>resolveDurableMainModel(true)).toThrow();
  bind("agentTask",c.id,"child-only",{maxTokens:100});
  expect(()=>preflightConfiguredDurableChat({messages:[{role:"user",content:"Hello"}],params:{maxTokens:500}})).toThrow(/exceeds the model window/);
  expect(()=>preflightConfiguredDurableChat({messages:[{role:"user",content:"Hello"}],params:{maxTokens:100}})).not.toThrow();
});
