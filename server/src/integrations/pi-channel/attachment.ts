import fs from "node:fs/promises";
import path from "node:path";
import type { Attachment } from "@ui-chat-mira/pi-channel";
import { attachmentStorageService, MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service.js";
import { AGENT_ATTACHMENT_STAGING_ROOT, materializeAgentTaskFileAttachments } from "@/services/chat-file-context.service.js";
import { ensureConversationRoot, type Binding } from "./bindings.js";
import { badRequest } from "@/utils/route-errors.js";

// Durable accepts text and images, not document parts. Stage the original via
// the existing chat attachment service and include only a workspace-relative reference.
export async function stageFile(
  owner: number, binding: Binding, file: Attachment, current: () => boolean,
) {
  const root = ensureConversationRoot(owner, binding.threadId, binding);
  if (!root || file.bytes.length > MAX_CHAT_ATTACHMENT_BYTES) throw badRequest("Attachment unavailable");
  let dir = root;
  for (const segment of ["", ...AGENT_ATTACHMENT_STAGING_ROOT]) {
    dir = path.join(dir, segment);
    try {
      if (!(await fs.lstat(dir)).isDirectory()) throw badRequest("Unsafe attachment directory");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      break;
    }
  }
  if (!current()) throw badRequest("Channel binding changed");
  const saved = await attachmentStorageService.save({
    buffer: Buffer.from(file.bytes), mimeType: file.mediaType, originalName: file.name,
  });
  try {
    if (!current()) throw badRequest("Channel binding changed");
    const [staged] = await materializeAgentTaskFileAttachments({
      workspaceRoot: root,
      messages: [{ role: "user", content: "", parts: [{
        type: "file", fileId: saved.id, filename: file.name, mimeType: saved.contentType, data: saved.url,
      }] }],
    });
    if (!staged) throw badRequest("Unable to stage attachment");
    return {
      reference: (binding.channel === "wecom" ? "[企微附件] " : binding.channel === "feishu" ? "[飞书附件] " : binding.channel === "qq" ? "[QQ附件] " : "[微信附件] ") + JSON.stringify({ name: staged.filename, relativePath: staged.relativePath }),
      async discard() {
        await fs.rm(staged.absolutePath, { force: true });
        await fs.rmdir(path.dirname(staged.absolutePath));
      },
    };
  } finally {
    await attachmentStorageService.remove(saved.fileName);
  }
}
