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
import { listTool } from "../src/tools/native/list.tool";
import { agentRunStore } from "../src/agent/run-store";
import { createAgentGoal } from "../src/agent/run-goal";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../src/agent/run-control";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import { DEFAULT_NATIVE_EXECUTION } from "../src/agent/execution-settings";
import { openConfiguredDurableApprovalMain } from "../src/agent/durable-runtime/candidate";
import AdmZip from "adm-zip";
import { executePdfSkillRuntime } from "../src/microapps/office-suite/skill-runtime";
import { getWenshuCapabilityPackStatus } from "../src/microapps/office-suite/capability-pack";

async function main() {
  const mode = process.argv[2];
  assert.ok(mode === "docx" || mode === "pdf");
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
    type: "llm", name: model, params: JSON.stringify({ maxTokens: 4096, contextWindow: 128000, temperature: 0.2 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });
  modelConfigRepository.upsertDefault({
    type: "task", name: model, params: JSON.stringify({ maxTokens: 512, contextWindow: 128000, temperature: 0 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });
  modelConfigRepository.upsertDefault({
    type: "agentTask", name: model, params: JSON.stringify({ maxTokens: 4096, contextWindow: 128000, temperature: 0 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });

  const root = createTimestampedTestArtifactPath("workspace", "durable-wenshu-"+mode);
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  process.env.MIRA_SKILLS_ROOT = path.resolve("src/skills");
  process.env.MIRA_USER_SKILLS_ROOT = path.join(root, "empty-user-skills");
  clearHarnessRegistry();
  registerTool(readTool); registerTool(listTool);
  // Native prepareContext owns actual domain registration and admission.
  if (mode === "pdf") assert.ok((await getWenshuCapabilityPackStatus()).installed);
  const marker = "MIRA-"+crypto.randomUUID().slice(0,12);
  const review = "REVISED-"+crypto.randomUUID().slice(0,12);
  const filename = mode === "docx" ? "source.docx" : "report.pdf";
  const reviewed = "reviewed.docx";
  const prompt = mode === "docx"
    ? "Create source.docx with title Validation, one simple body paragraph containing exactly "+marker+". Then create reviewed.docx with a native Word comment Check this clause and Track Changes replacement "+review+" of that exact paragraph. Preserve source.docx. First disclose the read schema with empty arguments {} if it is metadata-only, then read skill://docx/SKILL.md. Use the installed document Skill and its reference, domain tools, and inspect both outputs. Work directly, not via delegation. Report actual verified artifacts."
    : "Create report.pdf as a structured two-page PDF report. Title Validation report. On page one heading First section and paragraph containing exactly "+marker+". Page break. Page two heading Second section and paragraph containing exactly "+review+". First disclose the read schema with empty arguments {} if it is metadata-only, then read skill://pdf/SKILL.md. Use the installed PDF Skill, its domain tool with exact workspace-relative outputPath report.pdf, and extract text from the final report. Work directly, not via delegation. Report actual verified artifact and page count.";
  const messages = [{role:"user" as const,content:prompt}];
  const requestContextMessages = [{role:"system" as const,content:"You are Mira. Answer naturally from actual tool results."}];
  const thread = threadService.createThread({userId:1,title:"AGT-091.2-B disposable smoke"});
  const goal=createAgentGoal(prompt);
  const run=agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,requestContextMessages,workspaceRoot:workspace,nativeExecution:DEFAULT_NATIVE_EXECUTION}});
  agentRunStore.update(run.id,{status:"running"});
  const lease=startAgentRunControlLease(run.id);
  const timer=setTimeout(()=>cancelAgentRunExecution(run.id),225_000);
  const approvals:{toolId:string;operation:unknown;allowed:boolean;nativeCallId:string;inputPath?:unknown;outputPath?:unknown}[]=[];
  let originalHash: string | undefined;
  try {
    const handle=await openConfiguredDurableApprovalMain({runId:run.id,runControlLeaseId:lease.leaseId,threadId:thread.id,userId:1,goal,messages,requestContextMessages,workspaceRoot:workspace},{storageRoot:path.join(root,"durable"),maxTurns: DEFAULT_NATIVE_EXECUTION.maxTurns, autoCompaction: DEFAULT_NATIVE_EXECUTION.autoCompaction,child:false,skills:true,approval:"start"});
    try {
      const wait=handle.wait();
      let done=false;
      void wait.then(()=>{done=true;},()=>{done=true;});
      while(!done){
        for(const p of await handle.pending()){
          const a=p.approval.input;
          const id=p.approval.toolId;
          const expected=id===(mode==="docx"?"office_document":"office_pdf");
          const allowed=expected && (mode==="docx" ?
            (a.operation==="create" && a.outputPath===filename && !fs.existsSync(path.join(workspace,filename)) ||
             a.operation==="review" && a.inputPath===filename && a.outputPath===reviewed && a.targetText===marker && a.replacementText===review ||
             a.operation==="inspect" && [filename,reviewed].includes(String(a.inputPath))) :
            (a.operation==="create" && a.outputPath===filename && !fs.existsSync(path.join(workspace,filename)) ||
             ["extract_text","meta_get"].includes(String(a.operation)) && a.inputPath===filename && fs.existsSync(path.join(workspace,filename))));
          if(allowed && a.operation==="review") originalHash=createHash("sha256").update(fs.readFileSync(path.join(workspace,filename))).digest("hex");
          if(await handle.decide(1,p.identity,allowed)==="delivered") approvals.push({toolId:id,operation:a.operation,allowed,nativeCallId:p.identity.nativeCallId,inputPath:a.inputPath,outputPath:a.outputPath});
        }
        if(!done)await new Promise(r=>setTimeout(r,100));
      }
      const result=await wait;
      const results=result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult");
      const successful=results.filter(r=>!r.isError && (r.details as {status?:string}|undefined)?.status==="completed");
      const skillRead=successful.some(r=>r.toolName==="read" && JSON.stringify(r.details).includes("skill://"+mode+"/SKILL.md"));
      const domainCalls=successful.filter(r=>r.toolName===(mode==="docx"?"office_document":"office_pdf"));
      const initial=JSON.stringify(result.entries.find(e=>e.kind==="pi.system")?.model??[]);
      const progressive=initial.includes("skill://"+mode+"/SKILL.md")&&!initial.includes(mode==="docx"?"# DOCX workflow":"# TOC layout contract");
      let verified=false;
      let verificationError: string | undefined;
      try {
        if(mode==="docx"){
          const a=new AdmZip(path.join(workspace,filename));
          const b=new AdmZip(path.join(workspace,reviewed));
          assert.ok(a.readAsText("word/document.xml").includes(marker));
          assert.ok(b.readAsText("word/comments.xml").includes("Check this clause"));
          const xml=b.readAsText("word/document.xml");
          assert.ok(xml.includes("<w:ins ")&&xml.includes("<w:del ")&&xml.includes(review));
          assert.equal(createHash("sha256").update(fs.readFileSync(path.join(workspace,filename))).digest("hex"),originalHash);
          verified=true;
        }else{
          const r=await executePdfSkillRuntime({operation:"extract_text",inputPath:path.join(workspace,filename)}) as {pages:{text:string}[];pageCount:number};
          assert.equal(r.pageCount,2);
          assert.ok(r.pages[0].text.includes(marker)&&r.pages[1].text.includes(review));
          verified=true;
        }
      }catch(e){verificationError=e instanceof Error?e.message:"artifact verification failed";}
      // Denial is a valid governance outcome, not a delivery failure. Every
      // rejected call must have an error result, and no unexpected artifact
      // may survive in the disposable workspace. Approved calls still need
      // actual completed domain evidence and independent artifact checks.
      const deniedCalls=approvals.filter(a=>!a.allowed);
      const denialPass=deniedCalls.every(a=>results.some(r=>r.toolCallId===a.nativeCallId &&
        r.isError && JSON.stringify(r.content).includes("Approval denied"))) &&
        domainCalls.every(r=>approvals.some(a=>a.allowed && a.nativeCallId===r.toolCallId));
      const expectedFiles=(mode==="docx"?[filename,reviewed]:[filename]).sort();
      const workspacePass=JSON.stringify(fs.readdirSync(workspace).sort())===JSON.stringify(expectedFiles);
      const pass=result.status==="answered" && skillRead && progressive && verified &&
        domainCalls.length >= (mode==="docx"?4:2) && denialPass && workspacePass;
      const report={pass,mode,model,runId:run.id,status:result.status,skillRead,progressive,verified,verificationError,denialPass,workspacePass,approvals,domainCalls:domainCalls.length,committedResponses:result.accounting.committedResponses,tokens:Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0),workspace,answer:result.answer};
      fs.writeFileSync(path.join(root,"report.json"),JSON.stringify({...report,results},null,2),{mode:0o600});
      console.log(JSON.stringify({...report,answer:undefined}));
      if(!pass)process.exitCode=1;
    }finally{await handle.close();}
  }finally{
    clearTimeout(timer);finishAgentRunControl(run.id,lease.leaseId);clearHarnessRegistry();resetDatabaseClients();
  }
}
main().catch(e=>{console.error("WenShu native smoke failed:",e instanceof Error?e.name:"unknown");process.exitCode=1;});
