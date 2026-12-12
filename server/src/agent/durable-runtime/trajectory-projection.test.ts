import { expect,test } from "vitest";
import { trajectoryArguments,trajectoryResult } from "./trajectory-projection";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { openTrajectoryReader } from "./trajectory-reader";
import { createHash } from "node:crypto";
import { mkdtempSync,writeFileSync,rmSync,readdirSync,readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { getTestArtifactDir } from "@/test-support/artifacts";

test("trajectory detail omits unknown tools, private paths, arbitrary fields, diagnostics and images",()=>{
  const args=trajectoryArguments("read",{path:"note.txt",offset:1,apiKey:"PRIVATE_ARG",header:"PRIVATE_HEADER"});
  expect(args.state).toBe("redacted");expect(args.preview).toContain("note.txt");expect(args.preview).not.toMatch(/PRIVATE/);
  expect(trajectoryArguments("read",{path:".env.local"}).state).toBe("withheld");
  expect(trajectoryArguments("read",{path:"skill://private/a"}).state).toBe("withheld");
  expect(trajectoryArguments("terminal",{command:"echo PRIVATE"}).state).toBe("withheld");
  const entry={id:1,conversationId:1,kind:"pi.tool-result",data:{diagnostics:[{severity:"error",code:"tool_error",message:"PRIVATE_DIAG"}]},
    model:[{role:"toolResult",toolCallId:"a",toolName:"read",isError:false,content:[
      {type:"text",text:"Visible\nAuthorization: Bearer custom-private-credential\npassword: \"multi word secret\""},
      {type:"image",data:"PRIVATE_IMAGE",mimeType:"image/png"},
      {type:"text",text:"<harness>PRIVATE_DIAG</harness>"}],details:{secret:"PRIVATE_DETAILS"}}]} as unknown as EntryRecord;
  const output=trajectoryResult("read",{path:"note.txt"},entry);
  expect(output.state).toBe("redacted");expect(output.preview).toContain("Visible");
  expect(output.preview).not.toMatch(/PRIVATE|custom-private-credential|multi word secret/);
  const cookie=trajectoryArguments("grep",{pattern:"Cookie: session=private-one; other=private-two"});
  expect(cookie.preview).not.toMatch(/private-one|private-two/);
  expect(trajectoryResult("read",{path:".env"},entry).state).toBe("withheld");
  expect(trajectoryResult("mcp_example",{},entry).state).toBe("withheld");
  expect(trajectoryResult("read",{},undefined).state).toBe("not_recorded");
  const large={...entry,data:{diagnostics:[]},model:[{role:"toolResult",content:[{type:"text",text:"x".repeat(10000)}]}]} as unknown as EntryRecord;
  expect(trajectoryResult("read",{path:"note.txt"},large)).toMatchObject({truncated:true,preview:"x".repeat(4096)});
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
