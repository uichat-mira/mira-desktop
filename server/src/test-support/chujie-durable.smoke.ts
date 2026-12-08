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
import { chujieActTool } from "@/mcp/tools/chujie-act.tool";
import { chujieLookTool } from "@/mcp/tools/chujie-look.tool";
import { resolveChujieReadiness } from "@/services/chujie-observation.service";
import { configureAgentRunPersistence, agentRunStore } from "@/agent/run-store";
import { openConfiguredDurableApprovalMain } from "@/agent/durable-runtime/candidate";
import { startDurableChat, readDurableChatRun, decideDurableChat, cancelDurableChat } from "@/agent/durable-runtime/chat-transport";
import { resolveHarnessToolExposure } from "@/harness/exposure";

async function run(){
  const root=process.env.MIRA_BROWSER_SMOKE_USER_DATA!,marker=process.env.MIRA_BROWSER_SMOKE_MARKER!;
  const model=process.env.RESEARCH_MODELS?.split(",")[0]?.trim(),key=process.env.RESEARCH_API_KEY,baseUrl=process.env.RESEARCH_BASE_URL;
  assert.ok(root&&marker&&process.send&&model&&key&&baseUrl);
  assert.ok(process.env.DATABASE_URL?.startsWith("file:"+root));
  const endpoint=new URL(baseUrl);
  assert.equal(endpoint.protocol,"https:");assert.ok(!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash);
  process.env.MIRA_DEBUG_DURABLE_CHAT="1";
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
  registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
  assert.ok(!resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds.includes("chujie_look"));
  const go=new Promise<void>(resolve=>process.once("message",()=>resolve()));
  process.send({type:"smoke-ready",profileId,threadId:thread.id});await go;
  const workspace=path.join(root,"workspace");fs.mkdirSync(workspace,{recursive:true});
  const prompt="This is a disposable browser fixture. First personally inspect the current native Chujie Browser tab, using tool search if needed. Then delegate to a Child Agent: on the same tab fill Query fixture with exactly "+marker+", then observe a fresh snapshot and click Continue, then observe the actual Applied receipt. Return the exact receipt from the Child. Never navigate elsewhere. Do not invent receipt. Use only Chujie tools for page operations.";
  const parentId="fixture-user",assistantId="fixture-assistant";
  threadService.createMessage(thread.id,user.id,{id:parentId,role:"user",content:prompt,parts:[{type:"text",text:prompt}]});
  let native:Awaited<ReturnType<typeof openConfiguredDurableApprovalMain>>|undefined;
  let result:Awaited<ReturnType<NonNullable<typeof native>["wait"]>>|undefined;
  const started=startDurableChat({threadId:thread.id,userId:user.id,parentId,assistantMessageId:assistantId,goalText:prompt,
    runtimeInput:{messages:[{role:"user",content:prompt}],workspaceRoot:workspace}},
    async(input,options)=>{
      assert.equal(resolveChujieReadiness().state,"ready");
      native=await openConfiguredDurableApprovalMain(input,{...options,storageRoot:path.join(root,"native"),skills:false,maxTurns:32,budget:{maxRequests:32,maxWallMs:180000}});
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
      const allow=p.toolId==="chujie_act"&&p.input?.tabId==="fixture-target"&&
        (action?.kind==="click"||action?.kind==="fill"&&action.value===marker);
      if(allow)await assert.rejects(decideDurableChat(current,user.id,p.id,true),/original live local profile/);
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
    assert.ok(saved.content.includes("Applied: "+marker),saved.content);
    assert.equal(decisions.filter(d=>d.allow&&d.kind==="fill").length,1);
    assert.equal(decisions.filter(d=>d.allow&&d.kind==="click").length,1);
    assert.ok(decisions.some(d=>d.allow&&d.child),"Child did not perform actual browser action");
    assert.ok(!JSON.stringify(current).includes(token)&&!projection.includes(token));
    assert.equal(resolveChujieReadiness().state,"unavailable");
    assert.ok(result);
    const report={pass:true,model,runId:current.id,status:current.status,decisions,marker,answer:saved.content,requests:result.requests,
      tokens:Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0)};
    console.log(JSON.stringify(report));
  }finally{
    if(agentRunStore.get(started.run.id)?.status==="running")await cancelDurableChat(agentRunStore.get(started.run.id)!,user.id).catch(()=>{});
  }
}
run().then(()=>process.exit(0)).catch(error=>{console.error("Durable browser fixture failed:",error instanceof Error?error.message:"unknown");process.exit(1)});
