const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const { verifyNativeTarget } = require("./workspace-files.cjs");

const validSize = ({cols,rows}) => [cols,rows].every(n => Number.isInteger(n) && n > 0 && n <= 1000);

function attachUserTerminal({ipcMain,getMainWindow,getBackendUrl,getNode,isAppFrame,serverDir,net}) {
  const sessions = new Map();
  function trusted(event) {
    const win = getMainWindow();
    return win && !win.isDestroyed() && event.sender === win.webContents &&
      event.senderFrame && event.senderFrame === win.webContents.mainFrame && isAppFrame(event.senderFrame.url);
  }
  function close(id) {
    const session = sessions.get(id);
    sessions.delete(id);
    if (session?.worker?.connected) session.worker.disconnect();
  }
  ipcMain.handle("user-terminal:open", async (event,id,threadId,token,size) => {
    if (!trusted(event) || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
        sessions.has(id) || typeof threadId !== "string" || !threadId || threadId.length > 128 ||
        typeof token !== "string" || token.length < 20 || token.length > 4096 || !validSize(size))
      throw new Error("Invalid terminal request");
    const session = {};
    sessions.set(id, session);
    const current = () => sessions.get(id) === session;
    try {
      const base = getBackendUrl()+"/threads/"+encodeURIComponent(threadId)+"/workspace-files";
      async function read(url) {
        const response = await net.fetch(url,{headers:{authorization:"Bearer "+token},
          redirect:"error",signal:AbortSignal.timeout(8000)});
        const body = response.ok && await response.json();
        if (!body?.success || !trusted(event) || !current()) throw new Error("Workspace unavailable");
        return body.data;
      }
      const {target} = await read(base);
      if (target.relativePath !== "." || target.source.threadId !== threadId || target.source.reference)
        throw new Error("Invalid workspace");
      const native = await read(base+"/native-target?"+new URLSearchParams({scopeKey:target.scopeKey,relativePath:"."}));
      const root = await verifyNativeTarget(native,target);
      if (!current() || !trusted(event) || root.kind !== "directory" || root.absolutePath !== root.root)
        throw new Error("Invalid workspace root");
      const node = getNode();
      if (!node || !path.isAbsolute(node)) throw new Error("Node unavailable");
      // Read the fixed helper from the shell (possibly app.asar). Resolve
      // native addons from the standalone server, never Electron's ABI.
      const script = fs.readFileSync(path.join(__dirname,"user-terminal-worker.cjs"));
      const env = {...process.env};
      for (const key of Object.keys(env)) if (/^(MIRA_|UI_CHAT_|ELECTRON_|NODE_|VITE_)/i.test(key)) delete env[key];
      const worker = session.worker = spawn(node,["-",root.root,String(size.cols),String(size.rows)],{
        cwd:serverDir, env, windowsHide:true, stdio:["pipe","ignore","ignore","ipc"],
      });
      function emit(payload) {
        if (current() && trusted(event)) event.sender.send("user-terminal:event",id,payload);
      }
      function finish(exitCode) {
        emit({exitCode});
        if (current()) close(id);
      }
      worker.on("message", msg => typeof msg.data === "string" ? emit(msg) : finish(msg.exitCode));
      worker.once("error",()=>finish(-1));
      worker.once("close",()=>finish(-1));
      worker.stdin.on("error",()=>finish(-1));
      worker.stdin.end(script);
    } catch (error) {
      if (current()) close(id);
      throw error;
    }
  });
  ipcMain.on("user-terminal:control",(event,id,msg)=>{
    if (!trusted(event)) return;
    if (msg.type === "close") return close(id);
    const worker = sessions.get(id)?.worker;
    if (!worker?.connected) return;
    if ((msg.type === "input" && typeof msg.data === "string" && msg.data.length <= 65536) ||
        (msg.type === "resize" && validSize(msg)) ||
        (msg.type === "ack" && Number.isSafeInteger(msg.size) && msg.size>0)) worker.send(msg);
  });
  return () => { for (const id of sessions.keys()) close(id); };
}
module.exports = {attachUserTerminal};
