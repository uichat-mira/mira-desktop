import { legacyExtensionToken } from "@/test-support/legacy-extension-token.js";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createLocalLoginAccessToken, initializeAuthDatabase } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients } from "@/db";
import { agentRunRepository, userRepository } from "@/db/repositories";
import { threadService } from "@/services/thread.service";
import threadRoute from "@/routes/thread/index.js";
import { sendRouteError } from "@/utils/route-errors";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { createAgentGoal } from "@/agent/run-goal";
import { parseWorkspaceReference } from "@ui-chat-mira/core";
import { getRequiredRemoteScope } from "@/services/remote-device-auth.service";

const originalDb = process.env.DATABASE_URL;
let root: string;
let app: FastifyInstance;
beforeEach(async () => {
  vi.stubEnv("JWT_SECRET", crypto.randomUUID());
  root = createTimestampedTestArtifactPath("workspace-reference", "contract");
  fs.mkdirSync(root, {recursive:true});
  process.env.DATABASE_URL = "file:" + path.join(root,"test.sqlite");
  resetDatabaseClients();
  initializeAuthDatabase(); initializeModelConfigDatabase(); initializeKnowledgeBaseDatabase(); initializeRoleDatabase(); initializeThreadDatabase();
  app=Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await app?.close();
  resetDatabaseClients();
  if(originalDb===undefined)delete process.env.DATABASE_URL;else process.env.DATABASE_URL=originalDb;
  fs.rmSync(root,{recursive:true,force:true});
});
const prefix="#mira-workspace/";
const newUser=()=>userRepository.create({username:"ref-"+crypto.randomUUID(),passwordHash:"x",role:"user",isActive:true});
function fixture(){
  const user=newUser();
  const token=createLocalLoginAccessToken({id:user.id,username:user.username,role:user.role});
  const workspace=path.join(root,"source"), later=path.join(root,"later"), outside=path.join(root,"outside");
  for(const dir of [workspace,later,outside])fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(workspace,"报告 1.svg"),"source");
  fs.writeFileSync(path.join(later,"报告 1.svg"),"different content");
  fs.writeFileSync(path.join(outside,"secret.txt"),"secret");
  fs.mkdirSync(path.join(workspace,"output"));
  const thread=threadService.createThread({userId:user.id,title:"Reference contract"});
  const parent=threadService.createMessage(thread.id,user.id,{role:"user",content:"produce",parts:[{type:"text",text:"produce"}]});
  const id=crypto.randomUUID(), href=prefix+encodeURIComponent("报告 1.svg");
  const declared=[prefix+"报告%201.svg",prefix+"output",prefix+".",prefix+"alias/secret.txt",prefix+"missing",prefix+"%2e%2e/outside/secret.txt"];
  const content=declared.map(h=>"[resource]("+h+")").join("\n");
  const run=agentRunRepository.create({threadId:thread.id,userId:user.id,assistantMessageId:id,assistantParentId:parent.id,goal:createAgentGoal("produce"),runtimeInput:{messages:[],workspaceRoot:workspace,durableCandidate:true}});
  threadService.createMessage(thread.id,user.id,{id,parentId:parent.id,role:"assistant",content,parts:[{type:"text",id:"native:1",text:content}]});
  const url="/threads/"+thread.id+"/workspace-files";
  const resolve=(h=href,auth=token,route=url)=>app.inject({url:route+"?"+new URLSearchParams({messageId:id,href:h}),headers:{authorization:"Bearer "+auth}});
  return {user,token,workspace,later,outside,thread,run,id,href,url,resolve};
}

