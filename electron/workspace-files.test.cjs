const assert=require("node:assert/strict");
const test=require("node:test");
const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {attachWorkspaceFileIpc,WORKSPACE_FILE_ACTION_CHANNEL,verifyNativeTarget}=require("./workspace-files.cjs");

async function fixture(t){
  const base=path.join(__dirname,"..",".test-artifact");
  await fs.mkdir(base,{recursive:true});
  const root=await fs.mkdtemp(path.join(base,"workspace-native-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const sourceRoot=path.join(root,"source"),destRoot=path.join(root,"dest");
  await fs.mkdir(sourceRoot);await fs.mkdir(destRoot);
  const file=path.join(sourceRoot,"鹈鹕 图.svg");
  const bytes=crypto.randomBytes(131072);
  await fs.writeFile(file,bytes);
  const target={source:{threadId:"thread",reference:{messageId:"message",href:"#mira-workspace/file.svg"}},scopeKey:"a".repeat(64),relativePath:"鹈鹕 图.svg"};
  const descriptor=async()=>{
    const stat=await fs.stat(file, { bigint: true });
    return {root:await fs.realpath(sourceRoot),absolutePath:await fs.realpath(file),kind:"file",scopeKey:target.scopeKey,dev:String(stat.dev),ino:String(stat.ino)};
  };
  const sender={mainFrame:{}};
  const window={webContents:sender,isDestroyed:()=>false};
  let handler;
  let picked=path.join(destRoot,"copy.svg"),replace=false,serverStatus=200,beforeResolve;
  const calls=[];
  attachWorkspaceFileIpc({
    ipcMain:{handle:(channel,fn)=>{assert.equal(channel,WORKSPACE_FILE_ACTION_CHANNEL);handler=fn}},
    getMainWindow:()=>window,getBackendUrl:()=>"http://127.0.0.1:1",
    net:{fetch:async(url,options)=>{
      calls.push(["resolve",new URL(url).searchParams.get("relativePath")]);
      assert.equal(new URL(url).pathname,"/threads/thread/workspace-files/native-target");
      assert.equal(options.redirect,"error");
      if(beforeResolve)await beforeResolve();
      return {ok:serverStatus===200,json:async()=>({success:true,data:await descriptor()})};
    }},
    shell:{showItemInFolder:p=>calls.push(["reveal",p]),openPath:async p=>{calls.push(["open",p]);return ""}},
    dialog:{showSaveDialog:async()=>{calls.push(["dialog"]);return picked?{filePath:picked,canceled:false}:{canceled:true}},
      showMessageBox:async()=>{calls.push(["confirm"]);return {response:replace?1:0}}},
    clipboard:{writeText:p=>calls.push(["copy",p])},
  });
  const invoke=(action,resource=target,event={sender,senderFrame:sender.mainFrame})=>handler(event,resource,action,"local-test-token-0123456789");
  return {root,file,bytes,sourceRoot,destRoot,target,descriptor,calls,invoke,
    setPicked:p=>picked=p,setReplace:p=>replace=p,setStatus:s=>serverStatus=s,setBeforeResolve:f=>beforeResolve=f};
}

test("native actions re-resolve owned identity and use OS-selected destination without changing bytes",async t=>{
  const f=await fixture(t);
  assert.equal(await f.invoke("reveal"),"done");
  assert.equal(await f.invoke("open"),"done");
  assert.equal(await f.invoke("copyPath"),"done");
  assert.equal(await f.invoke("saveAs"),"done");
  assert.deepEqual(await fs.readFile(path.join(f.destRoot,"copy.svg")),f.bytes);
  assert.deepEqual(f.calls.map(c=>c[0]),["resolve","reveal","resolve","open","resolve","copy","resolve","dialog","resolve"]);
  f.setPicked(null);
  assert.equal(await f.invoke("saveAs"),"cancelled");
});

test("replacement needs explicit confirmation, rejects source and symlink destination, denies stale authority",async t=>{
  const f=await fixture(t);
  const dest=path.join(f.destRoot,"copy.svg");
  await fs.writeFile(dest,"old");
  assert.equal(await f.invoke("saveAs"),"cancelled");
  assert.equal(await fs.readFile(dest,"utf8"),"old");
  f.setReplace(true);
  assert.equal(await f.invoke("saveAs"),"done");
  assert.deepEqual(await fs.readFile(dest),f.bytes);
  f.setPicked(f.file);
  await assert.rejects(f.invoke("saveAs"),/different regular destination/);
  const alias=path.join(f.destRoot,"alias.svg");
  await fs.symlink(f.file,alias);
  f.setPicked(alias);
  await assert.rejects(f.invoke("saveAs"),/different regular destination/);
  assert.deepEqual(await fs.readFile(f.file),f.bytes);
  f.setStatus(403);
  await assert.rejects(f.invoke("reveal"),/no longer available/);
  await assert.rejects(f.invoke("open",f.target,{sender:{},senderFrame:{}}),/main frame/);
  await assert.rejects(f.invoke("invalid"),/Invalid workspace file action/);
});

test("native target refuses paths escaping the authorized root or changed inode",async t=>{
  const f=await fixture(t);
  const valid=await f.descriptor();
  const verified = await verifyNativeTarget(valid,f.target);
  assert.equal(verified.stat.ino,BigInt(valid.ino));
  assert.equal(verified.stat.dev,BigInt(valid.dev));
  await assert.rejects(verifyNativeTarget({...valid,absolutePath:path.join(f.destRoot,"anything")},f.target),/Invalid authorized/);
  await assert.rejects(verifyNativeTarget({...valid,ino:"0"},f.target),/changed/);
});
