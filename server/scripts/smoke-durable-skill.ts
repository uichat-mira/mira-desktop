/** Explicit real-model smoke: only disposable workspace, in-memory application
 * DB, actual registered read/list tools, and a separately owned native Session.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { initializeAuthDatabase } from "../src/db/auth.db";
import { initializeModelConfigDatabase } from "../src/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "../src/db/knowledge-base.db";
import { initializeRoleDatabase } from "../src/db/role.db";
import { initializeThreadDatabase } from "../src/db/thread.db";
import { resetDatabaseClients, modelConfigRepository } from "../src/db";
import { providerSettingsService } from "../src/services/provider-settings.service";
import { threadService } from "../src/services/thread.service";
import { clearHarnessRegistry, registerTool } from "../src/harness/registry";
import { readTool } from "../src/mcp/tools/read.tool";
import { listTool } from "../src/mcp/tools/list.tool";
import { agentRunStore } from "../src/agent/run-store";
import { createAgentGoal } from "../src/agent/nodes/goal-plan";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../src/agent/run-control";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import { runConfiguredDurableMain } from "../src/agent/durable-runtime/candidate";
import { resolveDurableMainModel } from "../src/agent/durable-runtime/configured-model";
import type { DurablePublicFrame, PublicActivity } from "../src/agent/durable-runtime/public-events";
import { openDurableCandidate } from "../src/agent/durable-runtime/session";

async function main() {
  const budgetMode=process.argv[2];
  assert.ok(budgetMode===undefined||["complete","limit","cancel"].includes(budgetMode));
  const budget=budgetMode?{maxRequests:budgetMode==="limit"?2:8,maxWallMs:70_000}:undefined;
  assert.equal(process.env.DATABASE_URL, "file::memory:");
  assert.equal(process.version, "v26.13.1");
  const key = process.env.RESEARCH_API_KEY, baseUrl = process.env.RESEARCH_BASE_URL, model = process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
  assert.ok(key && baseUrl && model, "Research connection unavailable.");
  const url = new URL(baseUrl);
  assert.equal(url.protocol, "https:");
  assert.ok(!url.username && !url.password && !url.search && !url.hash);
  initializeAuthDatabase(); initializeModelConfigDatabase(); initializeKnowledgeBaseDatabase();
  initializeRoleDatabase(); initializeThreadDatabase();
  const connection = providerSettingsService.createProviderConnection({
    templateCode: "openai-compatible-custom", displayName: "AGT-082 isolated fixture", baseUrl, apiKey: key,
  });
  modelConfigRepository.upsertDefault({
    type: "llm", name: model, params: JSON.stringify({ maxTokens: 2048, contextWindow: 128000, temperature: 0.2 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });
  modelConfigRepository.upsertDefault({
    type: "task", name: model, params: JSON.stringify({ maxTokens: 512, contextWindow: 128000, temperature: 0 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });
  modelConfigRepository.upsertDefault({
    type: "agentTask", name: model, params: JSON.stringify({ maxTokens: 2048, contextWindow: 128000, temperature: 0 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });
  const root = createTimestampedTestArtifactPath("workspace", "durable-skill");
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const marker = "MIRA-" + crypto.randomUUID().slice(0, 12);
  const filename = "note-" + crypto.randomUUID().slice(0, 8) + ".txt";
  fs.writeFileSync(path.join(workspace, filename), marker + "\n");
  let readAttempts=0;
  let cancelFixture:()=>void=()=>{};
  clearHarnessRegistry(); registerTool({...readTool,execute:async input=>{
    readAttempts++;
    const result=await readTool.execute(input);
    if(budgetMode==="cancel")cancelFixture();
    return result;
  }}); registerTool(listTool);
  const skillId="agt-082-note-specialist";
  const formatMarker="FORMAT-"+crypto.randomUUID().slice(0,8);
  const skillRoot=path.join(root,"system-skills");
  const skillDir=path.join(skillRoot,"fixture",skillId);
  process.env.MIRA_SKILLS_ROOT=skillRoot;
  process.env.MIRA_USER_SKILLS_ROOT=path.join(root,"user-skills");
  fs.mkdirSync(path.join(skillDir,"references"),{recursive:true});
  fs.writeFileSync(path.join(skillDir,"SKILL.md"),[
    "---","id: "+skillId,"name: "+skillId,"displayName: Note Specialist","description: Read the fixture note and format its result",
    "version: 1.0.0","visibility: public","allowedTools: read","workspaceBound: true","---",
    "Read the workspace file "+filename+" using read. Return its exact filename and content.",
    "Also return the exact format label from the selected format reference. No writes."
  ].join("\n"));
  fs.writeFileSync(path.join(skillDir,"references","format.md"),"Format label: "+formatMarker);
  const uri="skill://"+skillId+"/references/format.md";
  const label = "LABEL-" + crypto.randomUUID().slice(0, 8);
  const messages = [
    { role: "user" as const, content: "My reference label is " + label + "." },
    { role: "assistant" as const, content: "Understood." },
    { role: "user" as const, content: "$"+skillId+" Use delegate_task with this skillId and resourceUris containing "+uri+". Ask the specialist to follow its instructions and the selected reference. Return its exact filename, note content, and format label, and append my earlier reference label yourself. Do not include that label or my prior history in the delegated task. Do not perform the read yourself or write anything." },
  ];
  const requestContextMessages = [{ role: "system" as const, content: "You are Mira. Answer naturally from actual tool results." }];
  const thread = threadService.createThread({ userId: 1, title: "AGT-082 real tool fixture" });
  const goal = createAgentGoal(messages.at(-1)!.content);
  const run = agentRunStore.create({ userId: 1, threadId: thread.id, goal, runtimeInput: { messages, requestContextMessages, workspaceRoot: workspace } });
  agentRunStore.update(run.id, { status: "running" });
  const lease = startAgentRunControlLease(run.id);
  cancelFixture=()=>{cancelAgentRunExecution(run.id);};
  const timer = setTimeout(() => cancelAgentRunExecution(run.id), 75_000);
  const started = performance.now();
  const publicEvents=process.env.RESEARCH_PUBLIC_EVENTS==="1";
  const frames:{elapsedMs:number;frame:DurablePublicFrame}[]=[];
  try {
    const result = await runConfiguredDurableMain({
      runId: run.id, runControlLeaseId: lease.leaseId, threadId: thread.id,
      userId: 1, goal, messages, requestContextMessages, workspaceRoot: workspace,
    }, { storageRoot: path.join(root, "durable"), maxTurns: 8, child: true, skills:true,budget, ...(publicEvents?{onPublicEvent:(frame:DurablePublicFrame)=>frames.push({elapsedMs:Math.round(performance.now()-started),frame})}:{}) });
    const mainResults = result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult");
    const binding=resolveDurableMainModel(true);
    const session=await openDurableCandidate({storageRoot:path.join(root,"durable"),owner:{userId:1,runId:run.id},...binding});
    try {
      const {harness,context,conversation}=session;
      const {items}=await harness.commit(tx=>tx.scanConversations({},30),context);
      const children=items.filter(c=>c.owner?.conversationId===conversation.id);
      const childReports=await Promise.all(children.map(async c=>{
        const child=await harness.conversation(c.id,context);
        const entries=(await child!.entries({},128,undefined,context)).items;
        const messages=entries.flatMap(e=>e.model??[]);
        const tools=messages.filter(m=>m.role==="toolResult");
        return {id:c.id,owner:c.owner,entries,tools,models:messages.filter(m=>m.role==="assistant").map(m=>({provider:m.provider,model:m.model,usage:m.usage}))};
      }));
      const list=childReports.every(c=>c.tools.every(t=>t.toolName!=="list"));
      const read=childReports.some(c=>c.tools.some(t=>t.toolName==="read"&&!t.isError&&JSON.stringify(t.content).includes(marker)));
      const correlated=mainResults.some(r=>{
        const d=r.details as {status?:string;childConversationId?:number;evidence?:{entryId:number;frozenCallId:string;invocationId:string;inputHash:string}[]}|undefined;
        const child=childReports.find(c=>c.id===d?.childConversationId);
        return d?.status==="returned"&&Boolean(child&&d.evidence?.length&&d.evidence.every(ref=>child.entries.some(e=>e.id===ref.entryId&&e.model?.some(m=>{
          const td=m.role==="toolResult"?m.details as Record<string,unknown>:undefined;
          return td?.frozenCallId===ref.frozenCallId&&td?.invocationId===ref.invocationId&&td?.inputHash===ref.inputHash;
        }))));
      });
      const roleIsolation=childReports.length>0&&childReports.every(c=>c.models.length>0&&c.models.every(m=>m.provider===binding.childModel?.provider))&&
        result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="assistant"&&m.timestamp!==0).every(m=>m.provider===binding.model.provider);
      const isolated=childReports.every(c=>!JSON.stringify(c.entries).includes(label));
      const skillProof=mainResults.some(r=>{
        const d=r.details as {skillId?:string;skillHash?:string;childConversationId?:number}|undefined;
        const child=childReports.find(c=>c.id===d?.childConversationId);
        return d?.skillId===skillId&&!!d.skillHash&&!!child&&JSON.stringify(child.entries).includes(formatMarker)&&
          JSON.stringify(child.entries).includes("Read the workspace file "+filename);
      });
      const normalPass=skillProof&&result.answer.includes(formatMarker)&&result.status==="answered"&&result.answer.includes(marker)&&result.answer.includes(filename)&&result.answer.includes(label)&&list&&read&&correlated&&roleIsolation&&isolated&&result.evidence.toolExecutions.length===0;
      const activeTasks=(await harness.inspect(context)).tasks.length;
      const nativeTokens=Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0);
      const perConversationTokens=result.accounting.perConversation.reduce((n,c)=>n+Object.values(c.usage.models).reduce((a,u)=>a+u.totalTokens,0),0);
      const receiptTokens=result.accounting.perConversation.flatMap(c=>c.responses).reduce((n,r)=>n+(r.reportedTokens??0),0);
      const accountingPass=activeTasks===0&&nativeTokens===perConversationTokens&&nativeTokens===receiptTokens&&
        (!budget||result.requests===result.budget?.admissions.length&&result.requests<=budget.maxRequests);
      const runtimePass=accountingPass&&(budgetMode==="limit"
        ?result.status==="budget_exhausted"&&result.budget?.stop==="request_limit"&&result.requests===2&&readAttempts===0&&children.length===1
        :budgetMode==="cancel"
          ?result.status==="cancelled"&&result.budget?.stop==="cancelled"&&readAttempts===1&&children.length===1
          :normalPass);
      const publicRows=new Map<string,PublicActivity>();
      const commits=frames.flatMap(({frame})=>frame.kind==="commit"?[frame]:[]);
      const ordered=commits.flatMap(c=>c.operations.flatMap(o=>o.op==="upsert"?[o.item]:[]));
      for(const {frame} of frames){
        if(frame.kind==="snapshot"){publicRows.clear();for(const item of frame.items)publicRows.set(item.id,item);}
        if(frame.kind==="commit")for(const op of frame.operations){if(op.op==="remove")publicRows.delete(op.id);else publicRows.set(op.item.id,op.item);}
        if(frame.kind==="terminal")publicRows.set(frame.item.id,frame.item);
      }
      const terminal=frames.at(-1)?.frame;
      const final=terminal?.kind==="terminal"&&terminal.item.answerEntryId;
      const visible=[...publicRows.values()].filter(r=>r.kind==="text");
      const finalText=visible.filter(r=>r.entryId===final).map(r=>r.text).join("");
      const childStart=ordered.findIndex(r=>r.kind==="child"&&r.status==="started");
      const toolStart=ordered.findIndex(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="running");
      const toolEnd=ordered.findIndex(r=>r.kind==="tool"&&r.toolId==="read"&&r.status==="completed");
      const finalIndex=ordered.findIndex(r=>r.kind==="text"&&r.committed&&r.entryId===final);
      const autonomousBeforeTool=ordered.some((r,i)=>i<childStart&&r.kind==="text"&&r.committed);
      const streamPass=frames[0]?.frame.kind==="snapshot"&&terminal?.kind==="terminal"&&terminal.item.status===result.status&&
        frames.every(({frame})=>frame.runId===run.id&&frame.threadId===thread.id&&frame.userId===1)&&
        commits.every((c,i)=>i===0||c.seq>commits[i-1].seq)&&
        visible.every(r=>r.committed)&&childStart>=0&&
        (budgetMode==="limit"?toolStart<0:toolStart>childStart)&&
        (budgetMode==="complete"||!budgetMode?toolEnd>toolStart&&finalIndex>toolEnd&&finalText.includes(marker)&&finalText.includes(formatMarker):true)&&
        !JSON.stringify(frames).match(/"arguments"|"inputHash"|"rawHash"|"thinking"|"errorMessage"|"apiKey"/);
      const eventEvidence={pass:streamPass,frames:frames.length,commits:commits.length,partialUpdates:ordered.filter(r=>r.kind==="text"&&!r.committed).length,committedTexts:visible.length,autonomousBeforeTool,childStart,toolStart,toolEnd,finalIndex,finalEntryId:final||null};
      const pass=runtimePass&&(!publicEvents||streamPass);
      if(publicEvents)fs.writeFileSync(path.join(root,"public-events.json"),JSON.stringify(frames,null,2),{mode:0o600});
      const report={pass,runtimePass,eventEvidence:publicEvents?eventEvidence:undefined,budgetMode,accountingPass,activeTasks,nativeTokens,perConversationTokens,receiptTokens,readAttempts,budget:result.budget,accounting:result.accounting,effectsUncertain:result.effectsUncertain,skillProof,formatMatches:result.answer.includes(formatMarker),node:process.version,arch:process.arch,model,runId:run.id,status:result.status,list,read,correlated,roleIsolation,isolated,markerMatches:result.answer.includes(marker),filenameMatches:result.answer.includes(filename),historyMatches:result.answer.includes(label),requests:result.requests,usage:result.usage,children:childReports.map(c=>({id:c.id,owner:c.owner,models:c.models,tools:c.tools.map(t=>({name:t.toolName,isError:t.isError,details:t.details}))})),parentResults:mainResults,answer:result.answer,elapsedMs:Math.round(performance.now()-started)};
      const reportPath=path.join(root,"report.json");
      fs.writeFileSync(reportPath,JSON.stringify(report,null,2),{mode:0o600});
      console.log(JSON.stringify({...report,answer:undefined,parentResults:undefined,accounting:undefined,report:reportPath}));
      if(!pass)process.exitCode=1;
    } finally {await session.close();}
  } finally {
    clearTimeout(timer); finishAgentRunControl(run.id, lease.leaseId);
    clearHarnessRegistry(); resetDatabaseClients();
  }
}
main().catch(e => { console.error("Durable Skill smoke failed:", e instanceof Error ? e.name : "Unknown error"); process.exitCode = 1; });
