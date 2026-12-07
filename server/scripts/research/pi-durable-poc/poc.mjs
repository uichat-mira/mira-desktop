import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {createModels,createProvider,envApiKeyAuth} from "@earendil-works/pi-ai";
import {openAICompletionsApi} from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from "@earendil-works/pi-ai/providers/faux";
import {obj,str,bool} from "@earendil-works/pi-schema";
import {configure,createRegistry,defineExtension,defineSignal,defineTool,Harness,hook,LiveDoc,SubmissionSettled,ToolResultEntry,ToolTask} from "@earendil-works/pi-durable";
import {openNodeSqliteStorage} from "@earendil-works/pi-durable/storage/sqlite/node";

const [phase,dirArg,decision="approve"]=process.argv.slice(2);
const dir=path.resolve(dirArg);
fs.mkdirSync(dir,{recursive:true});
const readJson=f=>JSON.parse(fs.readFileSync(path.join(dir,f),"utf8"));
const writeJson=(f,v)=>fs.writeFileSync(path.join(dir,f),JSON.stringify(v,null,2));
const real=process.argv.includes("--real");
const marker="FIXTURE-73";
const output=path.join(dir,"effect.txt");
const gateFile=path.join(dir,"gate.json");
const Approval=defineSignal({name:"poc.approval",version:1,schema:obj({allow:bool()})});
const digest=args=>createHash("sha256").update(JSON.stringify(args)).digest("hex");
const registry=createRegistry();
const mutation=defineTool({
 name:"append_fixture",description:"Append one value to this isolated test fixture",parameters:obj({value:str()}),
 // Deliberately not replay safe. Count the actual side effect instead of trusting model text.
 async execute({value}) {
  assert.equal(value,marker);
  fs.appendFileSync(output,value+"\n");
  return {output:[{type:"text",text:"Recorded "+value}]};
 }
});
registry.install(defineExtension({name:"fixture",tools:[mutation]}));
registry.install(defineExtension({name:"approval",hooks:[hook(ToolTask,{
 async beforeTool(call,api,context){
  if(call.name!=="append_fixture")return;
  assert.equal(call.arguments.value,marker);
  const key=digest(call.arguments);
  const state=await api.readSignal(Approval,key,context);
  const record={taskId:api.taskId,conversationId:api.conversationId,key,args:call.arguments};
  if(fs.existsSync(gateFile))assert.deepEqual(readJson("gate.json"),record);
  else writeJson("gate.json",record);
  if(state===undefined)return {sleep:{signals:[Approval.key(key)]}};
  return state.kind==="value"&&state.value.allow?undefined:{block:"Denied"};
 }
})]}));
const Subagent=defineExtension({name:"subagent",tools:[defineTool({
 name:"subagent",description:"Delegate a bounded task",parameters:obj({task:str()}),replay:"safe",
 async execute({task},api,context){
  const state=await api.readSignal(SubmissionSettled,"answered",context);
  if(state?.kind==="value"){
   const settled=state.value;
   if(settled.status!=="done"||settled.type==="write")return {output:[{type:"text",text:"Child ended: "+settled.status}],isError:true};
   const answer=await api.commit(tx=>tx.entry(settled.answer),context);
   return {output:answer.model[0].content.filter(p=>p.type==="text")};
  }
  const extensions=(await api.agent(context)).extensions.filter(e=>e.name!=="subagent");
  const child=await api.commit(async tx=>{
   const existing=(await tx.scanConversations({ownerTaskId:api.taskId},1)).items[0];
   if(existing)return existing.id;
   const created=await tx.createConversation({ownership:{kind:"task",taskId:api.taskId}});
   await configure(tx,created.id,{extensions});
   return created.id;
  },context);
  const handle=await api.conversation(child,context);
  const submission=await handle.submit({type:"input",content:task,requestId:"subagent:"+api.taskId,notify:{taskId:api.taskId,key:"answered"}},context);
  const record={taskId:api.taskId,child,submissionId:submission.id};
  if(fs.existsSync(path.join(dir,"child.json")))assert.deepEqual(readJson("child.json"),record);
  else writeJson("child.json",record);
  return {kind:"sleep",signals:[SubmissionSettled.key("answered")]};
 }
})]});
registry.install(Subagent);
const models=createModels(),faux=fauxProvider();
let modelRef={provider:"faux",modelId:"faux-1"};
if(real){
 const baseUrl=process.env.RESEARCH_BASE_URL, id=process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
 assert.ok(baseUrl&&id&&process.env.RESEARCH_API_KEY,"Existing authorized research connection required");
 const url=new URL(baseUrl); assert.equal(url.protocol,"https:"); assert.ok(!url.username&&!url.password&&!url.search&&!url.hash);
 const model={id,name:id,api:"openai-completions",provider:"research-fixture",baseUrl,reasoning:false,input:["text"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:1024,compat:{supportsStore:false,supportsDeveloperRole:false,supportsStrictMode:false,maxTokensField:"max_tokens",supportsReasoningEffort:false}};
 models.setProvider(createProvider({id:model.provider,name:"Authorized research fixture",auth:{apiKey:envApiKeyAuth("Research fixture",["RESEARCH_API_KEY"])},models:[model],api:openAICompletionsApi()}));
 modelRef={provider:model.provider,modelId:model.id};
}else models.setProvider(faux.provider);
if(!real&&phase==="start")faux.setResponses([
 fauxAssistantMessage(fauxToolCall("subagent",{task:"Append "+marker+" using the fixture tool."}),{stopReason:"toolUse"}),
 fauxAssistantMessage(fauxToolCall("append_fixture",{value:marker}),{stopReason:"toolUse"})
]);
else if(!real)faux.setResponses([
 fauxAssistantMessage(decision==="approve"?"Recorded "+marker:"Denied"),
 fauxAssistantMessage(decision==="approve"?"Child recorded "+marker:"Child denied")
]);
const harness=await Harness.open(await openNodeSqliteStorage(path.join(dir,"session.sqlite")),{models,registry,onWake:()=>{}},ctx);
const waitUntil=async fn=>{const start=Date.now();while(!await fn()){if(Date.now()-start>(real?90000:12000))throw Error("Timed out waiting for quiescence");await new Promise(r=>setTimeout(r,20));}};
if(phase==="start"){
 const root=await harness.root(ctx,{agent:{model:modelRef,maxTurns:8}});
 const submission=await root.submit({type:"input",content:real?"Use the subagent tool once to delegate the task of calling append_fixture with the exact value FIXTURE-73 to a child. The child must report the tool result. You must not call append_fixture yourself. Report the result of the delegated task and its exact fixture value.":"Delegate to Child",requestId:"root-once"},ctx);
 await waitUntil(()=>fs.existsSync(gateFile)&&!harness.wake().active);
 const child=readJson("child.json"),gate=readJson("gate.json");
 const parentSlot=(await harness.snapshot(LiveDoc,root.id,ctx))?.tools?.[0];
 const childSlot=(await harness.snapshot(LiveDoc,child.child,ctx))?.tools?.[0];
 assert.equal(parentSlot.status,"sleeping");assert.equal(childSlot.status,"sleeping");
 assert.equal(fs.existsSync(output),false);
 writeJson("run.json",{rootId:root.id,submissionId:submission.id,child,gate,pid:process.pid,parentStatus:parentSlot.status,childStatus:childSlot.status});
 console.log(JSON.stringify({phase,pid:process.pid,parentStatus:parentSlot.status,childStatus:childSlot.status,wake:harness.wake(),effectExists:false}));
 // Deliberately exit without close; no retained process or JS state.
 process.exit(0);
}
const saved=readJson("run.json"),root=await harness.root(ctx),submission=await harness.submission(saved.submissionId,ctx);
assert.equal(root.id,saved.rootId);assert.ok(submission);assert.notEqual(process.pid,saved.pid);
assert.equal(fs.existsSync(output),false);
let signal,duplicate,wrong;
try {
 const guard=setTimeout(()=>{console.error("POC deadline exceeded");process.exit(2)},real?120000:12000);guard.unref();
 if(decision==="cancel"){
  await root.abort(ctx);
  signal=await harness.signal(saved.gate.taskId,Approval,saved.gate.key,{allow:true},ctx);
  assert.notEqual(signal,"delivered");
 }else{
  // Wrong key must not wake or execute the exact frozen call.
  wrong=await harness.signal(saved.gate.taskId,Approval,digest({value:"NOT THE FIXTURE"}),{allow:true},ctx);
  await waitUntil(()=>!harness.wake().active);
  assert.equal(fs.existsSync(output),false);
  const same=(await root.submit({type:"input",content:real?"Use the subagent tool once to delegate the task of calling append_fixture with the exact value FIXTURE-73 to a child. The child must report the tool result. You must not call append_fixture yourself. Report the result of the delegated task and its exact fixture value.":"Delegate to Child",requestId:"root-once"},ctx));
  assert.equal(same.id,saved.submissionId);
  signal=await harness.signal(saved.gate.taskId,Approval,saved.gate.key,{allow:decision==="approve"},ctx);
  assert.equal(signal,"delivered");
  duplicate=await harness.signal(saved.gate.taskId,Approval,saved.gate.key,{allow:true},ctx);
  assert.notEqual(duplicate,"delivered");
 }
 const settled=await submission.wait(ctx);
 await root.waitForIdle(ctx);
 const child=await harness.conversation(saved.child.child,ctx);
 const childEntries=await child.entries({},30,undefined,ctx),parentEntries=await root.entries({},30,undefined,ctx);
 const childResult=childEntries.items.filter(e=>ToolResultEntry.is(e)).map(e=>e.model?.[0]);
 const parentResult=parentEntries.items.filter(e=>ToolResultEntry.is(e)).map(e=>e.model?.[0]);
 const effect=fs.existsSync(output)?fs.readFileSync(output,"utf8"):"";
 assert.equal(effect,decision==="approve"?marker+"\n":"");
 if(decision==="approve"){
  assert.equal(settled.status,"done");
  assert.ok(JSON.stringify(childResult).includes("Recorded "+marker));
  assert.ok(JSON.stringify(parentResult).includes(marker));
  assert.equal(childResult.length,1);assert.equal(parentResult.length,1);
 }
 assert.deepEqual(readJson("child.json"),saved.child);
 const report={pass:true,real,model:modelRef.modelId,decision,startPid:saved.pid,resumePid:process.pid,rootId:root.id,childId:saved.child.child,submissionId:submission.id,signal,duplicate,wrong,settledStatus:settled.status,usage:await harness.usage(ctx),effectCount:effect?effect.trim().split("\n").length:0,childResultCount:childResult.length,parentResultCount:parentResult.length,wake:harness.wake()};
 writeJson("result.json",report);console.log(JSON.stringify(report));
}finally{await harness.close(ctx);}