test("explicit relative references retain Unicode, reject ambiguous paths and schemes",()=>{
  expect(parseWorkspaceReference(prefix+encodeURIComponent("报告 1.svg"))).toBe("报告 1.svg");
  expect(parseWorkspaceReference(prefix+".")).toBe(".");
  expect(parseWorkspaceReference(prefix+"folder/a%23b.txt")).toBe("folder/a#b.txt");
  for(const href of ["https://example.com/a","file:///etc/passwd",prefix+"",prefix+"../x",prefix+"%2e%2e/x",prefix+"%2Fx",prefix+"a%5Cb",prefix+"C%3A/x",prefix+"a//b",prefix+"a%00",prefix+"NUL.txt",prefix+"a%20",prefix+"a%2E",prefix+"x#y",prefix+"bad%"])expect(parseWorkspaceReference(href),href).toBeNull();
});
test("owned committed reference resolves against its frozen Run after thread changes and cancellation",async()=>{
  const f=fixture();
  const newer=threadService.createChatWorkspace({userId:f.user.id,name:"Later",rootPath:f.later});
  threadService.updateThread(f.thread.id,f.user.id,{workspaceId:newer.id});
  agentRunRepository.update(f.run.id,{status:"cancelled"});
  const reply=await f.resolve();
  expect(reply.statusCode,reply.body).toBe(200);
  expect(reply.json().data).toMatchObject({target:{source:{threadId:f.thread.id,reference:{messageId:f.id,href:f.href}},relativePath:"报告 1.svg"},node:{relativePath:"报告 1.svg",kind:"file",sizeBytes:6}});
  expect((await f.resolve(prefix+"output")).json().data.node.kind).toBe("directory");
  expect((await f.resolve(prefix+".")).json().data.node.relativePath).toBe(".");
  expect(getRequiredRemoteScope("GET",f.url)).toBeNull();
  resetDatabaseClients();
  expect((await f.resolve()).statusCode).toBe(200);
});
test("reject missing, undeclared, traversal, symlink and other account/message",async()=>{
  const f=fixture();
  fs.symlinkSync(f.outside,path.join(f.workspace,"alias"),process.platform==="win32"?"junction":"dir");
  expect((await f.resolve(prefix+"alias/secret.txt")).statusCode).toBe(403);
  expect((await f.resolve(prefix+"%2e%2e/outside/secret.txt")).statusCode).toBe(400);
  expect((await f.resolve(prefix+"missing")).statusCode).toBe(404);
  expect((await f.resolve(prefix+"output/other.txt")).statusCode).toBe(404);
  // A prefix of a declared destination must not be accepted.
  fs.writeFileSync(path.join(f.workspace,"报告 1"),"not declared");
  expect((await f.resolve(prefix+encodeURIComponent("报告 1"))).statusCode).toBe(404);
  const other=newUser();
  const otherToken=createLocalLoginAccessToken({id:other.id,username:other.username,role:other.role});
  expect((await f.resolve(f.href,otherToken)).statusCode).toBe(404);
  const wrongThread=threadService.createThread({userId:f.user.id,title:"Wrong thread"});
  expect((await f.resolve(f.href,f.token,"/threads/"+wrongThread.id+"/workspace-files")).statusCode).toBe(404);
  // Retired tokens fail authentication before the workspace policy runs.
  const nonLocal=legacyExtensionToken(f.user);
  expect((await f.resolve(f.href,nonLocal)).statusCode).toBe(401);
  fs.rmSync(path.join(f.workspace,"报告 1.svg"));
  expect((await f.resolve()).statusCode).toBe(404);
});

