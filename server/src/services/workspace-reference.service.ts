import fs from "node:fs/promises";
import path from "node:path";
import { parseWorkspaceReference, workspaceRelativePath } from "@ui-chat-mira/core";
import { agentRunRepository } from "@/db/repositories/agent-run.repository.js";
import { threadService } from "@/services/thread.service.js";
import { badRequest, forbidden, notFound } from "@/utils/route-errors.js";

export function ownedWorkspaceReference(input: {
  userId: number; threadId: string; messageId: string; href: string;
}) {
  const relativePath = parseWorkspaceReference(input.href);
  if (relativePath === null) throw badRequest("Invalid workspace reference");
  const message = threadService.getMessageById(input.messageId, input.userId);
  if (!message || message.threadId !== input.threadId || message.role !== "assistant")
    throw notFound("Workspace reference message not found");
  const run = agentRunRepository.findRunByAssistantMessage(input.threadId, input.userId, input.messageId);
  const root = run?.runtimeInput?.workspaceRoot;
  if (!run?.runtimeInput?.durableCandidate || !root || !path.isAbsolute(root))
    throw notFound("Workspace reference has no owned native run");
  // The renderer recognizes Markdown AST links; the persisted native text
  // supplies the explicit reference, never a renderer-selected root.
  if (!message.parts.some(part => part.type === "text" && part.id &&
      Array.from(part.text.matchAll(/\]\((?:<(#[^>\s]+)>|(#[^()\s]+))\)/gu))
        .some(match => parseWorkspaceReference(match[1] ?? match[2]) === relativePath)))
    throw notFound("Workspace reference has not been committed");
  return { root, relativePath, runId: run.id };
}

export function translateWorkspaceError(error: unknown): never {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") throw notFound("Workspace reference no longer exists");
  if (code === "EACCES" || code === "EPERM" || code === "ELOOP") throw forbidden("Workspace reference is not accessible");
  throw error;
}

/** Shared read-only path boundary for references and file workbench. */
export async function resolveWorkspaceResource(root: string, relativePath: string) {
  if (!path.isAbsolute(root) || workspaceRelativePath(relativePath) !== relativePath)
    throw badRequest("Invalid workspace resource path");
  try {
    const rootStat = await fs.lstat(root);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw forbidden("Workspace root is not a regular directory");
    const realRoot = await fs.realpath(root);
    let current = realRoot;
    for (const segment of relativePath === "." ? [] : relativePath.split("/")) {
      current = path.join(current, segment);
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw forbidden("Workspace reference cannot traverse symbolic links");
    }
    const real = await fs.realpath(current);
    const remainder = path.relative(realRoot, real);
    if (remainder === ".." || remainder.startsWith(".." + path.sep) || path.isAbsolute(remainder))
      throw forbidden("Workspace reference escapes its original root");
    const stat = await fs.stat(real);
    if (!stat.isFile() && !stat.isDirectory()) throw badRequest("Workspace reference is not a regular file or directory");
    return { realRoot, real, rootStat, stat };
  } catch (error) { return translateWorkspaceError(error); }
}
