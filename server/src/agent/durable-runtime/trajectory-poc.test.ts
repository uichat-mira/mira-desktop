import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { Harness, createRegistry, type CommitPublication } from "@earendil-works/pi-durable";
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
