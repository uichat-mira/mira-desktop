/** Cross-process Session driver exclusion; no model network or app data. */
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { createModels } from "pi-ai-durable";
import { fauxProvider } from "pi-ai-durable/providers/faux";
import { getTestArtifactDir } from "../src/test-support/artifacts";
import { openDurableCandidate } from "../src/agent/durable-runtime/session";
const root=getTestArtifactDir("durable-lock",process.argv[3]??"");
assert.ok(process.argv[3] && path.basename(process.argv[3])===process.argv[3] && ![".",".."].includes(process.argv[3]));
const marker=path.join(root,"ready");
async function open(){
  const faux=fauxProvider(),models=createModels();models.setProvider(faux.provider);
  return openDurableCandidate({storageRoot:root,owner:{userId:1,runId:"same-run"},model:{provider:"faux",modelId:"faux-1"},models});
}
async function main(){
  if(process.argv[2]==="hold"){
    const h=await open();fs.writeFileSync(marker,String(process.pid));
    const keepAlive = setInterval(()=>{},1000);
    try { await new Promise<void>(r=>process.once("SIGTERM",()=>r())); } finally { clearInterval(keepAlive); }
    await h.close();return;
  }
  assert.equal(process.argv[2],"test");assert.ok(!fs.existsSync(marker));
  const child=spawn(process.execPath,["--import","tsx",process.argv[1],"hold",process.argv[3]],{stdio:"inherit"});
  const exited=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(r=>child.once("exit",(code,signal)=>r({code,signal})));
  try {
    for(let i=0;i<150&&!fs.existsSync(marker);i++)await new Promise(r=>setTimeout(r,50));
    assert.ok(fs.existsSync(marker));
    assert.equal(child.exitCode,null); assert.equal(child.signalCode,null);
    await assert.rejects(open(),/locked|busy/i);
    child.kill("SIGKILL");assert.equal((await exited).signal,"SIGKILL");
    const h=await open();await h.close();
    console.log(JSON.stringify({pass:true,node:process.version,holder:child.pid,contender:process.pid,contenderBlocked:true,afterCrashReopened:true}));
  }finally{if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
