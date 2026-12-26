import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { Harness, createRegistry, ReadOnlySession, type CommitPublication } from "@earendil-works/pi-durable";
import { openNodeSqliteDatabase, openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "pi-ai-durable";
import { fauxAssistantMessage, fauxProvider } from "pi-ai-durable/providers/faux";
import { expect, test } from "vitest";
import { getTestArtifactDir } from "@/test-support/artifacts";
import { openDurableCandidate } from "./session";

function fixture() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, models, model: {provider:"faux",modelId:"faux-1"} };
}

async function inventory(root:string) {
  return Object.fromEntries(await Promise.all((await readdir(root)).sort().map(async name=>{
    const file=path.join(root,name);
    return [name,{size:(await stat(file)).size,sha256:createHash("sha256").update(await readFile(file)).digest("hex")}];
  })));
}

test("DSK-041: SDK 1.8.0 storage initialization rejects a true read-only existing database and missing path",async()=>{
  const root=await mkdtemp(path.join(getTestArtifactDir("durable"),"trajectory-storage-"));
  const file=path.join(root,"fixture.sqlite");
  const {faux,models,model}=fixture();
  try {
    faux.setResponses([fauxAssistantMessage("Committed fixture")]);
    const writer=await Harness.open(await openNodeSqliteStorage(file),{models,registry:createRegistry()},ctx);
    try {
      const c=await writer.root(ctx,{agent:{model}});
      expect((await (await c.submit({type:"input",content:"fixture"},ctx)).wait(ctx)).status).toBe("done");
    } finally {await writer.close(ctx);}
    const before=await inventory(root);
    await expect(openNodeSqliteStorage(file,{mode:"read-only",busyTimeoutMs:0})).rejects.toThrow(/readonly|read-only/i);
    const missing=path.join(root,"missing","fixture.sqlite");
    await expect(openNodeSqliteStorage(missing,{mode:"read-only",busyTimeoutMs:0})).rejects.toThrow();
    const after=await inventory(root);
    expect(after["fixture.sqlite"]).toEqual(before["fixture.sqlite"]);
    expect(after).not.toHaveProperty("missing");
    expect(faux.state.callCount).toBe(1);
    // SQLite may create WAL/SHM files even for a read-only WAL connection.
    // Test-only inspection of native SQLite: proves direct SELECT is possible,
    // not a recommendation to bind the product to Pi's private schema.
    const raw=await openNodeSqliteDatabase(file,{mode:"read-only"});
    try {
      const schema=await raw.get<{version:number}>("SELECT version FROM durable_schema WHERE singleton=1");
      expect(schema?.version).toBeGreaterThan(0);
      const entries=await raw.get<{count:number}>("SELECT count(*) AS count FROM entries");
      expect(entries?.count).toBeGreaterThan(0);
      await expect(raw.run("UPDATE durable_schema SET version=version")).rejects.toThrow(/readonly|read-only/i);
      console.log("DSK-041 storage open",{node:process.version,before,after,schema,entries});
    } finally { await raw.close(); }
    expect((await inventory(root))["fixture.sqlite"]).toEqual(before["fixture.sqlite"]);
    const uninitialized=path.join(root,"uninitialized.sqlite");
    const empty=new DatabaseSync(uninitialized);
    empty.close();
    const emptyBefore=(await inventory(root))["uninitialized.sqlite"];
    await expect(openNodeSqliteStorage(uninitialized,{mode:"read-only",busyTimeoutMs:0})).rejects.toThrow(/readonly|read-only/i);
    expect((await inventory(root))["uninitialized.sqlite"]).toEqual(emptyBefore);
  } finally {await rm(root,{recursive:true,force:true});}
},20000);

