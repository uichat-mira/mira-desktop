import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {BACKGROUND_CONTEXT as ctx} from "@earendil-works/chord/context";
import {createModels} from "@earendil-works/pi-ai/models";
import {fauxAssistantMessage,fauxProvider,fauxToolCall} from "@earendil-works/pi-ai/providers/faux";
import {obj,str,bool} from "@earendil-works/pi-schema";
import {createRegistry,defineExtension,defineSignal,defineTool,Harness,hook,ToolTask,LiveDoc} from "@earendil-works/pi-durable";
import {openNodeSqliteStorage} from "@earendil-works/pi-durable/storage/sqlite/node";

const dir=path.resolve(process.argv[2]);fs.mkdirSync(dir,{recursive:true});
const output=path.join(dir,"effects.txt");
const Approval=defineSignal({name:"poc.batch-approval",version:1,schema:obj({allow:bool()})});
const args={value:"BATCH-ONE"};
const key=createHash("sha256").update(JSON.stringify(args)).digest("hex");
const waiting=new Set();
const write=defineTool({name:"append_fixture",description:"Append test value",parameters:obj({value:str()}),async execute(input){assert.deepEqual(input,args);fs.appendFileSync(output,input.value+"\n");return {output:[{type:"text",text:"written"}]};}});
const registry=createRegistry();
registry.install(defineExtension({name:"fixture",tools:[write],hooks:[hook(ToolTask,{async beforeTool(call,api,context){
 assert.deepEqual(call.arguments,args);const state=await api.readSignal(Approval,key,context);
 if(state===undefined){waiting.add(api.taskId);return {sleep:{signals:[Approval.key(key)]}};}
 return state.kind==="value"&&state.value.allow?undefined:{block:"Denied"};
}})]}));
const models=createModels(),faux=fauxProvider();models.setProvider(faux.provider);
faux.setResponses([fauxAssistantMessage([fauxToolCall("append_fixture",args,{id:"call-a"}),fauxToolCall("append_fixture",args,{id:"call-b"})],{stopReason:"toolUse"}),fauxAssistantMessage("One written, one denied.")]);
const h=await Harness.open(await openNodeSqliteStorage(path.join(dir,"session.sqlite")),{models,registry,onWake:()=>{},settings:{toolExecution:"parallel"}},ctx);
const idle=async()=>{for(let i=0;i<1000;i++){if(!h.wake().active)return;await new Promise(r=>setTimeout(r,5));}throw Error("Not parked");};
try{
 const root=await h.root(ctx,{agent:{model:{provider:"faux",modelId:"faux-1"}}});
 const submission=await root.submit({type:"input",content:"Two separate fixture calls"},ctx);
 await idle();
 assert.equal(waiting.size,2);assert.ok(!fs.existsSync(output));
 const [a,b]=waiting;
 assert.equal(await h.signal(a,Approval,key,{allow:true},ctx),"delivered");await idle();
 assert.equal(fs.readFileSync(output,"utf8"),"BATCH-ONE\n");
 const slots=(await h.snapshot(LiveDoc,root.id,ctx))?.tools;
 assert.equal(slots.filter(s=>s.status==="sleeping").length,1);
 const duplicate=await h.signal(a,Approval,key,{allow:true},ctx);assert.notEqual(duplicate,"delivered");
 assert.equal(await h.signal(b,Approval,key,{allow:false},ctx),"delivered");
 const settled=await submission.wait(ctx);assert.equal(settled.status,"done");
 assert.equal(fs.readFileSync(output,"utf8"),"BATCH-ONE\n");
 const report={pass:true,node:process.version,twoSameArgumentCalls:true,twoDistinctTasks:a!==b,duplicate,remainingSleepingAfterFirstApproval:1,actualEffectCount:1,secondDenied:true};
 fs.writeFileSync(path.join(dir,"result.json"),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}finally{await h.close(ctx);}
