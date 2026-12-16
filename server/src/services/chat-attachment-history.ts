import type { NormalizedChatMessage } from "./provider-proxy.message-protocol.js";

export const trimHistoricalAttachmentsForProvider = (
  messages: NormalizedChatMessage[],
): NormalizedChatMessage[] => {
  const latestUserIndex = [...messages]
    .map((message, index) => ({ message, index }))
    .reverse()
    .find((entry) => entry.message.role === "user")?.index;

  if (latestUserIndex === undefined) {
    return messages;
  }

  return messages.flatMap((message, index) => {
    if (index === latestUserIndex) {
      return [message];
    }

    if (!message.parts?.some((part) => part.type !== "text")) {
      return [message];
    }

    const textOnlyMessage = {
      ...message,
      parts: message.parts.filter((part) => part.type === "text"),
    };

    const hasTextPart = textOnlyMessage.parts.some(
      (part) => part.type === "text" && part.text.trim(),
    );

    return hasTextPart || textOnlyMessage.content.trim()
      ? [textOnlyMessage]
      : [];
  });
};
