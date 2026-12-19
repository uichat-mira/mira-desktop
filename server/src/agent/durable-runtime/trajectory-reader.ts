import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Harness, createRegistry } from "@earendil-works/pi-durable";
import { SqliteStorage, CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import { NodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "pi-ai-durable";
import { durableStoreFilename, type DurableCandidateOwner } from "./session";

/** Official native storage and Harness on an existing file. URI mode=rw
 * deliberately omits CREATE; preflight and SDK initialization use one connection.
 * No driver mutex, recovery, model registration or SQL decoding of business data. */
export async function openTrajectoryReader(storageRoot:string, owner:DurableCandidateOwner) {
  if(!path.isAbsolute(storageRoot)||!Number.isSafeInteger(owner.userId)||owner.userId<=0||!owner.runId)
    throw Error("Invalid trajectory owner");
  const root=realpathSync(storageRoot);
  const file=path.join(root,durableStoreFilename(owner));
  const original=lstatSync(file);
  if(!original.isFile()||original.isSymbolicLink())throw Error("Not an existing native store");
  const url=pathToFileURL(file);
  url.searchParams.set("mode","rw");
  const raw=new DatabaseSync(url.href,{timeout:100});
  let db:NodeSqliteDatabase|undefined;
  let storage:Awaited<ReturnType<typeof SqliteStorage.open>>|undefined;
  try {
    const current=lstatSync(file);
    if(!current.isFile()||current.isSymbolicLink()||current.dev!==original.dev||current.ino!==original.ino)
      throw Error("Native store changed");
    // The SDK's normal initializer can migrate, so validate the schema before
    // handing it the already-open connection. Metadata is not a trajectory source.
    const schema=raw.prepare("SELECT version FROM durable_schema WHERE singleton=1").get();
    if(schema?.version!==CURRENT_SQLITE_SCHEMA_VERSION)throw Error("Incompatible native store schema");
    if(!raw.prepare("SELECT next_id,next_seq FROM durable_metadata WHERE singleton=1").get())
      throw Error("Uninitialized native store");
    db=new NodeSqliteDatabase(raw);
    storage=await SqliteStorage.open(db);
    const harness=await Harness.open(storage,{models:createModels(),registry:createRegistry(),readOnly:true},context);
    return {harness,context,close:()=>harness.close(context)};
  } catch(error) {
    if(storage)await storage.close(context);
    else if(db)await db.close();
    else raw.close();
    throw error;
  }
}
