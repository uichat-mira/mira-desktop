import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';
const mode=process.argv[2]??'parent';
const artifactRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../../.test-artifact/atlas');
mkdirSync(artifactRoot,{recursive:true});
const dir=mode==='parent'?mkdtempSync(path.join(artifactRoot,'pi-native-probe-')):process.env.ATLAS_PROBE_DIR;
assert.ok(dir?.startsWith(artifactRoot+path.sep));
const req=createRequire(process.env.PI_PROBE_PACKAGE_JSON);
const load=async n=>import(pathToFileURL(req.resolve(n)).href);
const {Harness,createRegistry,defineTask,defineExtension,defineDoc}=await load('@earendil-works/pi-durable');
const {openNodeSqliteStorage}=await load('@earendil-works/pi-durable/storage/sqlite/node');
const {createModels}=await import(pathToFileURL(path.join(path.dirname(process.env.PI_PROBE_PACKAGE_JSON),'node_modules/pi-ai-durable/dist/index.js')).href);
const {BACKGROUND_CONTEXT:ctx}=await import(pathToFileURL(path.join(path.dirname(process.env.PI_PROBE_PACKAGE_JSON),'node_modules/@earendil-works/chord',"./dist/context/index.js")).href);
const file=path.join(dir,'probe.sqlite');
if(mode==='parent'){
 const child=(m)=>spawnSync(process.execPath,[fileURLToPath(import.meta.url),m],{env:{...process.env,ATLAS_PROBE_DIR:dir},encoding:'utf8',timeout:10000});
 for(const m of ['seed','admit-crash','crash','resume','cancel','fail']){
  const r=child(m);console.log(m,JSON.stringify({status:r.status,signal:r.signal,stdout:r.stdout,stderr:r.stderr?.slice(-1000),error:r.error?.message}));
  assert.equal(r.status,m==='crash'?73:m==='admit-crash'?74:0);
 }
 const db=new DatabaseSync(file);
 console.log('effect rows',db.prepare('SELECT * FROM effects').all());
 assert.equal(db.prepare('SELECT count(*) n FROM effects').get().n,1);
 console.log('integrity',db.prepare('PRAGMA integrity_check').get());
 db.close();process.exit(0);
}
const db=new DatabaseSync(file);
db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY, task_id TEXT); CREATE TABLE IF NOT EXISTS effects(id TEXT PRIMARY KEY,value TEXT);');
const lock=new DatabaseSync(file+'.driver-lock');
lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
const contender=spawnSync(process.execPath,['--input-type=module','-e',`import {DatabaseSync} from "node:sqlite";const d=new DatabaseSync(process.argv[1]);try{d.exec("PRAGMA busy_timeout=0; BEGIN IMMEDIATE");process.exit(1)}catch(e){process.exit(e.code==='ERR_SQLITE_ERROR'?0:2)}`,file+'.driver-lock'],{encoding:'utf8',timeout:5000});
assert.equal(contender.status,0,'another process must not obtain the driver lock');
const mapping=defineDoc({kind:'atlas.probe.admission',version:1,scope:'conversation',history:'latest',fork:'initial',initial:()=>({ids:{}}),checkpointWhen:()=>true});
const task=defineTask({name:'atlas.probe.index',version:1,initial:()=>({phase:'publish'}),phases:{
 publish:async(t,r,c)=>{
   if(t.input.kind==='failure'){await r.commit(()=>({status:'terminal',outcome:{status:'failed',error:{message:'synthetic'}}}),c);return}
   if(t.input.kind==='cancel'){await r.sleepUntil(Date.now()+60000,{phase:'publish'},c);return}
   db.exec('BEGIN IMMEDIATE');
   db.prepare('INSERT OR IGNORE INTO effects(id,value) VALUES (?,?)').run(t.input.id,'published');
   db.exec('COMMIT');
   if(mode==='crash'){console.log('simulated crash after business transaction before native checkpoint');process.exit(73)}
   await r.commit(()=>({status:'terminal',outcome:{status:'completed',result:{id:t.input.id}}}),c);
 }
},abort:async(t,r,c)=>r.commit(()=>({status:'terminal',outcome:{status:'aborted'}}),c)});
const registry=createRegistry();registry.install(defineExtension({name:'atlas.probe',tasks:[task]}));
const storage=await openNodeSqliteStorage(file,{prefix:'pi_'});
const h=await Harness.open(storage,{models:createModels(),registry},ctx);
try{
 const root=await h.root(ctx);
 const add=async(id,kind)=>root.commit(async tx=>{
   const d=await tx.doc(mapping,root.id);
   if(d.ids[id]!==undefined)return d.ids[id];
   const taskId=await tx.createTask(task,{id,kind},{ownership:{kind:'conversation'}});
   d.ids[id]=taskId;
   return taskId;
 },ctx);
 if(mode==='seed'){db.prepare('INSERT INTO intents(id) VALUES (?)').run('work-1');console.log('business intent committed, no task created')}
 if(mode==='admit-crash'){const id=await add('work-1','normal');console.log('native atomic admission',id);process.exit(74)}
 if(mode==='crash'){const id=await add('work-1','normal');const again=await add('work-1','normal');assert.equal(id,again);console.log('native admission replay',id);db.prepare('UPDATE intents SET task_id=? WHERE id=?').run(id,'work-1'); console.log('task',id);await h.waitForTask(id,ctx);}
 if(mode==='resume'){const row=db.prepare('SELECT task_id FROM intents WHERE id=?').get('work-1');h.resume();let o=await h.waitForTask(row.task_id,ctx);console.log('initial wait state',o.state.status);for(let i=0;o.state.status!=='terminal'&&i<100;i++){await new Promise(r=>setTimeout(r,20));o=await h.getTask(row.task_id,ctx)}console.log('settled',JSON.stringify(o));assert.equal(o.state.status,'terminal');assert.equal(o.state.outcome.status,'completed');}
 if(mode==='cancel'){const id=await add('cancel-1','cancel');await h.abortTask(id,ctx);const o=await h.waitForTask(id,ctx);console.log('cancel',JSON.stringify(o));assert.equal(o.state.outcome.status,'aborted')}
 if(mode==='fail'){const id=await add('fail-1','failure');const o=await h.waitForTask(id,ctx);console.log('fail',JSON.stringify(o));assert.equal(o.state.outcome.status,'failed')}
 const usage=await h.usage(ctx); console.log('usage',JSON.stringify(usage));
}finally{await h.close(ctx);lock.close();db.close()}
