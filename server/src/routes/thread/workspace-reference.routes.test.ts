import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createAccessToken, createLocalLoginAccessToken, initializeAuthDatabase } from "@/db/auth.db";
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
  const url="/threads/"+thread.id+"/messages/"+id+"/workspace-reference";
  const resolve=(h=href,auth=token,route=url)=>app.inject({url:route+"?href="+encodeURIComponent(h),headers:{authorization:"Bearer "+auth}});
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
  expect(reply.json().data).toEqual({messageId:f.id,threadId:f.thread.id,href:f.href,relativePath:"报告 1.svg",kind:"file",sizeBytes:6});
  expect((await f.resolve(prefix+"output")).json().data.kind).toBe("directory");
  expect((await f.resolve(prefix+".")).json().data.relativePath).toBe(".");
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
  expect((await f.resolve(f.href,f.token,"/threads/"+wrongThread.id+"/messages/"+f.id+"/workspace-reference")).statusCode).toBe(404);
  const nonLocal=createAccessToken({id:f.user.id,username:f.user.username,role:f.user.role});
  expect((await f.resolve(f.href,nonLocal)).statusCode).toBe(403);
  fs.rmSync(path.join(f.workspace,"报告 1.svg"));
  expect((await f.resolve()).statusCode).toBe(404);
});