test("DSK-041: observe the live writer without a second driver; detach without cancelling it",async()=>{
  const storageRoot=await mkdtemp(path.join(getTestArtifactDir("durable"),"trajectory-live-"));
  const {faux,models,model}=fixture();
  const options={storageRoot,models,model,owner:{userId:1,runId:"active"}};
  const entered=Promise.withResolvers<void>();
  const release=Promise.withResolvers<void>();
  faux.setResponses([async()=>{entered.resolve();await release.promise;return fauxAssistantMessage("Still running after viewer closes");}]);
  const session=await openDurableCandidate(options);
  const events:CommitPublication[]=[];
  const watcher=session.harness.observeCommits({advance:p=>events.push(p),end(){}});
  const other:CommitPublication[]=[];
  const watcher2=session.harness.observeCommits({advance:p=>other.push(p),end(){}});
  try {
    const sub=await session.conversation.submit({type:"input",content:"live fixture",requestId:"active"},ctx);
    await entered.promise;
    expect(faux.state.callCount).toBe(1);
    expect(events.length).toBeGreaterThan(0);
    const snapshot=await session.harness.commit(async tx=>({
      tasks:(await tx.scanTasks({},128)).items,
      entries:(await tx.scanEntries({conversationId:session.conversation.id,order:"ascending"},128)).items,
      submission:await tx.submissionByRequest(session.conversation.id,"active")
    }),ctx);
    expect(snapshot.submission?.status).toBe("placed");
    expect(snapshot.tasks.some(t=>t.state.status==="running")).toBe(true);
    await expect(openDurableCandidate(options)).rejects.toThrow("already open");
    // Prove the separate process cannot become a driver while the real
    // writer owns its OS-backed mutex. It does not touch the data file.
    const lock=path.join(storageRoot,createHash("sha256").update(JSON.stringify([1,"active"])).digest("hex")+".sqlite.driver-lock");
    const probe=execFileSync(process.execPath,["--input-type=module","-e",`
      import { DatabaseSync } from "node:sqlite";
      const db=new DatabaseSync(process.argv[1],{timeout:0});
      try { db.exec("BEGIN IMMEDIATE"); console.log("acquired"); db.exec("ROLLBACK"); }
      catch(e) { console.log(e.message); }
      finally { db.close(); }
    `,lock],{encoding:"utf8",timeout:5000});
    expect(probe).toMatch(/locked|busy/i);
    const count=events.length;
    watcher.detach();
    release.resolve();
    expect((await sub.wait(ctx)).status).toBe("done");
    await session.conversation.waitForIdle(ctx);
    expect(events.length).toBe(count);
    expect(other.length).toBeGreaterThan(count);
    expect(faux.state.callCount).toBe(1);
    expect(JSON.stringify((await session.conversation.context(ctx)).entries)).toContain("Still running after viewer closes");
    console.log("DSK-041 live observer",{commitsBeforeDetach:count,remainingObserverCommits:other.length,crossProcessDriver:probe.trim(),entriesAtPause:snapshot.entries.length,taskCount:snapshot.tasks.length,modelCalls:faux.state.callCount});
  } finally {watcher.detach();watcher2.detach();release.resolve();await session.close();await rm(storageRoot,{recursive:true,force:true});}
},20000);

// Test-only evidence of persisted logical state; production trajectory uses
// the native API, not SQL decoding. The two schema reads distinguish schema
// version from the allocator/commit sequence and business records.
async function logicalState(file:string) {
  const db=await openNodeSqliteDatabase(file,{mode:"read-only"});
  try {
    return await db.transaction(async tx=>{
      const schema=await tx.all<{name:string,sql:string}>("SELECT name,sql FROM sqlite_schema WHERE type='table' ORDER BY name");
      const records:Record<string,unknown>={};
      for(const table of schema) {
        if(!/^[a-z_]+$/.test(table.name)) throw Error("unexpected fixture table");
        records[table.name]=await tx.all('SELECT * FROM "'+table.name+'" ORDER BY rowid');
      }
      return {schema,records};
    });
  } finally {await db.close();}
}

