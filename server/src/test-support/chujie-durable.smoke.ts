// Isolated Electron-owned child. Real model and native browser host; no
// production profile, live workspace, or arbitrary browser mutation.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initializeAuthDatabase, createLocalLoginAccessToken, verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories/user.repository";
import { browserSettingsRepository } from "@/db/repositories/browser-settings.repository";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { modelConfigRepository } from "@/db";
import { providerSettingsService } from "@/services/provider-settings.service";
import { threadService } from "@/services/thread.service";
import { registerTool, clearHarnessRegistry } from "@/harness/registry";
import { chujieActTool } from "@/tools/native/chujie-act.tool";
import { chujieLookTool } from "@/tools/native/chujie-look.tool";
import { resolveChujieReadiness } from "@/services/chujie-observation.service";
import { configureAgentRunPersistence, agentRunStore } from "@/agent/run-store";
import { openConfiguredDurableApprovalMain } from "@/agent/durable-runtime/candidate";
import { startDurableChat, readDurableChatRun, decideDurableChat, cancelDurableChat } from "@/agent/durable-runtime/chat-transport";
import type { ConversationId } from "@earendil-works/pi-durable";
import { prepareNativeVisualMcpFixture } from "./native-visual-mcp-fixture";
import { clearExternalMcpServers } from "@/mcp/external";
import { resolveDurableMainModel } from "@/agent/durable-runtime/configured-model";
import { openDurableCandidate } from "@/agent/durable-runtime/session";
import { resolveHarnessToolExposure } from "@/harness/exposure";

