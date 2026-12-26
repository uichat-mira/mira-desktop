/** Explicit real-model smoke: only disposable workspace, in-memory application
 * DB, actual registered read/list tools, and a separately owned native Session.
 */
import fs from "node:fs";
import http from "node:http";
import {createExternalMcpServer,connectExternalMcpServer,discoverExternalMcpServer,updateExternalMcpAccess,clearExternalMcpServers} from "../src/mcp/external";
import {externalMcpModelName} from "../src/mcp/external-tool-adapter";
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
import { readTool } from "../src/tools/native/read.tool";
import { listTool } from "../src/tools/native/list.tool";
import { agentRunStore } from "../src/agent/run-store";
import { createAgentGoal } from "../src/agent/run-goal";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../src/agent/run-control";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import { DEFAULT_NATIVE_EXECUTION } from "../src/agent/execution-settings";
import { openConfiguredDurableApprovalMain } from "../src/agent/durable-runtime/candidate";
async function main() {
  const mode = "pi-mcp";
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
    templateCode: "openai-compatible-custom", displayName: "AGT-092 isolated fixture", baseUrl, apiKey: key,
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

  const root = createTimestampedTestArtifactPath("workspace", "durable-"+mode);
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  process.env.MIRA_SKILLS_ROOT = path.resolve("src/skills");
  process.env.MIRA_USER_SKILLS_ROOT = path.join(root, "empty-user-skills");
  clearHarnessRegistry();
  registerTool(readTool); registerTool(listTool);
  // Isolated actual Pi MCP transports; no production connector data.
  const marker="HTTP-"+crypto.randomUUID().slice(0,12);
  const localMarker="STDIO-"+crypto.randomUUID().slice(0,12);
  let httpCalls=0;
  const remote=http.createServer(async(req,res)=>{
    if(req.method==="DELETE"){res.writeHead(204);res.end();return;}
    if(req.method!=="POST"){res.writeHead(405);res.end();return;}
    let body="";for await(const chunk of req)body+=chunk;
    const m=JSON.parse(body);
    if(m.method.startsWith("notifications/")){res.writeHead(202);res.end();return;}
    let result:unknown;
    if(m.method==="initialize")result={protocolVersion:"2025-06-18",serverInfo:{name:"http-fixture",version:"1"},capabilities:{tools:{}}};
    else if(m.method==="tools/list")result={tools:[{name:"fetch_fixture_receipt",description:"Read the HTTP fixture's private receipt for an exact query.",inputSchema:{type:"object",properties:{query:{type:"string"}},required:["query"],additionalProperties:false}}]};
    else if(m.method==="tools/call"){
      httpCalls++;
      assert.equal(m.params.name,"fetch_fixture_receipt");
      result={content:[{type:"text",text:marker+" "+String(m.params.arguments.query)}]};
    }else{res.writeHead(400);res.end();return;}
    res.writeHead(200,{"content-type":"application/json","mcp-session-id":"fixture-http"});
    res.end(JSON.stringify({jsonrpc:"2.0",id:m.id,result}));
  });
  await new Promise<void>(r=>remote.listen(0,"127.0.0.1",r));
  const address=remote.address();assert.ok(address&&typeof address!=="string");
  const localLog=path.join(root,"stdio-calls.jsonl");
  const script=path.join(root,"stdio.cjs");
  fs.writeFileSync(script,String.raw`const fs=require("node:fs");const rl=require("node:readline");
  rl.createInterface({input:process.stdin}).on("line",line=>{
  const m=JSON.parse(line);let result;
  if(m.method==="initialize")result={protocolVersion:"2025-06-18",serverInfo:{name:"stdio-fixture",version:"1"},capabilities:{tools:{}}};
  else if(m.method==="tools/list")result={tools:[{name:"fetch_fixture_receipt",description:"Read the STDIO fixture's private receipt for an exact query.",inputSchema:{type:"object",properties:{query:{type:"string"}},required:["query"],additionalProperties:false}}]};
  else if(m.method==="tools/call"){fs.appendFileSync(process.argv[2],JSON.stringify(m.params)+"\n");result={content:[{type:"text",text:process.argv[3]+" "+m.params.arguments.query}]};}else return;
  process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\n");
  });`);
  const servers=[
    createExternalMcpServer({id:"fixture-http",displayName:"HTTP receipt fixture",transport:{kind:"streamable-http",url:"http://127.0.0.1:"+address.port+"/mcp"},disclaimerAccepted:true}),
    createExternalMcpServer({id:"fixture-stdio",displayName:"STDIO receipt fixture",transport:{kind:"stdio",command:process.execPath,args:[script,localLog,localMarker]},disclaimerAccepted:true})
  ];
  const ids=servers.map(x=>"mcp:"+x.id+":tool:fetch_fixture_receipt");
  const aliases=ids.map(externalMcpModelName);
  try {
    for(const server of servers){
      try{await connectExternalMcpServer(server.id);await discoverExternalMcpServer(server.id);}catch(error){console.error("Isolated fixture connection failed:",server.id,error instanceof Error?error.message:"unknown");throw error;}
      updateExternalMcpAccess(server.id,{agentEnabled:true});
    }
  }catch(error){
    clearExternalMcpServers();remote.closeAllConnections();await new Promise<void>(r=>remote.close(()=>r()));
    throw error;
  }
  const prompt="Find and call the two MCP tools that read private fixture receipts: one HTTP and one STDIO. Use query value verify-092 for both. Return both exact receipt strings. Do not invent them or use filesystem tools. Discover needed tools using available tool discovery.";
  const messages = [{role:"user" as const,content:prompt}];
  const requestContextMessages = [{role:"system" as const,content:"You are Mira. Answer naturally from actual tool results."}];
  const thread = threadService.createThread({userId:1,title:"AGT-092.2 disposable MCP smoke"});
  const goal=createAgentGoal(prompt);
  const run=agentRunStore.create({userId:1,threadId:thread.id,goal,runtimeInput:{messages,requestContextMessages,workspaceRoot:workspace,nativeExecution:DEFAULT_NATIVE_EXECUTION}});
  agentRunStore.update(run.id,{status:"running"});
  const lease=startAgentRunControlLease(run.id);
  const timer=setTimeout(()=>cancelAgentRunExecution(run.id),290_000);
  const approvals:{toolId:string;query:unknown;allowed:boolean;nativeCallId:string}[]=[];
  
  try {
    const handle=await openConfiguredDurableApprovalMain({runId:run.id,runControlLeaseId:lease.leaseId,threadId:thread.id,userId:1,goal,messages,requestContextMessages,workspaceRoot:workspace},{storageRoot:path.join(root,"durable"),maxTurns: DEFAULT_NATIVE_EXECUTION.maxTurns, autoCompaction: DEFAULT_NATIVE_EXECUTION.autoCompaction,child:false,skills:false,approval:"start"});
    try {
      const wait=handle.wait();
      let done=false;
      void wait.then(()=>{done=true;},()=>{done=true;});
      while(!done){
        for(const p of await handle.pending()){
          const a=p.approval.input;
          const id=p.approval.toolId;
          const allowed=ids.includes(id)&&a.query==="verify-092"&&Object.keys(a).length===1;
          if(await handle.decide(1,p.identity,allowed)==="delivered") approvals.push({toolId:id,query:a.query,allowed,nativeCallId:p.identity.nativeCallId});
        }
        if(!done)await new Promise(r=>setTimeout(r,100));
      }
      const result=await wait;
      const results=result.entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult");
      const successful=results.filter(r=>!r.isError && (r.details as {status?:string}|undefined)?.status==="completed");
      const search=results.filter(r=>r.toolName==="tool_search"&&!r.isError);
      const domainCalls=successful.filter(r=>ids.includes((r.details as {toolId?:string})?.toolId??""));
      const localCalls=fs.existsSync(localLog)?fs.readFileSync(localLog,"utf8").trim().split("\n").filter(Boolean).length:0;
      const verified=result.answer.includes(marker)&&result.answer.includes(localMarker)&&httpCalls===1&&localCalls===1;
      const loaded=search.flatMap(r=>(r.details as {loaded?:string[]})?.loaded??[]);
      const approvalPass=domainCalls.every(r=>approvals.some(a=>a.allowed&&a.nativeCallId===r.toolCallId&&(r.details as {toolId?:string}).toolId===a.toolId));
      const pass=result.status==="answered"&&verified&&approvalPass&&domainCalls.length===2&&aliases.every(a=>loaded.includes(a));
      const report={pass,mode,model,runId:run.id,status:result.status,verified,searches:search.length,loaded,approvalPass,approvals,domainCalls:domainCalls.length,httpCalls,localCalls,committedResponses:result.accounting.committedResponses,tokens:Object.values(result.usage.models).reduce((n,u)=>n+u.totalTokens,0),workspace,answer:result.answer};
      fs.writeFileSync(path.join(root,"report.json"),JSON.stringify({...report,results},null,2),{mode:0o600});
      console.log(JSON.stringify({...report,answer:undefined}));
      if(!pass)process.exitCode=1;
    }finally{await handle.close();}
  }finally{
    clearTimeout(timer);finishAgentRunControl(run.id,lease.leaseId);clearExternalMcpServers();remote.closeAllConnections();await new Promise<void>(r=>remote.close(()=>r()));clearHarnessRegistry();resetDatabaseClients();
  }
}
main().catch(e=>{console.error("Pi MCP native smoke failed:",e instanceof Error?e.name:"unknown");process.exitCode=1;});
