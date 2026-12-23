import { threadService } from "@/services/thread.service.js";
import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol.js";
import {
  getNormalizedMessageText,
  hasNormalizedMessageParts,
} from "@/services/provider-proxy.message-protocol.js";

interface PersistVisibleUserMessageInput {
  threadId: string;
  userId: number;
  userMessageId: string;
  messages: NormalizedChatMessage[];
}

export const persistVisibleUserMessage = ({
  threadId,
  userId,
  userMessageId,
  messages,
}: PersistVisibleUserMessageInput): void => {
  const latest = messages.at(-1);
  if (latest?.role !== "user" || !hasNormalizedMessageParts(latest)) {
    throw new Error("Latest user message is missing");
  }

  const parentId = messages.at(-2)?.id ?? null;
  threadService.createMessage(threadId, userId, {
    id: userMessageId,
    parentId,
    role: "user",
    content: getNormalizedMessageText(latest),
    parts: latest.parts,
    metadata: { lineage: { parentId } },
  });
};