test("DSK-041 official original reader: committed database and logical records are unchanged",async()=>{
  const storageRoot=await mkdtemp(path.join(getTestArtifactDir("durable"),"trajectory-original-"));
  const {faux,models,model}=fixture();
  const options={storageRoot,models,model,owner:{userId:1,runId:"original"}};
  const file=path.join(storageRoot,createHash("sha256").update(JSON.stringify([1,"original"])).digest("hex")+".sqlite");
  try {
    faux.setResponses([fauxAssistantMessage("Original fixture")]);
    const writer=await openDurableCandidate(options);
    let entries;
    try {
      const sub=await writer.conversation.submit({type:"input",content:"fixture",requestId:"original"},ctx);
      expect((await sub.wait(ctx)).status).toBe("done");
      await writer.conversation.waitForIdle(ctx);
      entries=(await writer.conversation.context(ctx)).entries;
    } finally {await writer.close();}
    const before=await inventory(storageRoot);
    const state=await logicalState(file);
    // A read-only SQLite diagnostic itself can create WAL sidecars. The
    // official viewer is allowed to checkpoint these; logical state is authoritative.
    const viewer=await openExistingFixture(file);
    try {
      const cs=await viewer.commit(tx=>tx.scanConversations({},10),ctx);
      expect(cs.items).toHaveLength(1);
      const c=await viewer.conversation(cs.items[0].id,ctx);
      expect((await c!.context(ctx)).entries).toEqual(entries);
      expect(viewer.wake()).toEqual({active:false});
      expect(()=>viewer.resume()).toThrow(ReadOnlySession);
      await expect(c!.submit({type:"input",content:"forbidden"},ctx)).rejects.toThrow(ReadOnlySession);
      await expect(viewer.commit(tx=>tx.appendEntry(c!.id,{kind:"forbidden"}),ctx)).rejects.toThrow(ReadOnlySession);
    } finally {await viewer.close(ctx);}
    const after=await inventory(storageRoot);
    expect(after).toEqual(before);
    expect(await logicalState(file)).toEqual(state);
    expect(faux.state.callCount).toBe(1);
    console.log("DSK-041 official original",{before,after,tables:state.schema.length,logicalEqual:true,modelCalls:faux.state.callCount});
  } finally {await rm(storageRoot,{recursive:true,force:true});}
},20000);

test("DSK-041 official reader coexists with active original writer and cannot recover running tasks",async()=>{
  const storageRoot=await mkdtemp(path.join(getTestArtifactDir("durable"),"trajectory-original-live-"));
  const {faux,models,model}=fixture();
  const options={storageRoot,models,model,owner:{userId:1,runId:"original-live"}};
  const file=path.join(storageRoot,createHash("sha256").update(JSON.stringify([1,"original-live"])).digest("hex")+".sqlite");
  const entered=Promise.withResolvers<void>();
  const release=Promise.withResolvers<void>();
  faux.setResponses([async()=>{entered.resolve();await release.promise;return fauxAssistantMessage("Writer completed with viewer open");}]);
  const writer=await openDurableCandidate(options);
  let viewer:Harness|undefined;
  try {
    const sub=await writer.conversation.submit({type:"input",content:"live",requestId:"original-live"},ctx);
    await entered.promise;
    const state=await logicalState(file);
    const started=performance.now();
    viewer=await openExistingFixture(file);
    const openMs=performance.now()-started;
    const live=await viewer.commit(async tx=>({
      tasks:(await tx.scanTasks({},128)).items,
      submission:await tx.submissionByRequest(writer.conversation.id,"original-live")
    }),ctx);
    expect(live.tasks.some(t=>t.state.status==="running")).toBe(true);
    expect(live.submission?.status).toBe("placed");
    expect(viewer.wake()).toEqual({active:false});
    expect(()=>viewer!.resume()).toThrow(ReadOnlySession);
    expect(await logicalState(file)).toEqual(state);
    const probe=execFileSync(process.execPath,["--input-type=module","-e",`
      import { Harness,createRegistry } from "@earendil-works/pi-durable";
      import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
      import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
      import { createModels } from "pi-ai-durable";
      const viewer=await Harness.open(await openNodeSqliteStorage(process.argv[1]),{models:createModels(),registry:createRegistry(),readOnly:true},ctx);
      try {
        const data=await viewer.commit(async tx=>({tasks:(await tx.scanTasks({},128)).items.map(t=>t.state.status),wake:viewer.wake()}),ctx);
        console.log(JSON.stringify(data));
      } finally {await viewer.close(ctx);}
    `,file],{cwd:process.cwd(),encoding:"utf8",timeout:10000});
    expect(JSON.parse(probe)).toEqual({tasks:["running"],wake:{active:false}});
    expect(await logicalState(file)).toEqual(state);
    await expect(openDurableCandidate(options)).rejects.toThrow("already open");
    // The writer commits while the second, read-only Harness remains open.
    release.resolve();
    expect((await sub.wait(ctx)).status).toBe("done");
    await writer.conversation.waitForIdle(ctx);
    const completed=await viewer.commit(async tx=>({
      entries:(await tx.scanEntries({conversationId:writer.conversation.id,order:"ascending"},128)).items,
      submission:await tx.submissionByRequest(writer.conversation.id,"original-live")
    }),ctx);
    expect(completed.submission?.status).toBe("done");
    expect(JSON.stringify(completed.entries)).toContain("Writer completed with viewer open");
    const finished=await logicalState(file);
    await viewer.close(ctx);
    viewer=undefined;
    expect(await logicalState(file)).toEqual(finished);
    expect(faux.state.callCount).toBe(1);
    console.log("DSK-041 official live",{openMs,crossProcess:JSON.parse(probe),initialStatus:live.submission?.status,finalStatus:completed.submission?.status,logicalEqual:true,modelCalls:faux.state.callCount});
  } finally {release.resolve();await viewer?.close(ctx);await writer.close();await rm(storageRoot,{recursive:true,force:true});}
},20000);

