import fs from "node:fs/promises";
import path from "node:path";
import { parseWorkspaceReference, type WorkspaceReference } from "@ui-chat-mira/core";
import { agentRunRepository } from "@/db/repositories/agent-run.repository.js";
import { threadService } from "@/services/thread.service.js";
import { badRequest, forbidden, notFound } from "@/utils/route-errors.js";

/** Resolve against the owning native Run, not the thread's current workspace.
 * No registry of artifacts, no file content, no renderer-selected root. */
export async function resolveWorkspaceReference(input: {
  userId: number; threadId: string; messageId: string; href: string;
}): Promise<WorkspaceReference> {
  const relativePath = parseWorkspaceReference(input.href);
  if (relativePath === null) throw badRequest("Invalid workspace reference");
  const message = threadService.getMessageById(input.messageId, input.userId);
  if (!message || message.threadId !== input.threadId || message.role !== "assistant")
    throw notFound("Workspace reference message not found");
  const run = agentRunRepository.findRunByAssistantMessage(input.threadId, input.userId, input.messageId);
  const root = run?.runtimeInput?.workspaceRoot;
  if (!run?.runtimeInput?.durableCandidate || !root || !path.isAbsolute(root))
    throw notFound("Workspace reference has no owned native run");
  // The UI uses the Markdown AST. Here the persisted native text is checked
  // for the explicit destination, after URI decoding; provisional text is not authority.
  // The actual access boundary is the authenticated, frozen Run root.
  if (!message.parts.some(part => part.type === "text" && part.id &&
      Array.from(part.text.matchAll(/\]\((?:<(#[^>\s]+)>|(#[^()\s]+))\)/gu))
        .some(match => parseWorkspaceReference(match[1] ?? match[2]) === relativePath)))
    throw notFound("Workspace reference has not been committed");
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
    return {
      messageId: input.messageId, threadId: input.threadId, href: input.href,
      relativePath, kind: stat.isDirectory() ? "directory" : "file",
      ...(stat.isFile() ? { sizeBytes: stat.size } : {}),
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw notFound("Workspace reference no longer exists");
    if (code === "EACCES" || code === "EPERM" || code === "ELOOP") throw forbidden("Workspace reference is not accessible");
    throw error;
  }
}
