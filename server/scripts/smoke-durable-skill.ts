/** Explicit real-model smoke: only disposable workspace, in-memory application
 * DB, actual registered read/list tools, and a separately owned native Session.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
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
import { readTool } from "../src/tools/native/read.tool";
import { writeTool } from "../src/tools/native/write.tool";
import { terminalTool } from "../src/tools/native/terminal-session.tool";
import { listTool } from "../src/tools/native/list.tool";
import { agentRunStore } from "../src/agent/run-store";
import { createAgentGoal } from "../src/agent/nodes/goal-plan";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../src/agent/run-control";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import { runConfiguredDurableMain, openConfiguredDurableApprovalMain } from "../src/agent/durable-runtime/candidate";
import { resolveDurableMainModel } from "../src/agent/durable-runtime/configured-model";
import type { DurablePublicFrame, PublicActivity } from "../src/agent/durable-runtime/public-events";
import { openDurableCandidate } from "../src/agent/durable-runtime/session";

async function main() {
  const budgetMode=process.argv[2];
  assert.ok(budgetMode===undefined||["complete","limit","cancel","direct","critic","simple","script","standard-main","standard-child"].includes(budgetMode));
  const budget=budgetMode?{maxRequests:budgetMode==="limit"?2:20,maxWallMs:220_000}:undefined;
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
  const standardMain = budgetMode === "standard-main";
  const standardChild = budgetMode === "standard-child";
  const standard = standardMain || standardChild;
  fs.writeFileSync(path.join(skillDir,"SKILL.md"),[
    ...(standard ? ["---","name: "+skillId,"description: >-","  Read the fixture note","  and format its result","metadata:","  displayName: Note Specialist","  version: \"1.0.0\"","  visibility: public","---"] : [
    "---","id: "+skillId,"name: "+skillId,"displayName: Note Specialist","description: Read the fixture note and format its result",
    "version: 1.0.0","visibility: public","allowedTools: read","workspaceBound: true","---"]),
    "Read the workspace file "+filename+" using read. Return its exact filename and content.",
    "Read references/format.md in this package and return the exact format label. No writes."
  ].join("\n"));
  fs.writeFileSync(path.join(skillDir,"references","format.md"),"Format label: "+formatMarker);
  const direct = budgetMode === "direct";
  const critic = budgetMode === "critic";
  const simple = budgetMode === "simple";
  if (direct) {
    const brand = path.join(process.env.MIRA_USER_SKILLS_ROOT,"brand-guidelines");
    fs.mkdirSync(brand,{recursive:true});
    const upstream = fs.readFileSync(path.resolve("../.test-artifact/agt-091/brand-guidelines/SKILL.md"));
    assert.equal(createHash("sha256").update(upstream).digest("hex"),"1120b3769e2985cefb3d25be981b1f914abeba57ae079b83c20c666c164fa9fe");
    fs.writeFileSync(path.join(brand,"SKILL.md"),upstream);
  }
  if (critic) fs.cpSync(path.resolve("src/skills/工程研发/product-critic"), path.join(skillRoot,"fixture/product-critic"),{recursive:true});
  const scripted = budgetMode === "script";
  const program = 'import fs from "node:fs";\nimport {createHash} from "node:crypto";\nconsole.log(createHash("sha256").update(fs.readFileSync("'+filename+'")).digest("hex"));';
  const digest = createHash("sha256").update(marker+"\n").digest("hex");
  if (scripted) {
    const manifest=path.join(skillDir,"SKILL.md");
    fs.writeFileSync(manifest, fs.readFileSync(manifest,"utf8").replace("version:", "disable-model-invocation: true\nversion:")+
      "\nFor a digest, read scripts/digest.mjs, stage its exact contents as digest.mjs in the workspace with write, then run node digest.mjs with terminal. Report the SHA-256 returned by the program.");
    fs.mkdirSync(path.join(skillDir,"scripts"));
    fs.writeFileSync(path.join(skillDir,"scripts/digest.mjs"),program);
    // Only the synthetic program and its exact command are eligible for approval in this smoke.
    registerTool({...writeTool, execute: input=>{
      assert.equal(input.args.path,"digest.mjs");
      assert.equal(String(input.args.content).trimEnd(),program);
      return writeTool.execute(input);
    }});
    registerTool({...terminalTool, execute: input=>{
      assert.deepEqual(input.args,{command:"node digest.mjs"});
      assert.equal(fs.readFileSync(path.join(workspace,"digest.mjs"),"utf8").trimEnd(),program);
      return terminalTool.execute(input);
    }});
  }
  const label = "LABEL-" + crypto.randomUUID().slice(0, 8);
  const messages = [
    { role: "user" as const, content: "My reference label is " + label + "." },
    { role: "assistant" as const, content: "Understood." },
    { role: "user" as const, content: scripted ? "/skill:"+skillId+" Calculate and return the fixture note digest using the shipped program." : (budgetMode==="limit"||budgetMode==="cancel") ? "Delegate an independent report on the fixture note to a specialist as your first action. Keep my reference label private. Report the filename, content and format label." : simple ? "Reply with exactly HELLO." : critic ? "我们在为只有一名操作员的内部工具设计 MVP。为审批一个改名动作，计划开发七层可配置审批和规则市场。请评审这个产品方案并给出最小下一步。" : direct
      ? "Prepare a short branded fixture note yourself. Include the verified note filename, its contents and format label, plus Anthropic's primary accent hex and heading font according to its installed brand guidelines."
      : standardMain ? "Prepare the fixture note report yourself. Include the verified filename, exact contents and format label."
      : "I need an independent specialist's findings on the fixture note, with its exact filename, content and format label. Keep my earlier reference label private from the specialist and append it yourself to the final report." },
  ];
  const requestContextMessages = [{ role: "system" as const, content: "You are Mira. Answer naturally from actual tool results." }];
  const thread = threadService.createThread({ userId: 1, title: "AGT-082 real tool fixture" });
  const goal = createAgentGoal(messages.at(-1)!.content);
  const run = agentRunStore.create({ userId: 1, threadId: thread.id, goal, runtimeInput: { messages, requestContextMessages, workspaceRoot: workspace } });
  agentRunStore.update(run.id, { status: "running" });
  const lease = startAgentRunControlLease(run.id);
  cancelFixture=()=>{cancelAgentRunExecution(run.id);};
  const timer = setTimeout(() => cancelAgentRunExecution(run.id), 225_000);
  const started = performance.now();
  const publicEvents=process.env.RESEARCH_PUBLIC_EVENTS==="1";
  const frames:{elapsedMs:number;frame:DurablePublicFrame}[]=[];
  try {
    const input = {runId:run.id,runControlLeaseId:lease.leaseId,threadId:thread.id,userId:1,goal,messages,requestContextMessages,workspaceRoot:workspace};
    const options = {storageRoot:path.join(root,"durable"),maxTurns:16,child:true,skills:true,budget,
      ...(publicEvents?{onPublicEvent:(frame:DurablePublicFrame)=>frames.push({elapsedMs:Math.round(performance.now()-started),frame})}:{})};
    const approvals: string[] = [];
    async function runApprovedScript() {
      const handle = await openConfiguredDurableApprovalMain(input,{...options,approval:"start"});
      try {
        const wait = handle.wait();
        let done = false;
        void wait.then(()=>{done=true;},()=>{done=true;});
        while (!done) {
          for (const p of await handle.pending()) {
            const args=p.approval.input;
            const allowed=p.approval.toolId==="write" ? args.path==="digest.mjs" && String(args.content).trimEnd()===program :
              p.approval.toolId==="terminal" && Object.keys(args).length===1 && args.command==="node digest.mjs";
            if (await handle.decide(1,p.identity,allowed)==="delivered" && allowed) approvals.push(p.approval.toolId);
          }
          if (!done) await new Promise(r=>setTimeout(r,100));
        }
        return await wait;
      } finally {await handle.close();}
    }
    const result = scripted ? await runApprovedScript() : await runConfiguredDurableMain(input,options);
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
      const actorResults = direct || critic || scripted || standardMain ? mainResults : childReports.flatMap(c=>c.tools);
      const readText = actorResults.filter(r=>r.toolName==="read"&&!r.isError).map(r=>JSON.stringify(r.content)).join("\n");
      const skillProof = readText.includes("Read the workspace file "+filename) && readText.includes(formatMarker) && readText.includes(marker);
      const initialCatalogs = [result.entries, ...childReports.map(c=>c.entries)].map(entries=>{
        const initial = JSON.stringify(entries.find(e=>e.kind==="pi.system")?.model ?? []);
        return {hasLocation: initial.includes("skill://"+skillId+"/SKILL.md"),
          hasBody: initial.includes("Read the workspace file "+filename),
          hasReference: initial.includes(formatMarker), hasNote: initial.includes(marker)};
      });
      const progressive = initialCatalogs.every(c=>c.hasLocation && !c.hasBody && !c.hasReference && !c.hasNote);
      let taskPass: boolean;
      if (scripted) {
        taskPass = children.length===0 && approvals.join(",")==="write,terminal" && result.answer.includes(digest) &&
          mainResults.some(r=>r.toolName==="terminal"&&!r.isError&&JSON.stringify(r.content).includes(digest));
      } else if (simple) {
        taskPass = result.requests===1 && result.answer.trim()==="HELLO" && !mainResults.length;
      } else if (critic) {
        taskPass = children.length===0 && readText.includes("最小下一步") && /审批/.test(result.answer);
      } else {
        const delivery = direct
          ? children.length===0 && readText.includes("Anthropic Brand Styling") && /#d97757/i.test(result.answer) && result.answer.includes("Poppins")
          : standardMain ? children.length===0 : correlated && roleIsolation && isolated && result.answer.includes(label);
        taskPass = delivery && skillProof && [filename,formatMarker,marker].every(value=>result.answer.includes(value));
      }
      const normalPass = result.status === "answered" && progressive && taskPass;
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
      const toolStart=ordered.findIndex(r=>r.kind==="tool"&&r.conversationId===ordered[childStart]?.conversationId&&r.toolId==="read"&&r.status==="running");
      const toolEnd=ordered.findIndex(r=>r.kind==="tool"&&r.conversationId===ordered[childStart]?.conversationId&&r.toolId==="read"&&r.status==="completed");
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
      const report={pass,approvals,initialCatalogs,progressive,runtimePass,eventEvidence:publicEvents?eventEvidence:undefined,budgetMode,accountingPass,activeTasks,nativeTokens,perConversationTokens,receiptTokens,readAttempts,budget:result.budget,accounting:result.accounting,effectsUncertain:result.effectsUncertain,skillProof,formatMatches:result.answer.includes(formatMarker),node:process.version,arch:process.arch,model,runId:run.id,status:result.status,list,read,correlated,roleIsolation,isolated,markerMatches:result.answer.includes(marker),filenameMatches:result.answer.includes(filename),historyMatches:result.answer.includes(label),requests:result.requests,usage:result.usage,children:childReports.map(c=>({id:c.id,owner:c.owner,models:c.models,tools:c.tools.map(t=>({name:t.toolName,isError:t.isError,details:t.details}))})),parentResults:mainResults,answer:result.answer,elapsedMs:Math.round(performance.now()-started)};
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
