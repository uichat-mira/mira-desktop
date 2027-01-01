const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");

const WORKSPACE_FILE_ACTION_CHANNEL = "desktop-workspace-files:action";
const actions = new Set(["reveal", "open", "saveAs", "copyPath"]);
const inside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

function validateRequest(target, action, token) {
  const source = target?.source;
  if (!actions.has(action) || typeof token !== "string" || token.length < 20 || token.length > 4096 ||
      typeof source?.threadId !== "string" || !source.threadId || source.threadId.length > 128 ||
      !/^[a-f0-9]{64}$/.test(target?.scopeKey ?? "") ||
      typeof target.relativePath !== "string" || !target.relativePath || target.relativePath.length > 8192)
    throw new Error("Invalid workspace file action");
  if (source.reference !== undefined &&
      (typeof source.reference?.messageId !== "string" || !source.reference.messageId || source.reference.messageId.length > 128 ||
       typeof source.reference?.href !== "string" || !source.reference.href || source.reference.href.length > 8192))
    throw new Error("Invalid workspace file source");
}

async function verifyNativeTarget(value, target) {
  if (!value || value.scopeKey !== target.scopeKey || typeof value.root !== "string" ||
      typeof value.absolutePath !== "string" || !path.isAbsolute(value.root) ||
      !path.isAbsolute(value.absolutePath) || !inside(value.root, value.absolutePath) ||
      !["file","directory"].includes(value.kind)) throw new Error("Invalid authorized workspace resource");
  const root = await fs.realpath(value.root);
  if (path.relative(value.root, root) !== "") throw new Error("Workspace root changed");
  const real = await fs.realpath(value.absolutePath);
  if (path.relative(value.absolutePath, real) !== "" || !inside(root, real))
    throw new Error("Workspace file changed");
  const stat = await fs.lstat(real, { bigint: true });
  if (stat.isSymbolicLink() || (value.kind === "file" ? !stat.isFile() : !stat.isDirectory()) ||
      String(stat.dev) !== value.dev || String(stat.ino) !== value.ino) throw new Error("Workspace file changed");
  return { ...value, absolutePath: real, stat };
}

async function destinationStat(destination) {
  try { return await fs.lstat(destination, { bigint: true }); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}
const sameFile = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino;

/** Native destination comes solely from the OS dialog, never the renderer.
 * Stage a complete copy before publishing it; never follow a destination link. */
async function copyWorkspaceFile(resource, destination, confirmOverwrite) {
  if (!path.isAbsolute(destination)) throw new Error("Invalid Save As destination");
  const existing = await destinationStat(destination);
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || sameFile(existing, resource.stat)))
    throw new Error("Choose a different regular destination file");
  if (existing && !(await confirmOverwrite())) return "cancelled";
  const handle = await fs.open(resource.absolutePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  let staging;
  try {
    const actual = await handle.stat({ bigint: true });
    if (!actual.isFile() || !sameFile(actual, resource.stat)) throw new Error("Workspace file changed");
    staging = await fs.mkdtemp(path.join(path.dirname(destination), ".mira-save-"));
    const temporary = path.join(staging, "file");
    const output = await fs.open(temporary, "wx", 0o600);
    try {
      // Use bounded reads from the verified handle. A FileHandle stream with
      // autoClose:false can keep pipeline waiting for close on Node 26.
      const buffer = Buffer.allocUnsafe(256 * 1024);
      for (;;) {
        const {bytesRead} = await handle.read(buffer,0,buffer.length,null);
        if (!bytesRead) break;
        for (let offset=0;offset<bytesRead;) {
          const {bytesWritten}=await output.write(buffer,offset,bytesRead-offset,null);
          if (!bytesWritten) throw new Error("Workspace copy made no progress");
          offset+=bytesWritten;
        }
      }
      await output.sync();
    } finally { await output.close(); }
    const latest = await destinationStat(destination);
    if (existing ? !sameFile(latest, existing) || !latest.isFile() || latest.isSymbolicLink() : latest !== null)
      throw new Error("Destination changed; choose it again");
    if (existing) await fs.rename(temporary, destination);
    else await fs.copyFile(temporary, destination, constants.COPYFILE_EXCL); // create-only, including drives without hard links
    return "done";
  } finally {
    await handle.close();
    if (staging) await fs.rm(staging, {recursive:true,force:true});
  }
}

function attachWorkspaceFileIpc({ipcMain, getMainWindow, getBackendUrl, net, shell, dialog, clipboard}) {
  ipcMain.handle(WORKSPACE_FILE_ACTION_CHANNEL, async (event, target, action, token) => {
    const window = getMainWindow();
    const validSender = () => window && !window.isDestroyed() && getMainWindow() === window &&
      event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame;
    if (!validSender()) throw new Error("Workspace files are only available to Mira's main frame");
    validateRequest(target, action, token);
    const resolve = async () => {
      const {source,scopeKey,relativePath}=target;
      const query = new URLSearchParams({scopeKey,relativePath,...(source.reference ? {messageId:source.reference.messageId,href:source.reference.href} : {})});
      const response = await net.fetch(getBackendUrl() + "/threads/" + encodeURIComponent(source.threadId) +
        "/workspace-files/native-target?" + query, {
        headers:{authorization:"Bearer "+token,accept:"application/json"}, redirect:"error",signal:AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error("Workspace resource is no longer available");
      const body = await response.json();
      if (body?.success !== true || !validSender()) throw new Error("Workspace resource is no longer available");
      return verifyNativeTarget(body.data,target);
    };
    let resource = await resolve();
    if (action === "saveAs") {
      if (resource.kind !== "file") throw new Error("Only files can be saved individually");
      const result = await dialog.showSaveDialog(window,{defaultPath:path.basename(resource.absolutePath)});
      if (result.canceled || !result.filePath) return "cancelled";
      const prior = resource;
      resource = await resolve();
      if (!sameFile(prior.stat,resource.stat)) throw new Error("Workspace file changed; open it again");
      return copyWorkspaceFile(resource,result.filePath,async()=>{
        const confirmation=await dialog.showMessageBox(window,{
          type:"warning", buttons:["Cancel","Replace"], defaultId:0,cancelId:0,
          message:"Replace the existing file?",detail:path.basename(result.filePath),
        });
        if (!validSender()) throw new Error("Workspace window changed");
        if (confirmation.response!==1) return false;
        const latest=await resolve();
        if (!sameFile(latest.stat,resource.stat)) throw new Error("Workspace file changed; open it again");
        return true;
      });
    }
    if (!validSender()) throw new Error("Workspace window changed");
    if (action === "reveal") shell.showItemInFolder(resource.absolutePath);
    else if (action === "copyPath") clipboard.writeText(resource.absolutePath);
    else {
      const error = await shell.openPath(resource.absolutePath);
      if (error) throw new Error(error);
    }
    return "done";
  });
}

module.exports = {WORKSPACE_FILE_ACTION_CHANNEL,attachWorkspaceFileIpc,copyWorkspaceFile,verifyNativeTarget};
