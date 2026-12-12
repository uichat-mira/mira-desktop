import { expect,test } from "vitest";
import { trajectoryArguments,trajectoryResult } from "./trajectory-projection";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { openTrajectoryReader } from "./trajectory-reader";
import { createHash } from "node:crypto";
import { mkdtempSync,rmSync,readdirSync,readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { getTestArtifactDir } from "@/test-support/artifacts";

test("trajectory preserves recorded tool arguments and model-facing results without masking",()=>{
  const args={path:".env.local",apiKey:"SYNTHETIC_ARG",headers:{Authorization:"Bearer SYNTHETIC_HEADER"},nested:[1,"two"]};
  for(const value of [args,{path:"skill://private/a"},{command:"echo test",env:{password:"SYNTHETIC_PASSWORD"}},{custom:{cookie:"SYNTHETIC_COOKIE"}}]){
    const detail=trajectoryArguments(value);
    expect(detail.state).toBe("available");
    expect(JSON.parse(detail.preview!)).toEqual(value);
  }
  const first='Visible\nAuthorization: Bearer SYNTHETIC_CREDENTIAL\npassword: "multi word fixture"';
  const error="<harness>[error] actual fixture failure</harness>";
  const entry={id:1,conversationId:1,kind:"pi.tool-result",data:{diagnostics:[{severity:"error",code:"tool_error",message:"PRIVATE_RAW_DIAGNOSTIC"}]},
    model:[{role:"toolResult",toolCallId:"a",toolName:"external_fixture",isError:true,content:[
      {type:"text",text:first},{type:"image",data:"PRIVATE_IMAGE",mimeType:"image/png"},
      {type:"text",text:error}],details:{secret:"PRIVATE_DETAILS"}}]} as unknown as EntryRecord;
  expect(trajectoryResult(entry)).toEqual({state:"available",preview:first+"\n"+error,omittedNonTextBlocks:1});
  expect(trajectoryResult(undefined)).toEqual({state:"not_recorded"});
  expect(trajectoryArguments(undefined)).toEqual({state:"not_recorded"});
  const imageOnly={...entry,model:[{role:"toolResult",content:[{type:"image",data:"PRIVATE_IMAGE"}]}]} as unknown as EntryRecord;
  expect(trajectoryResult(imageOnly)).toEqual({state:"non_text",omittedNonTextBlocks:1});
  const large={...entry,model:[{role:"toolResult",content:[{type:"text",text:"x".repeat(200000)}]}]} as unknown as EntryRecord;
  expect(trajectoryResult(large)).toEqual({state:"available",truncated:true,preview:"x".repeat(4096)});
  expect(trajectoryArguments({content:"x".repeat(10000)})).toMatchObject({state:"available",truncated:true});
  expect(trajectoryArguments({content:"x".repeat(10000)}).preview).toHaveLength(4096);
});
test("existing-store reader does not create missing or migrate incompatible native files",async()=>{
  const dir=mkdtempSync(path.join(getTestArtifactDir("durable"),"trajectory-guard-"));
  const owner={userId:1,runId:"guard"};
  const file=path.join(dir,createHash("sha256").update(JSON.stringify([1,"guard"])).digest("hex")+".sqlite");
  try{
    await expect(openTrajectoryReader(dir,owner)).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
    const db=new DatabaseSync(file);db.exec("CREATE TABLE durable_schema(singleton INTEGER PRIMARY KEY,version INTEGER); INSERT INTO durable_schema VALUES(1,2)");db.close();
    const before=readFileSync(file);
    await expect(openTrajectoryReader(dir,owner)).rejects.toThrow("Incompatible");
    expect(readFileSync(file)).toEqual(before);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
