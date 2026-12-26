import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { parseWorkspaceReference } from "@ui-chat-mira/core";
import type { AgentRun } from "@/agent/types";
import { MAX_UPLOAD_FILE_BYTES } from "@/constants/knowledge-base";
import { threadService } from "@/services/thread.service";
import { ownedWorkspaceReference, resolveWorkspaceResource } from "@/services/workspace-reference.service";
import { currentConversationRoot } from "./bindings";

export type FileRef = { messageId: string; href: string; sha256: string };

export class DeliveryError extends Error {}

// A file token names an explicit, committed link and an exact version. There is
// no host path parameter and no search outside the requesting conversation.
export async function inspectFile(run: AgentRun, href: string, ref?: FileRef) {
  const {threadId,userId} = run;
  const relative = parseWorkspaceReference(href);
  if (!relative || relative === ".") throw new DeliveryError("invalid_file_reference");
  const messageId = ref?.messageId ?? threadService.getMessages(threadId,userId).reverse().find(message =>
    message.role === "assistant" && message.parts.some(p => p.type === "text" && p.id &&
      (p.text.includes("]("+href+")") || p.text.includes("](<"+href+">)"))))?.id;
  if (!messageId) throw new DeliveryError("uncommitted_file_reference");
  try {
    const owned = () => ownedWorkspaceReference({userId,threadId,messageId,href});
    const {root,relativePath} = owned();
    if (root !== run.runtimeInput?.workspaceRoot ||
        root !== currentConversationRoot(userId,threadId,run.runtimeInput.channelAccess))
      throw new DeliveryError("workspace_changed");
    const {real,stat} = await resolveWorkspaceResource(root,relativePath);
    if (!stat.isFile() || stat.nlink !== 1) throw new DeliveryError("not_a_regular_file");
    if (stat.size > MAX_UPLOAD_FILE_BYTES) throw new DeliveryError("file_too_large");
    const handle = await fs.open(real,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const actual = await handle.stat();
      if (!actual.isFile() || actual.nlink !== 1 || actual.ino !== stat.ino || actual.dev !== stat.dev || actual.size !== stat.size)
        throw new DeliveryError("file_changed");
      // Discovery needs only the hash. Allocate a complete immutable snapshot
      // for the adapter only when executing the approved send.
      const digest = createHash("sha256");
      const bytes = Buffer.alloc(ref ? actual.size : Math.min(actual.size, 64 * 1024));
      let offset = 0;
      while (offset < actual.size) {
        const pos = ref ? offset : 0;
        const count = Math.min(bytes.length - pos, actual.size - offset);
        const {bytesRead} = await handle.read(bytes, pos, count, offset);
        if (!bytesRead) throw new DeliveryError("file_changed");
        digest.update(bytes.subarray(pos, pos + bytesRead));
        offset += bytesRead;
      }
      const after = await handle.stat();
      if (after.nlink !== 1 || after.size !== actual.size || after.ctimeMs !== actual.ctimeMs || owned().root !== root)
        throw new DeliveryError("file_changed");
      const sha256 = digest.digest("hex");
      if (ref && sha256 !== ref.sha256) throw new DeliveryError("file_changed");
      const attachment = ref ? {name:path.basename(relativePath),mediaType:"application/octet-stream",bytes} : undefined;
      return {file:{messageId,href,sha256}, attachment};
    } finally { await handle.close(); }
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError("file_unavailable");
  }
}
