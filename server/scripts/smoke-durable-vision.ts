import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import sharp from "sharp";
import {initializeModelConfigDatabase} from "../src/db/model-config.db";
import { fixtureMainModel } from "../src/test-support/language-model-fixture";
import { initializeAuthDatabase } from "../src/db/auth.db";
import {createTimestampedTestArtifactPath} from "../src/test-support/artifacts";
import {resolveDurableMainModel,preflightConfiguredDurableChat} from "../src/agent/durable-runtime/configured-model";
import {projectDurableContext} from "../src/agent/durable-runtime/configured-context";
import {openDurableCandidate} from "../src/agent/durable-runtime/session";

async function main(){
  assert.equal(process.env.DATABASE_URL,"file::memory:");
  const key=process.env.RESEARCH_API_KEY,baseUrl=process.env.RESEARCH_BASE_URL,id=process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
  assert.ok(key&&baseUrl&&id,"Authorized research model not configured");
  const url=new URL(baseUrl);
  assert.equal(url.protocol,"https:");assert.ok(!url.username&&!url.password&&!url.search&&!url.hash);
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  fixtureMainModel(1,baseUrl,id,"openai-completions",key);
  const binding=resolveDurableMainModel(1,true);
  assert.ok(binding.sourceModel.input.includes("image"),"Model does not declare vision");
  // Random code exists only inside the pixels, never in the text request or name.
  const code=String(crypto.randomInt(100000,1000000));
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240"><rect width="640" height="240" fill="white"/><text x="320" y="156" text-anchor="middle" font-family="Arial,sans-serif" font-size="110" font-weight="bold" fill="black">'+code+'</text></svg>';
  const data=await sharp(Buffer.from(svg)).png().toBuffer();
  const messages=await preflightConfiguredDurableChat({userId:1,messages:[{role:"user",content:"Read the six digits in the attached image. Reply with only the digits.",parts:[{type:"text",text:"Read the six digits in the attached image. Reply with only the digits."},{type:"image",image:"data:image/png;base64,"+data.toString("base64")}]}]});
  const projected=projectDurableContext({messages:messages.messages},binding.sourceModel);
  const root=createTimestampedTestArtifactPath("durable","vision-smoke");
  const session=await openDurableCandidate({storageRoot:path.resolve(root),owner:{userId:1,runId:crypto.randomUUID()},model:binding.model,models:binding.models});
  try{
    const {conversation,context}=session;
    await conversation.configure({instructions:"Read the user's image and answer concisely.",maxTurns:2,compaction:{enabled:false}},context);
    const sub=await conversation.submit({type:"input",content:projected.prompt,whenBusy:"reject"},context);
    const timeout=setTimeout(()=>{void conversation.abort(context);},75_000);
    try{await sub.wait(context);await conversation.waitForIdle(context);}finally{clearTimeout(timeout);}
    const entries=(await conversation.context(context)).entries;
    const answers=entries.flatMap(e=>e.model??[]).filter(m=>m.role==="assistant");
    const answer=answers.flatMap(m=>m.content).filter(b=>b.type==="text").map(b=>b.text).join("").trim();
    const pass=answer===code;
    const tokens=answers.reduce((sum,m)=>sum+m.usage.totalTokens,0);
    console.log(JSON.stringify({pass,model:id,actualNativeImage:entries.flatMap(e=>e.model??[]).some(m=>m.role==="user"&&Array.isArray(m.content)&&m.content.some(b=>b.type==="image")),correctDigits:pass,tokens,stopReasons:answers.map(m=>m.stopReason),session:root}));
    assert.ok(pass&&tokens>0,"Native vision smoke did not read the synthetic image");
  }finally{await session.close();}
}
main().catch(error=>{console.error("AGT-090 vision smoke failed:",error instanceof Error?error.name:"unknown");process.exitCode=1;});
