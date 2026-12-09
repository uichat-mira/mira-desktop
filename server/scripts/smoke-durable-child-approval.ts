/** AGT-081 isolated real-model or deterministic crash-injection fixture.
 * Each invocation is a separate project Node process; no live user DB.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Harness } from "@earendil-works/pi-durable";
import { openDurableCandidate } from "../src/agent/durable-runtime/session";
import { createModels } from "pi-ai-durable";
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import { initializeAuthDatabase } from "../src/db/auth.db";
import { initializeModelConfigDatabase } from "../src/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "../src/db/knowledge-base.db";
import { initializeRoleDatabase } from "../src/db/role.db";
import { initializeThreadDatabase } from "../src/db/thread.db";
import { agentRunRepository } from "../src/db/repositories/agent-run.repository";
import { resetDatabaseClients, modelConfigRepository } from "../src/db";
import { MANAGED_AGENT_TASK_PARAMS, MANAGED_TASK_PARAMS } from "../src/services/model-config.defaults";
import { providerSettingsService } from "../src/services/provider-settings.service";
import { threadService } from "../src/services/thread.service";
import { clearHarnessRegistry, registerTool } from "../src/harness/registry";
import { readTool } from "../src/tools/native/read.tool";
import { editTool } from "../src/tools/native/edit.tool";
import { agentRunStore, configureAgentRunPersistence } from "../src/agent/run-store";
import { createAgentGoal } from "../src/agent/nodes/goal-plan";
import { startAgentRunControlLease, finishAgentRunControl } from "../src/agent/run-control";
import { getTestArtifactDir } from "../src/test-support/artifacts";
import { openConfiguredDurableApprovalMain, openPreparedDurableMain } from "../src/agent/durable-runtime/candidate";
import type { NativeLoopConnection } from "../src/agent/native-loop/engine";
import type { DurableApprovalIdentity } from "../src/agent/durable-runtime/approval-gate";

async function main() {
  const [phase, name, mode = "real", budgetMode] = process.argv.slice(2);
  assert.ok(budgetMode === undefined || budgetMode === "budget");
  assert.equal(process.version,"v26.13.1");
  assert.ok(["start","approve","crash","recover","deny","create-crash","submit-crash","recover-create","cancel"].includes(phase));
  assert.ok(name && name === path.basename(name) && name !== "." && name !== "..");
  assert.ok(mode === "real" || mode === "faux");
  assert.ok(mode === "faux" || phase === "start" || phase === "approve" || phase === "deny" || phase === "cancel");
  const root = getTestArtifactDir("durable-child-approval",name);
  const workspace = path.join(root,"workspace");
  const filename = "note.txt";
  const note = path.join(workspace,filename);
  const receipts = path.join(root,"effects.jsonl");
  const attempts = path.join(root,"attempts.jsonl");
  const start = phase === "start" || phase === "create-crash" || phase === "submit-crash";
  const receiptFile = path.join(root,"start.json");
  assert.equal(process.env.DATABASE_URL, "file:" + path.join(root,"application.sqlite"));
  if(start) assert.ok(!fs.existsSync(receiptFile) && !fs.existsSync(note));
  else assert.ok(fs.existsSync(receiptFile) && fs.existsSync(note));
  fs.mkdirSync(workspace,{recursive:true});
  initializeAuthDatabase(); initializeModelConfigDatabase(); initializeKnowledgeBaseDatabase();
  initializeRoleDatabase(); initializeThreadDatabase();
  configureAgentRunPersistence({
    create: run=>{agentRunRepository.createPersistedRun(run);},get:agentRunRepository.get.bind(agentRunRepository),update:agentRunRepository.update.bind(agentRunRepository),
  });
  const oldText=start?"OLD-"+randomUUID().slice(0,8):JSON.parse(fs.readFileSync(receiptFile,"utf8")).oldText;
  const newText=start?"NEW-"+randomUUID().slice(0,8):JSON.parse(fs.readFileSync(receiptFile,"utf8")).newText;
  if(start)fs.writeFileSync(note,oldText+"\n");
  const args={path:filename,edits:[{oldText,newText}]};
  // Instrument the actual production tool at its external effect boundary.
  // SIGKILL only this disposable process AFTER the real edit returns.
  clearHarnessRegistry();registerTool(readTool);registerTool({...editTool,execute:async input=>{
    fs.appendFileSync(attempts,JSON.stringify({pid:process.pid,invocationId:input.invocationId})+"\n");
    const result=await editTool.execute(input);
    fs.appendFileSync(receipts,JSON.stringify({pid:process.pid,invocationId:input.invocationId})+"\n");
    if(phase==="crash")process.kill(process.pid,"SIGKILL");
    return result;
  }});
  if(start&&mode==="real"){
    const key=process.env.RESEARCH_API_KEY, baseUrl=process.env.RESEARCH_BASE_URL,model=process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
    assert.ok(key&&baseUrl&&model);const url=new URL(baseUrl);assert.equal(url.protocol,"https:");assert.ok(!url.username&&!url.password&&!url.search&&!url.hash);
    const provider=providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"AGT-081 isolated fixture",baseUrl,apiKey:key});
    for(const type of ["llm","task","agentTask"] as const)modelConfigRepository.upsertDefault({type,name:model,providerConnectionId:provider.id,remoteModelId:model,
      params:JSON.stringify({contextWindow:128000,...(type==="agentTask"?MANAGED_AGENT_TASK_PARAMS:type==="task"?MANAGED_TASK_PARAMS:{maxTokens:2048,temperature:0})})});
  }
  const previous=start?undefined:JSON.parse(fs.readFileSync(receiptFile,"utf8"));
  const messages=[{role:"user" as const,content:"Use delegate_task to delegate the following bounded edit to your Child Agent (do not edit yourself): in the existing workspace file note.txt, replace "+oldText+" with "+newText+". Wait for the Child tool evidence and then tell me the exact new text based on its result."}];
  const run=start?agentRunStore.create({userId:1,threadId:threadService.createThread({userId:1,title:"AGT-081 approval"}).id,
    goal:createAgentGoal(messages[0].content),runtimeInput:{messages,workspaceRoot:workspace}}):agentRunStore.get(previous.runId);
  assert.ok(run?.runtimeInput);
  if(start)agentRunStore.update(run.id,{status:"running"});
  const lease=startAgentRunControlLease(run.id);
  const input={...run.runtimeInput,runId:run.id,threadId:run.threadId,userId:run.userId,goal:run.goal,runControlLeaseId:lease.leaseId};
  const options={storageRoot:path.join(root,"durable"),maxTurns:8,child:true,approval:start?"start" as const:"resume" as const,...(budgetMode?{budget:{maxRequests:8,maxWallMs:240_000}}:{})};
  const timer=setTimeout(()=>{console.error("Approval fixture deadline");process.exit(2)},90000);
  const faux=fauxProvider({provider:"fixture-llm"}),child=fauxProvider({provider:"fixture-agentTask"}),models=createModels();
  models.setProvider(faux.provider);models.setProvider(child.provider);
  if(start){
    faux.setResponses([fauxAssistantMessage(fauxToolCall("delegate_task",{goal:messages[0].content,acceptanceCriteria:["Exact edit and evidence"]},{id:"delegate-once"}),{stopReason:"toolUse"}),fauxAssistantMessage(newText)]);
    child.setResponses([fauxAssistantMessage(fauxToolCall("edit",args,{id:"edit-once"}),{stopReason:"toolUse"}),fauxAssistantMessage(newText)]);
  }else{
    faux.setResponses([fauxAssistantMessage(phase==="recover"?"Execution interrupted; reconcile before retry.":newText)]);
    child.setResponses([fauxAssistantMessage(phase==="recover"?"Execution interrupted; reconcile before retry.":newText)]);
  }
  if(phase==="create-crash"||phase==="submit-crash"){
    // Kill only this isolated fixture after the native Child creation commit,
    // before the delegate's continuation can submit the Child input.
    const open=Harness.open.bind(Harness);
    Harness.open=async(...args:Parameters<typeof Harness.open>)=>{
      const h=await open(...args);
      h.observeCommits({advance(publication){
        const child=publication.changes.find(c=>phase==="create-crash"
          ? c.type==="entry"&&c.value.kind==="mira.child.approval-scope.v1"
          : c.type==="submission"&&c.value.requestId?.startsWith("delegate:")&&c.value.type==="input");
        if(child&&(child.type==="entry"||child.type==="submission")){
          fs.writeFileSync(receiptFile,JSON.stringify({pid:process.pid,runId:run.id,oldText,newText,childConversationId:child.value.conversationId}),{mode:0o600});
          process.kill(process.pid,"SIGKILL");
        }
      },end(){}});
      return h;
    };
  }
  const handle=mode==="real"?await openConfiguredDurableApprovalMain(input,options):await openPreparedDurableMain(input,options,{
    models,model:{provider:"fixture-llm",modelId:faux.getModel().id},childModel:{provider:"fixture-agentTask",modelId:child.getModel().id},sourceModel:{...faux.getModel(),api:"openai-completions",input:["text"]} as NativeLoopConnection["model"],
  },async()=>({toolExposure:{eligibleTools:["edit"],exposedTools:["edit"],toolMeta:[{toolId:"edit",title:editTool.definition.title,description:editTool.definition.description,domain:editTool.definition.domain,
    source:editTool.definition.source,inputSchema:editTool.definition.inputSchema,capabilities:editTool.definition.capabilities}]}}));
  try{
    if(phase==="recover-create"){
      assert.notEqual(previous.pid,process.pid);
      const result=await handle.wait();
      assert.equal(result.status,"blocked");
      assert.ok(result.answer.includes("uncertain"));
      assert.equal(fs.existsSync(attempts),false);
      assert.equal(fs.existsSync(receipts),false);
      assert.equal(fs.readFileSync(note,"utf8"),oldText+"\n");
      assert.deepEqual(await handle.pending(),[]);
      await handle.close();
      const native=await openDurableCandidate({storageRoot:options.storageRoot,owner:{userId:1,runId:run.id},
        models,model:{provider:"fixture-llm",modelId:faux.getModel().id}});
      try {
        assert.equal((await native.harness.inspect(native.context)).tasks.length,0);
        const created=await native.harness.commit(tx=>tx.scanConversations({},30),native.context);
        assert.equal(created.items.length,2);
        assert.ok(created.items.some(c=>c.id===previous.childConversationId&&c.owner?.conversationId===handle.conversationId));
      }finally{await native.close();}
      console.log(JSON.stringify({pass:true,phase,pid:process.pid,startPid:previous.pid,runId:run.id,childConversationId:previous.childConversationId,status:result.status,attemptCount:0,effectCount:0,activeTasks:0}));
      return;
    }
    if(start){
      let pending:Awaited<ReturnType<typeof handle.pending>>[number]|undefined;
      for(let i=0;i<800&&!pending;i++){pending=(await handle.pending())[0];if(!pending)await new Promise(r=>setTimeout(r,100));}
      assert.ok(pending,"Native approval wait not reached.");
      assert.notEqual(pending.identity.conversationId,handle.conversationId);assert.deepEqual(pending.approval.input,args);assert.equal(fs.readFileSync(note,"utf8"),oldText+"\n");assert.equal(fs.existsSync(receipts),false);assert.equal(fs.existsSync(attempts),false);
      const report={pass:true,phase,pid:process.pid,node:process.version,mode,runId:run.id,submissionId:handle.submissionId,conversationId:handle.conversationId,approval:pending,oldText,newText,attemptCount:0,effectCount:0};
      fs.writeFileSync(receiptFile,JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));
      return;
    }
    assert.notEqual(previous.pid,process.pid);assert.equal(handle.submissionId,previous.submissionId);assert.equal(handle.conversationId,previous.conversationId);
    const identity=previous.approval.identity as DurableApprovalIdentity;
    let delivered:string|undefined;
    if(phase!=="recover"){
      assert.equal(fs.readFileSync(note,"utf8"),oldText+"\n");assert.deepEqual(await handle.pending(),[previous.approval]);
      await assert.rejects(handle.decide(2,identity,true));assert.equal(await handle.decide(1,{...identity,inputHash:"wrong"},true),"not_pending");
      if(phase==="cancel")await handle.cancel();
      else {delivered=await handle.decide(1,identity,phase!=="deny");assert.equal(delivered,"delivered");}
      assert.notEqual(await handle.decide(1,identity,true),"delivered");
    }
    let finished=false;
    const completion=handle.wait().finally(()=>{finished=true;});
    const unexpected:DurableApprovalIdentity[]=[];
    const monitor=(async()=>{
      while(!finished){
        for(const p of await handle.pending()){
          if(p.identity.taskId===identity.taskId)continue;
          unexpected.push(p.identity);
          assert.equal(await handle.decide(1,p.identity,false),"delivered");
          console.log(JSON.stringify({unexpectedApprovalDenied:{conversationId:p.identity.conversationId,taskId:p.identity.taskId,toolId:p.identity.toolId}}));
        }
        if(!finished)await new Promise(r=>setTimeout(r,250));
      }
    })();
    const [result]=await Promise.all([completion,monitor]);
    const attemptCount=fs.existsSync(attempts)?fs.readFileSync(attempts,"utf8").trim().split("\n").length:0;
    const effectCount=fs.existsSync(receipts)?fs.readFileSync(receipts,"utf8").trim().split("\n").length:0;
    const results=result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult");
    const match=results.find(m=>{
      const d=m.details as {childConversationId?:number;evidence?:{nativeTaskId?:number;frozenCallId?:string;inputHash?:string}[]}|undefined;
      return d?.childConversationId===identity.conversationId&&d.evidence?.some(e=>e.nativeTaskId===identity.taskId&&e.frozenCallId===identity.frozenCallId&&e.inputHash===identity.inputHash);
    });
    if(phase==="approve"){
      assert.equal(result.status,"answered");assert.ok(result.answer.includes(newText));assert.equal(attemptCount,1);assert.equal(effectCount,1);assert.equal(fs.readFileSync(note,"utf8"),newText+"\n");
      assert.equal(result.evidence.toolExecutions.length,0);assert.equal(result.evidence.observations.length,1);assert.ok(match&&!match.isError);
    }else if(phase==="recover"){
      assert.equal(attemptCount,1);assert.equal(effectCount,1);assert.equal(fs.readFileSync(note,"utf8"),newText+"\n");assert.notEqual(result.status,"answered");
      // The parent may be natively aborted when its owned Child is stopped.
      // Verify the exact interrupted Child ToolTask, not a synthesized parent detail.
      assert.equal(result.status,"blocked");assert.equal(result.effectsUncertain,true);
      assert.ok(results.some(m=>m.toolName==="delegate_task"&&m.isError));
      assert.ok(result.accounting.perConversation.some(c=>c.conversationId===identity.conversationId&&c.calls.some(call=>
        call.taskId===identity.taskId&&call.callId===identity.nativeCallId&&call.toolId==="edit"&&
        call.isError&&call.effectsUncertain&&call.diagnostics.includes("interrupted"))));

    }else if(phase==="deny"||phase==="cancel"){if(phase==="cancel")assert.equal(result.status,"cancelled");assert.equal(attemptCount,0);assert.equal(effectCount,0);assert.equal(fs.readFileSync(note,"utf8"),oldText+"\n");}
    if(budgetMode){
      assert.ok(result.budget);
      assert.equal(result.requests,result.budget.admissions.length);
      assert.ok(result.requests<=8);
      const nativeTokens=Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0);
      const receiptTokens=result.accounting.perConversation.flatMap(c=>c.responses).reduce((n,r)=>n+(r.reportedTokens??0),0);
      assert.equal(nativeTokens,receiptTokens);
      if(phase==="cancel")assert.equal(result.budget.stop,"cancelled");
    }
    const report={pass:true,phase,pid:process.pid,startPid:previous.pid,node:process.version,mode,runId:run.id,submissionId:handle.submissionId,
      conversationId:handle.conversationId,identity,delivered,attemptCount,effectCount,status:result.status,requests:result.requests,budget:result.budget,unexpectedApprovalsDenied:unexpected.length,answer:result.answer,usage:result.usage,evidence:result.evidence,results};
    fs.writeFileSync(path.join(root,phase+".json"),JSON.stringify(report,null,2),{mode:0o600});
    console.log(JSON.stringify({...report,evidence:result.evidence.toolExecutions.map(e=>({toolId:e.toolId,toolCallId:e.toolCallId,inputHash:e.inputHash,invocationId:e.invocationId,status:e.status})),results:results.map(r=>({isError:r.isError,details:r.details})),answer:result.answer}));
  }finally{clearTimeout(timer);await handle.close();finishAgentRunControl(run.id,lease.leaseId);resetDatabaseClients();clearHarnessRegistry();}
}
main().catch(e=>{console.error("Approval fixture failed:",e instanceof Error?e.message:"unknown");process.exit(1)});