async function run(){
  const vision=process.env.MIRA_BROWSER_SMOKE_PHASE==="durable-vision";
  const root=process.env.MIRA_BROWSER_SMOKE_USER_DATA!,marker=process.env.MIRA_BROWSER_SMOKE_MARKER!;
  const model=process.env.RESEARCH_MODELS?.split(",")[0]?.trim(),key=process.env.RESEARCH_API_KEY,baseUrl=process.env.RESEARCH_BASE_URL;
  assert.ok(root&&marker&&process.send&&model&&key&&baseUrl);
  assert.ok(process.env.DATABASE_URL?.startsWith("file:"+root));
  const endpoint=new URL(baseUrl);
  assert.equal(endpoint.protocol,"https:");assert.ok(!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash);
  process.env.MIRA_AGENT_RUNTIME="durable";
  initializeAuthDatabase();initializeRoleDatabase();initializeModelConfigDatabase();initializeKnowledgeBaseDatabase();initializeThreadDatabase();
  const user=userRepository.create({username:"durable-browser-fixture",passwordHash:"unused",role:"user",isActive:true});
  const token=createLocalLoginAccessToken({id:user.id,username:user.username,role:"user"});
  const profileId=verifyLocalBrowserProfileToken(token);assert.ok(profileId);
  browserSettingsRepository.updateApprovalMode(profileId,"confirm");
  const thread=threadService.createThread({userId:user.id,title:"Isolated Durable Chujie"});
  const connection=providerSettingsService.createProviderConnection({templateCode:"openai-compatible-custom",displayName:"AGT-092 isolated",baseUrl,apiKey:key});
  for(const type of ["llm","task","agentTask"] as const)modelConfigRepository.upsertDefault({type,name:model,params:JSON.stringify({maxTokens:4096,contextWindow:128000,temperature:0}),providerConnectionId:connection.id,remoteModelId:model});
  configureAgentRunPersistence({create:r=>{agentRunRepository.createPersistedRun(r)},get:agentRunRepository.get.bind(agentRunRepository),update:agentRunRepository.update.bind(agentRunRepository),complete:agentRunRepository.complete.bind(agentRunRepository)});
  clearHarnessRegistry();
  registerTool(chujieLookTool,{resolveReadiness:resolveChujieReadiness});
  if(!vision)registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
  const visual=vision?await prepareNativeVisualMcpFixture(root):undefined;
  assert.ok(!resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds.includes("chujie_look"));
  const go=new Promise<void>(resolve=>process.once("message",()=>resolve()));
  process.send({type:"smoke-ready",profileId,threadId:thread.id});await go;
  const workspace=path.join(root,"workspace");fs.mkdirSync(workspace,{recursive:true});
  const prompt=vision
    ?"This is a disposable visual test. First personally use chujie_look mode screenshot on the selected native browser tab to read its six-digit receipt. Then delegate a bounded task to Child: discover the MCP tool get_visual_receipt, call it once, read the TOP row of six digits, and report ONLY that top row in Child's final answer; never report the bottom row in words. Set includeImageEvidence:true on delegate_task because Main must inspect the bottom row pixels independently. Main should return three labeled exact six-digit numbers: browser, top, bottom. Use only those tools and tool search; never guess or read files."
    :"This is a disposable browser fixture. First personally inspect the current native Chujie Browser tab, using tool search if needed. Then delegate to a Child Agent: on the same tab fill Query fixture with exactly "+marker+", then observe a fresh snapshot and click Continue, then observe the actual Applied receipt. Return the exact receipt from the Child. Never navigate elsewhere. Do not invent receipt. Use only Chujie tools for page operations.";
  const parentId="fixture-user",assistantId="fixture-assistant";
  threadService.createMessage(thread.id,user.id,{id:parentId,role:"user",content:prompt,parts:[{type:"text",text:prompt}]});
  let native:Awaited<ReturnType<typeof openConfiguredDurableApprovalMain>>|undefined;
  let result:Awaited<ReturnType<NonNullable<typeof native>["wait"]>>|undefined;
  const started=startDurableChat({threadId:thread.id,userId:user.id,parentId,assistantMessageId:assistantId,goalText:prompt,
    runtimeInput:{messages:[{role:"user",content:prompt}],workspaceRoot:workspace}},
    async(input,options)=>{
      assert.equal(resolveChujieReadiness().state,"ready");
      native=await openConfiguredDurableApprovalMain(input,{...options,storageRoot:path.join(root,"native"),skills:false,maxTurns:32});
      const handle=native;
      return {...handle,wait:async()=>result=await handle.wait()};
    },token);
  // SSE disconnect must not revoke the native driver while it owns the turn.
  started.stream.destroy();
  const decisions:{toolId:string;kind:unknown;allow:boolean;child:boolean}[]=[];
  const seen=new Set<string>();
  // Observe committed application status; approval exact identity is checked
  // by the real native handler, never inferred from the model.
  const settled=started.settled.then(()=>true);
  try{
    const deadline=Date.now()+190000;
    while(Date.now()<deadline){
      if(await Promise.race([settled,new Promise<false>(r=>setTimeout(()=>r(false),120))]))break;
      const current=agentRunStore.get(started.run.id)!;
      if(current.status!=="running")continue;
      const visible=await readDurableChatRun(current,user.id);
      const p=visible.pendingApproval;
      if(!p||seen.has(p.id))continue;
      seen.add(p.id);
      const exact=(await native!.pending()).find(x=>x.identity.approvalId===p.id)!;
      const action=p.input?.action as {kind?:string;value?:string}|undefined;
      const allow=visual?p.toolId===visual.toolId&&Object.keys(p.input??{}).length===0:p.toolId==="chujie_act"&&p.input?.tabId==="fixture-target"&&
        (action?.kind==="click"||action?.kind==="fill"&&action.value===marker);
      if(allow&&!vision)await assert.rejects(decideDurableChat(current,user.id,p.id,true),/original live local profile/);
      await decideDurableChat(current,user.id,p.id,allow,token);
      decisions.push({toolId:p.toolId,kind:action?.kind,allow,child:exact.identity.conversationId!==1});
    }
    await started.settled;
    // Driver closed the handle. Native results are obtained from the safe
    // application projection plus independently observed Electron DOM.
    const saved=threadService.getMessageById(assistantId,user.id)!;
    const current=agentRunRepository.get(started.run.id)!;
    const projection=JSON.stringify(saved.parts);
    assert.equal(current.status,"completed");
    if(visual){
      assert.ok(result);
      const records=result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult");
      const browser=records.find(m=>m.toolName==="chujie_look"&&!m.isError&&m.content.some(b=>b.type==="image"));
      const delegated=records.find(m=>m.toolName==="delegate_task"&&!m.isError&&m.content.some(b=>b.type==="image"&&b.data===visual.data));
      assert.ok(browser,"Main did not receive a native screenshot");
      assert.ok(delegated,"Main did not receive the actual Child image");
      assert.ok(saved.content.includes(marker),"Main failed canvas-only browser digits");
      assert.ok(saved.content.includes(visual.top)&&saved.content.includes(visual.bottom),"Main failed MCP image digits");
      assert.equal(fs.readFileSync(visual.calls,"utf8"),"call\n");
      assert.equal(decisions.filter(d=>d.allow&&d.child&&d.toolId===visual.toolId).length,1);
      assert.ok(!projection.includes(visual.data)&&!JSON.stringify(delegated.details).includes(visual.data));
      const details=delegated.details as {childConversationId:ConversationId;childAnswerEntry:number;evidence:{entryId:number;toolId:string;nativeCallId:string}[]};
      const binding=resolveDurableMainModel(true);
      const reopened=await openDurableCandidate({storageRoot:path.join(root,"native"),owner:{userId:user.id,runId:current.id},models:binding.models,model:binding.model});
      try{
        const child=await reopened.harness.conversation(details.childConversationId,reopened.context);assert.ok(child);
        const entries=(await child.context(reopened.context)).entries;
        const ref=details.evidence.find(e=>e.toolId===visual.toolId);assert.ok(ref);
        const receipt=entries.find(e=>e.id===ref.entryId)?.model?.find(m=>m.role==="toolResult"&&m.toolCallId===ref.nativeCallId);
        assert.ok(receipt?.role==="toolResult"&&!receipt.isError&&receipt.content.some(b=>b.type==="image"&&b.data===visual.data));
        const answer=entries.find(e=>e.id===details.childAnswerEntry)?.model?.flatMap(m=>m.role==="assistant"?m.content:[]).filter(b=>b.type==="text").map(b=>b.text).join(" ")??"";
        assert.ok(answer.includes(visual.top)&&!answer.includes(visual.bottom),"Child must read top, not disclose bottom");
        assert.ok(delegated.content.every(b=>b.type!=="text"||!b.text.includes(visual.bottom)),"Bottom code leaked through text");
      }finally{await reopened.close();}
      console.log(JSON.stringify({pass:true,model,runId:current.id,status:current.status,canvasOnly:true,childTop:true,mainBottom:true,actualChildImage:true,decisions,committedResponses:result.accounting.committedResponses,tokens:Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0)}));
      return;
    }
    assert.ok(saved.content.includes("Applied: "+marker),saved.content);
    assert.equal(decisions.filter(d=>d.allow&&d.kind==="fill").length,1);
    assert.equal(decisions.filter(d=>d.allow&&d.kind==="click").length,1);
    assert.ok(decisions.some(d=>d.allow&&d.child),"Child did not perform actual browser action");
    assert.ok(!JSON.stringify(current).includes(token)&&!projection.includes(token));
    assert.equal(resolveChujieReadiness().state,"unavailable");
    assert.ok(result);
    const report={pass:true,model,runId:current.id,status:current.status,decisions,marker,answer:saved.content,committedResponses:result.accounting.committedResponses,
      tokens:Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0)};
    console.log(JSON.stringify(report));
  }finally{
    if(vision)clearExternalMcpServers();
    if(agentRunStore.get(started.run.id)?.status==="running")await cancelDurableChat(agentRunStore.get(started.run.id)!,user.id).catch(()=>{});
  }
}
run().then(()=>process.exit(0)).catch(error=>{console.error("Durable browser fixture failed:",error instanceof Error?error.message:"unknown");process.exit(1)});