test("file surface reads current and original roots independently; metadata, lazy children and preview use one scoped identity",async()=>{
  const f=fixture();
  const later=threadService.createChatWorkspace({userId:f.user.id,name:"Later",rootPath:f.later});
  threadService.updateThread(f.thread.id,f.user.id,{workspaceId:later.id});
  fs.mkdirSync(path.join(f.workspace,"output","nested"));
  fs.writeFileSync(path.join(f.workspace,"output","nested","hello.txt"),"真实文本");
  fs.writeFileSync(path.join(f.workspace,"image.svg"),"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100\" height=\"100\"/>");
  fs.writeFileSync(path.join(f.workspace,"unsafe.html"),"<script>alert(1)</script>");
  fs.writeFileSync(path.join(f.workspace,"binary.bin"),Buffer.from([0,1,2,255]));
  fs.writeFileSync(path.join(f.workspace,"large.txt"),Buffer.alloc(257*1024,65));
  fs.symlinkSync(f.outside,path.join(f.workspace,"alias"),process.platform==="win32"?"junction":"dir");
  const url="/threads/"+f.thread.id+"/workspace-files";
  const query=(params:Record<string,string>,token=f.token,suffix="")=>app.inject({
    url:url+suffix+"?"+new URLSearchParams(params),headers:{authorization:"Bearer "+token},
  });
  const reference={messageId:f.id,href:f.href};
  const original=await query({...reference,view:"metadata"});
  expect(original.statusCode,original.body).toBe(200);
  const initial=original.json().data;
  expect(initial.node).toEqual({relativePath:"报告 1.svg",kind:"file",sizeBytes:6});
  expect(initial.target.source).toEqual({threadId:f.thread.id,reference});
  expect(initial.target.scopeKey).toMatch(/^[a-f0-9]{64}$/);
  expect(original.body).not.toContain(f.workspace);
  const scoped={...reference,scopeKey:initial.target.scopeKey};
  for (const format of ["docx","xlsx","pptx","pdf"]) {
    const relativePath = "测试." + format.toUpperCase();
    const bytes = Buffer.from([0, 255, 1, 2]);
    fs.writeFileSync(path.join(f.workspace, relativePath), bytes);
    const response = await query({...scoped, relativePath, view:"preview"});
    expect(response.json().data.preview).toEqual({kind:"document",format,base64:bytes.toString("base64")});
  }
  fs.writeFileSync(path.join(f.workspace,"large.pdf"), "");
  fs.truncateSync(path.join(f.workspace,"large.pdf"), 16*1024*1024+1);
  expect((await query({...scoped,relativePath:"large.pdf",view:"preview"})).json().data.preview.kind).toBe("unsupported");
  const children=await query({...scoped,relativePath:".",view:"children"});
  expect(children.statusCode,children.body).toBe(200);
  expect(children.json().data.entries.map((e:{relativePath:string})=>e.relativePath)).toContain("output");
  expect(children.json().data.entries.map((e:{relativePath:string})=>e.relativePath)).not.toContain("alias");
  const nested=await query({...scoped,relativePath:"output/nested",view:"children"});
  expect(nested.json().data.entries).toEqual([{relativePath:"output/nested/hello.txt",kind:"file"}]);
  expect((await query({...scoped,relativePath:"output/nested/hello.txt",view:"preview"})).json().data.preview).toEqual({kind:"text",text:"真实文本"});
  const image=(await query({...scoped,relativePath:"image.svg",view:"preview"})).json().data.preview;
  expect(image.kind).toBe("image");expect(image.dataUrl).toMatch(/^data:image\/svg\+xml;base64,/);
  expect((await query({...scoped,relativePath:"unsafe.html",view:"preview"})).json().data.preview).toEqual({kind:"text",text:"<script>alert(1)</script>"});
  for(const relativePath of ["large.txt","binary.bin"])
    expect((await query({...scoped,relativePath,view:"preview"})).json().data.preview).toEqual({kind:"unsupported"});
  expect((await query({...scoped,relativePath:"alias/secret.txt",view:"preview"})).statusCode).toBe(403);
  expect((await query({...scoped,relativePath:"../outside/secret.txt"})).statusCode).toBe(400);
  expect((await query({...reference,relativePath:"output"})).statusCode).toBe(403);
  const native=await query({...scoped,relativePath:"image.svg"},f.token,"/native-target");
  expect(native.statusCode,native.body).toBe(200);
  expect(native.json().data.absolutePath).toBe(fs.realpathSync(path.join(f.workspace,"image.svg")));
  const current=(await query({view:"children"})).json().data;
  expect(current.target.scopeKey).not.toBe(initial.target.scopeKey);
  expect(current.entries).toEqual([{relativePath:"报告 1.svg",kind:"file"}]);
  const currentFile=(await query({scopeKey:current.target.scopeKey,relativePath:"报告 1.svg",view:"preview"})).json().data;
  expect(currentFile.node.sizeBytes).toBe(17);
  expect((await query({scopeKey:initial.target.scopeKey,relativePath:"."})).statusCode).toBe(403);
  expect(getRequiredRemoteScope("GET",url)).toBeNull();
  expect(getRequiredRemoteScope("GET",url+"/native-target")).toBeNull();
  expect((await query({...scoped,relativePath:"image.svg"},legacyExtensionToken(f.user),"/native-target")).statusCode).toBe(401);
  const other=newUser();
  expect((await query({...scoped,relativePath:"image.svg"},createLocalLoginAccessToken({id:other.id,username:other.username,role:other.role}))).statusCode).toBe(404);
  fs.rmSync(path.join(f.workspace,"image.svg"));
  expect((await query({...scoped,relativePath:"image.svg"},f.token,"/native-target")).statusCode).toBe(404);
});

