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
import { getWenshuCapabilityPackStatus } from "../src/microapps/office-suite/capability-pack";

async function main() {
  const mode = process.argv[2];
  assert.ok(mode === "pptx" || mode === "xlsx");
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
  assert.ok((await getWenshuCapabilityPackStatus()).installed);
  const marker = "MIRA-"+crypto.randomUUID().slice(0,12);
  const review = "REVISED-"+crypto.randomUUID().slice(0,12);
  const filename=mode==="pptx"?"deck.pptx":"source.xlsx";
  const reviewed="edited.xlsx";
  const toolId=mode==="pptx"?"office_presentation":"office_spreadsheet";
  const prompt=mode==="pptx"
    ? "Create an editable two-slide PowerPoint deck named deck.pptx. Use the installed PPTX Skill and its minimal-deck reference. Slide one title must contain "+marker+", slide two title must contain "+review+". Use native PPTD, validate the complete project then create. Use actual native text, simple shapes and a consistent theme. First request the read schema with {} if metadata-only. Use exact workspace-relative paths. Work directly; report verified artifacts."
    : "First read skill://xlsx/SKILL.md and skill://xlsx/references/create.md. Use office_spreadsheet with operation=template to inspect the template if needed. Create source.xlsx using the installed XLSX Skill and its creation reference. Call office_spreadsheet with operation=create, outputPath=source.xlsx, and parts mapping the key xl/worksheets/sheet1.xml to complete worksheet XML. Use the bundled XML template, replace only xl/worksheets/sheet1.xml: A1 must contain "+marker+", B2=10, B3=20 and B4 is live formula SUM(B2:B3). Then call operation=read_part with inputPath=source.xlsx, part=xl/worksheets/sheet1.xml. Use operation=modify with inputPath=source.xlsx, outputPath=edited.xlsx and the changed parts map by changing B2 to 15, preserving everything else including the live formula and source. Run operation=verify with inputPath=edited.xlsx. No dynamic recalculation. First request the read schema with {} if metadata-only. Use exact workspace-relative paths. Work directly; report verified artifacts.";
  const messages = [{role:"user" as const,content:prompt}];
  const requestContextMessages = [{role:"system" as const,content:"You are Mira. Answer naturally from actual tool results."}];
  const thread = threadService.createThread({userId:1,title:"AGT-091.2-C disposable smoke"});
  const goal=createAgentGoal(prompt);
  const run=agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,requestContextMessages,workspaceRoot:workspace,nativeExecution:DEFAULT_NATIVE_EXECUTION}});
  agentRunStore.update(run.id,{status:"running"});
  const lease=startAgentRunControlLease(run.id);
  const timer=setTimeout(()=>cancelAgentRunExecution(run.id),290_000);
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
          const allowed=id===toolId && (mode==="pptx" ?
            (a.operation==="validate" && !!a.spec ||
             a.operation==="create" && a.outputPath===filename && !fs.existsSync(path.join(workspace,filename)) ||
             a.operation==="inspect" && a.inputPath===filename && fs.existsSync(path.join(workspace,filename))) :
            (a.operation==="template" ||
             a.operation==="create" && a.outputPath===filename && !fs.existsSync(path.join(workspace,filename)) ||
             a.operation==="modify" && a.inputPath===filename && a.outputPath===reviewed && fs.existsSync(path.join(workspace,filename)) && !fs.existsSync(path.join(workspace,reviewed)) ||
             (a.operation==="read_part" && typeof a.part==="string" && (!a.inputPath || [filename,reviewed].includes(String(a.inputPath)) && fs.existsSync(path.join(workspace,String(a.inputPath)))) || ["inspect","verify"].includes(String(a.operation)) && [filename,reviewed].includes(String(a.inputPath)) && fs.existsSync(path.join(workspace,String(a.inputPath))))));
          if(allowed && a.operation==="modify") originalHash=createHash("sha256").update(fs.readFileSync(path.join(workspace,filename))).digest("hex");
          if(await handle.decide(1,p.identity,allowed)==="delivered") approvals.push({toolId:id,operation:a.operation,allowed,nativeCallId:p.identity.nativeCallId,inputPath:a.inputPath,outputPath:a.outputPath});
        }
        if(!done)await new Promise(r=>setTimeout(r,100));
      }
      const result=await wait;
      const results=result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult");
      const successful=results.filter(r=>!r.isError && (r.details as {status?:string}|undefined)?.status==="completed");
      const skillRead=successful.some(r=>r.toolName==="read" && JSON.stringify(r.details).includes("skill://"+mode+"/SKILL.md"));
      const domainCalls=successful.filter(r=>r.toolName===toolId);
      const initial=JSON.stringify(result.entries.find(e=>e.kind==="pi.system")?.model??[]);
      const progressive=initial.includes("skill://"+mode+"/SKILL.md")&&!initial.includes(mode==="pptx"?"# Text contract — mandatory":"## Formula rules");
      let verified=false;
      let verificationError: string | undefined;
      try {
        if(mode==="pptx"){
          const deck=new AdmZip(path.join(workspace,filename));
          assert.equal(deck.getEntries().filter(e=>/^ppt\/slides\/slide[0-9]+\.xml$/.test(e.entryName)).length,2);
          assert.ok(deck.readAsText("ppt/slides/slide1.xml").includes(marker));
          assert.ok(deck.readAsText("ppt/slides/slide2.xml").includes(review));
        }else{
          const a=new AdmZip(path.join(workspace,filename));
          const b=new AdmZip(path.join(workspace,reviewed));
          const name="xl/worksheets/sheet1.xml";
          const xml=a.readAsText(name), modified=b.readAsText(name);
          assert.ok(xml.includes(marker)&&modified.includes(marker));
          assert.match(xml,/<f>SUM\(B2:B3\)<\/f>/);
          assert.match(modified,/<f>SUM\(B2:B3\)<\/f>/);
          assert.match(xml,/<c\b[^>]*r="B2"[^>]*>\s*<v>10<\/v>/);
          assert.match(modified,/<c\b[^>]*r="B2"[^>]*>\s*<v>15<\/v>/);
          assert.equal(createHash("sha256").update(fs.readFileSync(path.join(workspace,filename))).digest("hex"),originalHash);
          assert.deepEqual(a.getEntries().map(e=>e.entryName).sort(),b.getEntries().map(e=>e.entryName).sort());
          for(const e of a.getEntries())if(e.entryName!==name)assert.deepEqual(b.readFile(e.entryName),e.getData(),e.entryName);
        }
        verified=true;
      }catch(e){verificationError=e instanceof Error?e.message:"artifact verification failed";}
      // Denial is a valid governance outcome, not a delivery failure. Every
      // rejected call must have an error result, and no unexpected artifact
      // may survive in the disposable workspace. Approved calls still need
      // actual completed domain evidence and independent artifact checks.
      const deniedCalls=approvals.filter(a=>!a.allowed);
      const denialPass=deniedCalls.every(a=>results.some(r=>r.toolCallId===a.nativeCallId &&
        r.isError && JSON.stringify(r.content).includes("Approval denied"))) &&
        domainCalls.every(r=>approvals.some(a=>a.allowed && a.nativeCallId===r.toolCallId));
      const expectedFiles=(mode==="xlsx"?[filename,reviewed]:[filename]).sort();
      const workspacePass=JSON.stringify(fs.readdirSync(workspace).sort())===JSON.stringify(expectedFiles);
      const referenceRead=successful.some(r=>r.toolName==="read" && JSON.stringify(r.details).includes("skill://"+mode+"/references/"));
      const completedOps=approvals.filter(a=>a.allowed&&domainCalls.some(r=>r.toolCallId===a.nativeCallId)).map(a=>a.operation);
      const requiredOps=mode==="pptx"?["validate","create"]:["create","read_part","modify","verify"];
      const pass=referenceRead&&requiredOps.every(op=>completedOps.includes(op))&&result.status==="answered" && skillRead && progressive && verified &&
        domainCalls.length >= (mode==="xlsx"?4:2) && denialPass && workspacePass;
      const report={pass,mode,model,runId:run.id,status:result.status,skillRead,progressive,verified,verificationError,referenceRead,completedOps,denialPass,workspacePass,approvals,domainCalls:domainCalls.length,committedResponses:result.accounting.committedResponses,tokens:Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0),workspace,answer:result.answer};
      fs.writeFileSync(path.join(root,"report.json"),JSON.stringify({...report,results},null,2),{mode:0o600});
      console.log(JSON.stringify({...report,answer:undefined}));
      if(!pass)process.exitCode=1;
    }finally{await handle.close();}
  }finally{
    clearTimeout(timer);finishAgentRunControl(run.id,lease.leaseId);clearHarnessRegistry();resetDatabaseClients();
  }
}
main().catch(e=>{console.error("WenShu native smoke failed:",e instanceof Error?e.name:"unknown");process.exitCode=1;});