// Demonstrate a narrow preflight before the ordinary native open. This is a
// fixture probe, not the production ownership/lifecycle implementation.
async function openExistingFixture(file:string) {
  const info=await stat(file);
  if(!info.isFile()) throw Error("not an existing native store");
  const db=await openNodeSqliteDatabase(file,{mode:"read-only"});
  try {
    const schema=await db.get<{version:number}>("SELECT version FROM durable_schema WHERE singleton=1");
    if(schema?.version!==3) throw Error("incompatible fixture schema");
  } finally {await db.close();}
  return Harness.open(await openNodeSqliteStorage(file),{models:createModels(),registry:createRegistry(),readOnly:true},ctx);
}

test("DSK-041 official reader requires an existing initialized current-schema store",async()=>{
  const root=await mkdtemp(path.join(getTestArtifactDir("durable"),"trajectory-original-preflight-"));
  try {
    const missing=path.join(root,"missing.sqlite");
    await expect(openExistingFixture(missing)).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);

    const uninitialized=path.join(root,"empty.sqlite");
    new DatabaseSync(uninitialized).close();
    const before=await inventory(root);
    await expect(openExistingFixture(uninitialized)).rejects.toThrow();
    expect((await inventory(root))["empty.sqlite"]).toEqual(before["empty.sqlite"]);

    // Deliberate incompatible schema marker, not a claim that this is a
    // genuine migrated historical v2 database.
    const incompatible=path.join(root,"incompatible.sqlite");
    const db=new DatabaseSync(incompatible);
    db.exec("CREATE TABLE durable_schema(singleton INTEGER PRIMARY KEY,version INTEGER NOT NULL); INSERT INTO durable_schema VALUES(1,2)");
    db.close();
    const stale=(await inventory(root))["incompatible.sqlite"];
    await expect(openExistingFixture(incompatible)).rejects.toThrow("incompatible fixture schema");
    expect((await inventory(root))["incompatible.sqlite"]).toEqual(stale);

    // Unguarded official storage open would create a database: preserve the
    // counterexample rather than incorrectly promising it refuses missing paths.
    const unguarded=path.join(root,"unguarded.sqlite");
    const viewer=await Harness.open(await openNodeSqliteStorage(unguarded),{models:createModels(),registry:createRegistry(),readOnly:true},ctx);
    try {
      expect((await viewer.commit(tx=>tx.scanConversations({},10),ctx)).items).toEqual([]);
    } finally {await viewer.close(ctx);}
    expect((await stat(unguarded)).isFile()).toBe(true);
    console.log("DSK-041 guarded original",{missingCreated:false,emptyUnchanged:true,incompatibleUnchanged:true,unguardedCreates:true});
  } finally {await rm(root,{recursive:true,force:true});}
},20000);