test("local draft review binds both versions, preserves prior attachments and never installs on preview",async()=>{
  const f=fixture();
  const {getDefaultSkillRegistry}=await import("@/skills/context/scanner");
  const oldRoot=process.env.MIRA_USER_SKILLS_ROOT;
  const installed=path.join(root,"installed");
  process.env.MIRA_USER_SKILLS_ROOT=installed;
  try {
    const scopeKey=(await f.resolve()).json().data.target.scopeKey;
    const relativePath="skill-drafts/review-demo/SKILL.md";
    const dir=path.dirname(path.join(f.workspace,relativePath));
    for(const name of ["examples","references"])fs.mkdirSync(path.join(dir,name),{recursive:true});
    fs.writeFileSync(path.join(dir,"SKILL.md"),"---\nname: review-demo\ndescription: Verify a draft\n---\nRead references/checklist.md");
    fs.writeFileSync(path.join(dir,"examples/cases.md"),"Review budgets. Do not format spreadsheets.");
    const checklist=path.join(dir,"references/checklist.md");
    fs.writeFileSync(checklist,"Check the original.");
    fs.writeFileSync(path.join(dir,"private.txt"),"Do not import.");
    const url=f.url+"/skill-draft?"+new URLSearchParams({relativePath,scopeKey,messageId:f.id,href:f.href});
    const post=(confirm?:string)=>app.inject({method:"POST",url,headers:{authorization:"Bearer "+f.token},payload:{confirm}});
    const entry = path.join(dir, "SKILL.md");
    const original = fs.readFileSync(entry, "utf8");
    fs.writeFileSync(entry, original.replace("name:", "runtimeBindings: unsupported\nname:"));
    expect((await post()).statusCode).toBe(400);
    fs.writeFileSync(entry, original);
    const first=await post();
    expect(first.statusCode,first.body).toBe(200);
    expect(first.json().data.changes).toHaveLength(3);
    expect(fs.existsSync(installed)).toBe(false);
    expect((await post(first.json().data.revision)).statusCode).toBe(200);
    const pkg=path.join(installed,"内容创作/review-demo");
    expect(fs.existsSync(path.join(pkg,"private.txt"))).toBe(false);
    const extra=path.join(pkg,"example.bin");
    fs.writeFileSync(extra,Buffer.from([0,255]));
    fs.writeFileSync(checklist,"Also check the copy.");
    const revision=(await post()).json().data;
    expect(revision.changes[0].diff).toContain("-Check the original.");
    expect(revision.changes[0].diff).toContain("+Also check the copy.");
    const old=path.join(pkg,"references/checklist.md");
    expect(fs.readFileSync(old,"utf8")).toBe("Check the original.");
    fs.writeFileSync(checklist,"Different draft");
    expect((await post(revision.revision)).statusCode).toBe(400);
    fs.writeFileSync(checklist,"Also check the copy.");
    fs.writeFileSync(old,"Concurrent revision");
    expect((await post(revision.revision)).statusCode).toBe(400);
    expect(fs.readFileSync(old,"utf8")).toBe("Concurrent revision");
    expect((await post((await post()).json().data.revision)).statusCode).toBe(200);
    expect(fs.readFileSync(extra)).toEqual(Buffer.from([0,255]));
    fs.writeFileSync(checklist,"api_key: synthetic_example_only");
    expect((await post()).statusCode).toBe(400);
    expect(fs.readFileSync(old,"utf8")).toBe("Also check the copy.");
  } finally {
    if(oldRoot===undefined)delete process.env.MIRA_USER_SKILLS_ROOT;else process.env.MIRA_USER_SKILLS_ROOT=oldRoot;
    getDefaultSkillRegistry().invalidate();
  }
});
