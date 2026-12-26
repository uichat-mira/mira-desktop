import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { WorkspaceFileSource, WorkspaceFileTarget, WorkspaceFileView, WorkspaceFilePreview, WorkspaceFileNode } from "@ui-chat-mira/core";
import { workspaceRelativePath } from "@ui-chat-mira/core";
import { threadService } from "@/services/thread.service.js";
import { threadRepository } from "@/db/repositories/thread.repository.js";
import { ownedWorkspaceReference, resolveWorkspaceResource, translateWorkspaceError } from "./workspace-reference.service.js";
import { badRequest, forbidden, notFound } from "@/utils/route-errors.js";

const MAX_ENTRIES = 1000;
const TEXT_LIMIT = 256 * 1024;
const DOCUMENT_LIMIT = 16 * 1024 * 1024;
const IMAGE_LIMIT = 2 * 1024 * 1024;
const IMAGE_TYPES: Record<string,string> = {
  ".png":"image/png", ".jpg":"image/jpeg", ".jpeg":"image/jpeg",
  ".gif":"image/gif", ".webp":"image/webp", ".svg":"image/svg+xml",
};

type Input = { userId: number; source: WorkspaceFileSource; scopeKey?: string; relativePath?: string };
export function workspaceSelection(input: Input) {
  const {source,userId}=input;
  // Authorization requires ownership, never the source conversation transcript.
  if (!threadRepository.findById(source.threadId,userId)) throw notFound("Workspace thread not found");
  const reference=source.reference
    ? ownedWorkspaceReference({userId,threadId:source.threadId,...source.reference})
    : undefined;
  const root=reference?.root ?? threadService.getEffectiveAgentWorkspaceRoot(source.threadId,userId);
  if (!root) throw notFound("This conversation has no workspace yet");
  return {root,reference};
}

async function resolveTarget(input: Input) {
  const {source,userId}=input;
  const {root,reference}=workspaceSelection(input);
  const initialPath=reference?.relativePath ?? ".";
  const relativePath=input.relativePath ?? initialPath;
  if (!input.scopeKey && relativePath!==initialPath) throw forbidden("Resolve the workspace before selecting another resource");
  const resource=await resolveWorkspaceResource(root,relativePath);
  const scopeKey=createHash("sha256").update(JSON.stringify([userId,source.threadId,reference?.runId??null,resource.realRoot,resource.rootStat.dev,resource.rootStat.ino])).digest("hex");
  if (input.scopeKey && input.scopeKey!==scopeKey) throw forbidden("Workspace changed; reopen the file surface");
  const target:WorkspaceFileTarget={source,scopeKey,relativePath};
  const node:WorkspaceFileNode={relativePath,kind:resource.stat.isDirectory()?"directory":"file",...(resource.stat.isFile()?{sizeBytes:resource.stat.size}:{})};
  return {...resource,target,node};
}

export async function resolveWorkspaceTarget(input: Input) {
  try { return await resolveTarget(input); }
  catch(error) { return translateWorkspaceError(error); }
}

export function workspaceResourceKey(resource: Pick<Awaited<ReturnType<typeof resolveTarget>>, "stat" | "real" | "target">) {
  const { dev, ino, birthtimeMs } = resource.stat;
  return createHash("sha256").update(JSON.stringify([resource.target.scopeKey,resource.real,dev,ino,birthtimeMs])).digest("hex");
}

export async function boundedPreview(resource: Awaited<ReturnType<typeof resolveTarget>>): Promise<WorkspaceFilePreview> {
  const ext = path.extname(resource.real).toLowerCase();
  const mime = IMAGE_TYPES[ext];
  const format = (["docx","xlsx","pptx","pdf"] as const).find(name => ext === "." + name);
  const limit = format ? DOCUMENT_LIMIT : mime ? IMAGE_LIMIT : TEXT_LIMIT;
  if (resource.stat.size>limit) return {kind:"unsupported"};
  // Read a bounded number of bytes from the opened regular file, not an
  // unbounded readFile; no executable HTML is ever sent to a preview iframe.
  const handle=await fs.open(resource.real,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat=await handle.stat();
    if (!stat.isFile() || stat.dev!==resource.stat.dev || stat.ino!==resource.stat.ino) throw forbidden("Workspace file changed; refresh before opening");
    if (stat.size > limit) return {kind:"unsupported"};
    const buffer=Buffer.alloc(stat.size+1);
    let bytesRead=0;
    while(bytesRead<buffer.length){
      const chunk=await handle.read(buffer,bytesRead,buffer.length-bytesRead,bytesRead);
      if(!chunk.bytesRead)break;
      bytesRead+=chunk.bytesRead;
    }
    if (bytesRead!==stat.size || (await handle.stat()).size!==stat.size) return {kind:"unsupported"};
    const bytes=buffer.subarray(0,bytesRead);
    if (format) return {kind:"document",format,base64:bytes.toString("base64")};
    if (mime) return {kind:"image",dataUrl:"data:"+mime+";base64,"+bytes.toString("base64")};
    try {
      const text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
      if (text.includes("\u0000")) return {kind:"unsupported"};
      return {kind:"text",text};
    } catch { return {kind:"unsupported"}; }
  } finally { await handle.close(); }
}

export async function readWorkspaceFileView(input:Input, view:"metadata"|"children"|"preview"):Promise<WorkspaceFileView> {
  try {
    const resource=await resolveTarget(input);
    const result:WorkspaceFileView={target:resource.target,node:resource.node};
    if (view==="children") {
      if (resource.node.kind!=="directory") throw badRequest("Resource is not a directory");
      const entries:WorkspaceFileNode[]=[];
      // Bound listing work even in huge directories; skip links and special
      // files rather than follow them. Ignore rules are not authorization.
      const dir=await fs.opendir(resource.real);
      let scanned=0;
      for await (const entry of dir) {
        if (++scanned>MAX_ENTRIES) {result.truncated=true;break;}
        if (!entry.isDirectory()&&!entry.isFile()) continue;
        const relativePath=resource.target.relativePath==="."?entry.name:resource.target.relativePath+"/"+entry.name;
        if (workspaceRelativePath(relativePath)!==relativePath) continue;
        entries.push({relativePath,kind:entry.isDirectory()?"directory":"file"});
      }
      const after=await resolveTarget({...input,scopeKey:resource.target.scopeKey,relativePath:resource.target.relativePath});
      if(after.stat.dev!==resource.stat.dev||after.stat.ino!==resource.stat.ino)throw forbidden("Workspace directory changed; refresh before opening");
      result.entries=entries.sort((a,b)=>a.kind===b.kind?a.relativePath.localeCompare(b.relativePath):a.kind==="directory"?-1:1);
    } else if (view==="preview" && resource.node.kind==="file") result.preview=await boundedPreview(resource);
    return result;
  } catch(error){return translateWorkspaceError(error);}
}

/** Main obtains a fresh owned native target for every explicit system action.
 * The regular view endpoint never discloses absolute paths. */
export async function resolveWorkspaceNativeTarget(input:Input) {
  if (!input.scopeKey || input.relativePath===undefined) throw badRequest("Workspace target identity required");
  const resource=await resolveTarget(input);
  return {root:resource.realRoot,absolutePath:resource.real,kind:resource.node.kind,
    dev:String(resource.stat.dev),ino:String(resource.stat.ino),scopeKey:resource.target.scopeKey};
}
