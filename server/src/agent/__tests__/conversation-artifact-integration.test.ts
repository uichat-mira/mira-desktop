import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, test } from "vitest";

import { getDb, resetDatabaseClients } from "@/db/index.js";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { conversationArtifacts } from "@/db/schema.js";
import {
  agentRunRepository,
  chatWorkspaceRepository,
  threadRepository,
  userRepository,
} from "@/db/repositories/index.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { conversationArtifactService } from "@/services/conversation-artifact.service.js";
import { privateAgentWorkspaceService } from "@/services/agent-workspace.service.js";
import { readConversationArtifact } from "@/services/conversation-artifact-read.service.js";
import { registerAgentWorkspaceOutputs } from "../workspace-artifact-registration";
import { createAgentGoal } from "../run-goal";
import { agentRunStore } from "../run-store.js";


const originalDatabaseUrl = process.env.DATABASE_URL;
let dbPath = "";

const initializeTestDatabase = () => {
  dbPath = createTimestampedTestArtifactPath(
    "db",
    `conversation-artifact-integration-${process.pid}-${Date.now()}`,
    ".sqlite",
  );
  process.env.DATABASE_URL = `file:${dbPath}`;
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
};

beforeEach(() => {
  initializeTestDatabase();
  agentRunStore.clear();
});

afterEach(() => {
  agentRunStore.clear();
  resetDatabaseClients();
  if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl;
  else delete process.env.DATABASE_URL;
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
  dbPath = "";
});

function fixture(root?:string){
  const user=userRepository.create({username:`artifact-${crypto.randomUUID()}`,passwordHash:"x",role:"user"});
  const thread=threadRepository.create({userId:user.id,title:"Artifact boundary"});
  const workspaceRoot=root??privateAgentWorkspaceService.ensure({threadId:thread.id,userId:user.id,storageRoot:path.dirname(dbPath)});
  const run=agentRunRepository.create({threadId:thread.id,userId:user.id,goal:createAgentGoal("Produce file"),runtimeInput:{messages:[],workspaceRoot}});
  const register=(declarations:Parameters<typeof registerAgentWorkspaceOutputs>[0]["declarations"])=>registerAgentWorkspaceOutputs({runId:run.id,threadId:thread.id,userId:user.id,sourceRootPath:workspaceRoot,declarations});
  return {user,thread,run,workspaceRoot,register};
}

test("explicit artifact registration excludes temporary files and survives repository reload",()=>{
  const f=fixture();
  fs.writeFileSync(path.join(f.workspaceRoot,"final.txt"),"final payload");
  fs.writeFileSync(path.join(f.workspaceRoot,"temporary.tmp"),"temporary payload");
  fs.writeFileSync(path.join(f.workspaceRoot,"summary.txt"),"summary payload");
  const refs=f.register([{sourceRelativePath:"temporary.tmp",lifecycle:"temporary"},{sourceRelativePath:"final.txt",lifecycle:"final",mimeType:"text/plain"},{sourceRelativePath:"summary.txt",lifecycle:"final",mimeType:"text/plain"}]);
  assert.equal(refs.length,2);const ref=refs.find(r=>r.sourceRelativePath==="final.txt")!;assert.ok(ref);assert.equal("absolutePath" in ref,false);
  assert.equal(getDb().select().from(conversationArtifacts).all().length,2);
  resetDatabaseClients();initializeThreadDatabase();
  assert.equal(agentRunRepository.get(f.run.id)?.runtimeInput?.workspaceRoot,f.workspaceRoot);
  const read=readConversationArtifact({id:ref.id,threadId:f.thread.id,userId:f.user.id});
  assert.deepEqual(read.reference,ref);assert.equal(read.contents.toString(),"final payload");
  assert.equal(conversationArtifactService.resolve({id:ref.id,threadId:f.thread.id,userId:f.user.id}).reference.id,ref.id);
});

test("artifact registration uses the frozen run root even after a workspace changes",()=>{
  const rootA=path.join(path.dirname(dbPath),`explicit-a-${crypto.randomUUID()}`),rootB=path.join(path.dirname(dbPath),`explicit-b-${crypto.randomUUID()}`);
  fs.mkdirSync(rootA,{recursive:true});fs.mkdirSync(rootB,{recursive:true});
  try{
    const f=fixture(rootA);const workspace=chatWorkspaceRepository.create({userId:f.user.id,name:"Explicit",rootPath:rootA,status:"active"});threadRepository.updateById(f.thread.id,{workspaceId:workspace.id});
    fs.writeFileSync(path.join(rootA,"final.txt"),"frozen-root");chatWorkspaceRepository.updateById(workspace.id,{rootPath:rootB});
    const [ref]=f.register([{sourceRelativePath:"final.txt",lifecycle:"final"}]);
    const resolved=conversationArtifactService.resolve({id:ref.id,threadId:f.thread.id,userId:f.user.id});
    assert.equal(resolved.absolutePath,path.join(fs.realpathSync(rootA),"final.txt"));assert.equal(fs.readFileSync(resolved.absolutePath,"utf8"),"frozen-root");
  }finally{fs.rmSync(rootA,{recursive:true,force:true});fs.rmSync(rootB,{recursive:true,force:true});}
});

test("temporary output is not registered",()=>{const f=fixture();fs.writeFileSync(path.join(f.workspaceRoot,"temporary.tmp"),"tmp");assert.deepEqual(f.register([{sourceRelativePath:"temporary.tmp",lifecycle:"temporary"}]),[]);assert.equal(getDb().select().from(conversationArtifacts).all().length,0);});

test("multiple explicit final registrations are atomic",()=>{const f=fixture();fs.writeFileSync(path.join(f.workspaceRoot,"first.txt"),"first");assert.throws(()=>f.register([{sourceRelativePath:"first.txt",lifecycle:"final"},{sourceRelativePath:"missing.txt",lifecycle:"final"}]),/Artifact source is missing/);assert.equal(getDb().select().from(conversationArtifacts).all().length,0);});
