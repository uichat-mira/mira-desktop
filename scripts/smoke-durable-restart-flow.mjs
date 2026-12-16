/** Actual owned backend restart and authenticated HTTP. The disposable model
 * fixture proves transport/persistence; paid native model smoke is separate. */
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
const sharp=createRequire(new URL("../server/package.json",import.meta.url))("sharp");

export async function smokeDurableRestart({backendOrigin,workspaceRoot,restart}){
  // Exact catalog ID enables the same vision declaration as the product resolver.
  // The endpoint is still the isolated loopback fixture, never the real OpenAI API.
  const model="gpt-4o";
  let scenario;
  const fixture=http.createServer((req,res)=>{
    if(req.url==="/v1/models")return res.end(JSON.stringify({object:"list",data:[{id:model,object:"model"}]}));
    if(req.url!=="/v1/chat/completions"){res.writeHead(404);return res.end();}
    let raw="";
    req.on("data",c=>raw+=c);
    req.on("end",()=>{
      try{
        const body=JSON.parse(raw),edit=body.tools?.find(t=>t.function?.name==="edit");
        if(!body.stream)throw Error("Unexpected preparation model request");
        scenario.calls++;
        let content="",toolCall;
        if(scenario.vision){
          const image=body.messages?.flatMap(m=>Array.isArray(m.content)?m.content:[]).find(p=>p.type==="image_url");
          assert.equal(typeof image?.image_url?.url,"string");
          const encoded=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.image_url.url);
          assert.ok(encoded,"Expected native image payload");
          const pixels=Buffer.from(encoded[2],"base64");
          assert.ok(pixels.length>0&&pixels.toString("base64")===encoded[2]);
          scenario.imageBytes=pixels;
          scenario.imageMime=encoded[1];
          assert.equal(body.temperature,0.13);
          assert.equal(body.top_p,0.81);
          assert.equal(body.max_tokens??body.max_completion_tokens,777);
          scenario.imageVerified=true;
          content="Image fixture received.";
        }else if(scenario.fullCalls===0&&!edit&&body.tools?.some(t=>t.function?.name==="tool_search")){
          toolCall={id:"search-"+scenario.calls,type:"function",function:{name:"tool_search",arguments:JSON.stringify({query:"edit file replace text"})}};
        }else if(scenario.fullCalls===0&&edit){
          const full=Boolean(edit.function.parameters?.properties?.path);
          if(full)scenario.fullCalls++;
          content=full?"Waiting for the edit. ":"";
          toolCall={id:"fixture-"+scenario.calls,type:"function",function:{name:"edit",arguments:JSON.stringify(full?{path:scenario.filename,edits:[{oldText:scenario.oldText,newText:scenario.newText}]}:{})}};
        }else{content="Edit request settled.";}
        const common={id:"fixture-"+scenario.calls,created:Math.floor(Date.now()/1000),model,object:"chat.completion.chunk"};
        res.writeHead(200,{"Content-Type":"text/event-stream"});
        const chunk=(delta,finish_reason=null)=>res.write("data: "+JSON.stringify({...common,choices:[{index:0,delta,finish_reason}]})+"\n\n");
        chunk({role:"assistant",content});
        if(toolCall)chunk({tool_calls:[{index:0,...toolCall}]});
        chunk({},toolCall?"tool_calls":"stop");
        if(scenario.vision)res.write("data: "+JSON.stringify({...common,choices:[],usage:{prompt_tokens:122,completion_tokens:4,total_tokens:126}})+"\n\n");
        res.end("data: [DONE]\n\n");
      }catch(error){console.error("Restart fixture request rejected:",error instanceof Error?error.message:String(error));res.writeHead(500);res.end();}
    });
  });
  await new Promise((resolve,reject)=>{fixture.once("error",reject);fixture.listen(0,"127.0.0.1",resolve);});
  const login=async username=>{
    const r=await fetch(backendOrigin+"/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,password:"123456"})});
    assert.equal(r.status,200,"fixture login");return (await r.json()).data.token;
  };
  const owner=await login("Tomz"),foreign=await login("Dang");
  const request=(p,method="GET",body,signal,token=owner)=>fetch(backendOrigin+p,{method,headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},signal:signal??AbortSignal.timeout(60000),...(body!==undefined?{body:JSON.stringify(body)}:{})});
  const api=async(p,method="GET",body)=>{
    const r=await request(p,method,body);
    assert.ok(r.ok,p+" HTTP "+r.status);
    return (await r.json()).data;
  };
  const wait=async(fn)=>{
    const until=Date.now()+60000;
    while(Date.now()<until){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,250));}
    throw Error("Durable restart condition timeout");
  };
  try{
    const provider=await api("/language-models/providers","POST",{name:"Isolated fixture",endpoint:"http://127.0.0.1:"+fixture.address().port+"/v1",protocol:"openai-completions",apiKey:"fixture-only",models:[{id:model,name:model}]});
    await api("/language-models/bindings/main","PUT",{binding:{providerId:provider.id,modelId:model}});
    assert.deepEqual((await api("/language-models/bindings")).main,{providerId:provider.id,modelId:model});
    const w=await api("/chat-workspaces","POST",{name:"Restart fixture",rootPath:workspaceRoot});
    // Real authenticated upload and canonical chat admission with a protocol
    // fixture. Real provider vision is tested separately by the paid smoke.
    scenario={vision:true,calls:0,fullCalls:0,imageVerified:false};
    const role=await api("/roles","POST",{name:"Vision fixture",llmProfile:{temperature:0.13,topP:0.81,maxTokens:777}});
    const visionThread=await api("/threads","POST",{title:"Vision fixture",agentEnabled:true,workspaceId:w.id});
    await api("/threads/"+visionThread.id,"PATCH",{roleId:role.id});
    const png=await sharp({create:{width:32,height:32,channels:3,background:"#fa0000"}}).png().toBuffer();
    const form=new FormData();form.append("file",new Blob([png],{type:"image/png"}),"fixture.png");
    const uploadResponse=await fetch(backendOrigin+"/attachments",{method:"POST",headers:{Authorization:"Bearer "+owner},body:form,signal:AbortSignal.timeout(10000)});
    assert.equal(uploadResponse.status,200);
    const uploaded=(await uploadResponse.json()).data;
    const visionUser=randomUUID();
    const visionResponse=await request("/proxy/chat/default","POST",{id:visionThread.id,messageId:visionUser,clientRequestId:randomUUID(),agentEnabled:true,messages:[{id:visionUser,role:"user",parts:[{type:"text",text:"Describe this attached image."},{type:"image",image:uploaded.url,fileId:uploaded.id,mediaType:uploaded.contentType}]}]});
    assert.equal(visionResponse.status,200);
    const visionStream=await visionResponse.text();
    const visionMessages=(await api("/threads/"+visionThread.id)).messages;
    const visionAssistant=visionMessages.find(m=>m.role==="assistant");
    assert.ok(visionAssistant?.metadata?.agent?.runId);
    const visionRun=await api("/agent/runs/"+visionAssistant.metadata.agent.runId);
    assert.equal(visionRun.status,"completed",JSON.stringify({status:visionRun.status,error:visionRun.error??visionRun.errorMessage??null,calls:scenario.calls,imageVerified:scenario.imageVerified}));
    assert.equal(visionAssistant.content,"Image fixture received.");
    assert.equal(visionMessages[0].parts.find(p=>p.type==="image").image,uploaded.url);
    assert.ok(scenario.imageVerified);assert.equal(scenario.calls,1);
    const decoded=await sharp(scenario.imageBytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
    assert.equal(decoded.info.width,32);assert.equal(decoded.info.height,32);
    assert.ok(decoded.data.every((value,index)=>index%3===0?value>=240:value<=15),"Image pixels must preserve the synthetic red square");
    assert.ok(visionStream.includes('"kind":"terminal"'));
    console.log(JSON.stringify({pass:true,mode:"vision",runId:visionRun.id,actualHttpUpload:true,nativeImageWire:true,roleParams:true,visibleAttachmentPreserved:true,status:visionRun.status,calls:scenario.calls}));
    for(const mode of ["approve","cancel"]){
      scenario={filename:mode+".txt",oldText:"OLD-"+randomUUID(),newText:"NEW-"+randomUUID(),calls:0,fullCalls:0};
      const note=path.join(workspaceRoot,scenario.filename);
      fs.writeFileSync(note,scenario.oldText+"\n");
      const thread=await api("/threads","POST",{title:"Restart "+mode,agentEnabled:true,workspaceId:w.id});
      const userId=randomUUID(),prompt="Use edit on "+scenario.filename+" to replace "+scenario.oldText+" with "+scenario.newText+". Wait for approval.";
      const initialSubscription=new AbortController();
      const chat=await request("/proxy/chat/default","POST",{id:thread.id,messageId:userId,clientRequestId:randomUUID(),agentEnabled:true,messages:[{id:userId,role:"user",parts:[{type:"text",text:prompt}]}]},initialSubscription.signal);
      assert.equal(chat.status,200);
      const first=chat.text().catch(()=>null);
      const detail=()=>api("/threads/"+thread.id);
      const assistant=await wait(async()=> (await detail()).messages.find(m=>m.role==="assistant"&&m.metadata?.agent?.runId));
      const runId=assistant.metadata.agent.runId,runPath="/agent/runs/"+runId;
      const pending=()=>wait(async()=>{
        const r=await api(runPath);
        if(["completed","failed","blocked","cancelled"].includes(r.status))throw Error("Terminal before approval: "+r.status);
        return r.status==="waiting_approval"?r.pendingApproval:null;
      });
      const approval=await pending();
      assert.equal(approval.toolId,"edit");assert.equal(scenario.fullCalls,1);
      assert.equal(fs.readFileSync(note,"utf8"),scenario.oldText+"\n");
      const callsBefore=scenario.calls;
      const tracePath="/threads/"+thread.id+"/trajectory/runs/"+runId;
      const traceBefore=await api(tracePath+"?limit=40");
      assert.equal(traceBefore.source,"live");
      const editRow=traceBefore.rows.find(row=>row.kind==="tool"&&row.toolId==="edit");
      assert.ok(editRow,"Waiting edit missing from native trajectory");
      assert.equal(editRow.status,"approval_wait");
      const editDetail=await api(tracePath+"/rows/"+editRow.id+"?conversationId=1");
      assert.ok(editDetail.arguments.preview.includes(scenario.filename));
      assert.equal(editDetail.result.state,"not_recorded");
      const deniedTrace=await request(tracePath,"GET",undefined,undefined,foreign);
      assert.equal(deniedTrace.status,404);await deniedTrace.body?.cancel();
      assert.equal(scenario.calls,callsBefore);
      initialSubscription.abort();await first;
      await restart();
      const parked=await api(tracePath+"?limit=40");
      assert.equal(parked.source,"history");
      assert.deepEqual(parked.rows.find(row=>row.id===editRow.id),editRow);
      assert.equal(scenario.calls,callsBefore);
      const disconnected=await request(runPath+"/events");
      assert.equal(disconnected.status,404);await disconnected.body?.cancel();
      for(const suffix of ["/recover","/approve","/cancel"]){
        const wrong=await request(runPath+suffix,"POST",{approvalId:approval.id},undefined,foreign);
        assert.equal(wrong.status,404,"foreign "+suffix);await wrong.body?.cancel();
      }
      const recovered=await request(runPath+"/recover","POST",{});
      assert.equal(recovered.status,200,recovered.ok?"recovery":"recover: "+await recovered.text());
      const second=recovered.text();
      const restored=await pending();
      assert.equal(restored.id,approval.id);assert.equal(restored.toolCallId,approval.toolCallId);
      assert.equal(scenario.calls,callsBefore);
      const stale=await request(runPath+"/approve","POST",{approvalId:"stale"});
      assert.equal(stale.status,400);await stale.body?.cancel();
      await api(runPath+"/"+mode,"POST",mode==="approve"?{approvalId:approval.id}:{});
      const final=await wait(async()=>{
        const r=await api(runPath);return ["completed","blocked","failed","cancelled"].includes(r.status)?r:null;
      });
      await second;
      assert.equal(final.status,mode==="approve"?"completed":"cancelled");
      assert.equal(fs.readFileSync(note,"utf8"),(mode==="approve"?scenario.newText:scenario.oldText)+"\n");
      const traceAfter=await api(tracePath+"?limit=40");
      assert.equal(traceAfter.source,"history");
      const settledEdit=traceAfter.rows.find(row=>row.id===editRow.id);
      assert.ok(settledEdit,"Original edit disappeared");
      if(mode==="approve")assert.equal(settledEdit.status,"completed");
      const settledDetail=await api(tracePath+"/rows/"+editRow.id+"?conversationId=1");
      assert.deepEqual(settledDetail.arguments,editDetail.arguments);
      if(mode==="approve")assert.equal(settledDetail.result.state,"available");
      const messages=(await detail()).messages;
      assert.deepEqual(messages.map(m=>m.id),[userId,assistant.id]);
      assert.equal(messages[1].metadata.agent.status,final.status);
      assert.equal(scenario.fullCalls,1);
      if(mode==="cancel")assert.equal(scenario.calls,callsBefore);
      const replay=await request(runPath+"/events");
      assert.equal(replay.status,200);assert.ok((await replay.text()).includes('"kind":"terminal"'));
      console.log(JSON.stringify({pass:true,mode,runId,messageId:assistant.id,approvalId:approval.id,backendRestart:true,sameApproval:true,trajectoryAcrossRestart:true,editRow:editRow.id,editStatus:settledEdit.status,callsBefore,callsAfter:scenario.calls,fullCalls:scenario.fullCalls,status:final.status}));
    }
  }finally{
    fixture.closeAllConnections?.();
    await new Promise(resolve=>fixture.close(resolve));
  }
}
