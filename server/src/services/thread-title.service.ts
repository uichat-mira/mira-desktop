import type { InputUnits } from "@/language-models/auxiliary-budget.js";
import { trimEdges } from "@/utils/trim-edges.js";
import { threadService, type MessageResponse } from "@/services/thread.service.js";
import { utilityModel } from "@/language-models/utility-model.js";
import { getNormalizedMessageText, type NormalizedChatMessage, type NormalizedChatMessagePart } from "@/services/provider-proxy.message-protocol.js";

const THINK_TAG_REGEX = /<think\b[^>]*>[\s\S]*?<\/think\s*>/gi;

const cleanGeneratedTitle = (title: string) =>
  trimEdges(title.replace(THINK_TAG_REGEX, "").trim(), "\"'").slice(0, 50);

const trimTitleFallback = (title: string) => cleanGeneratedTitle(title).slice(0, 20);

export const shouldGenerateTitle = (title: string | undefined) => {
  const normalizedTitle = title?.trim();
  return !normalizedTitle || normalizedTitle === "新对话";
};

const describeMessageForTitle = (
  message: NormalizedChatMessage | undefined,
) => {
  const text = getNormalizedMessageText(message) || message?.content.trim();
  if (text) {
    return text;
  }

  const parts = message?.parts ?? [];
  if (parts.length === 0) {
    return "";
  }

  return parts
    .map((part) => {
      if (part.type === "text") {
        return part.text.trim();
      }

      if (part.type === "image") {
        return part.filename?.trim()
          ? `[图片: ${part.filename.trim()}]`
          : "[图片]";
      }

      return part.filename.trim()
        ? `[文件: ${part.filename.trim()}]`
        : "[文件]";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
};

export const generateThreadTitleFromQuestion = async ({
  question,
  generateText,
}: {
  question: string;
  generateText: (
    messages: Array<{
      role: "user";
      content: string;
    }>,
    units: InputUnits,
  ) => Promise<string>;
}) => {
  const prefix =
    "请根据以下首条用户消息生成一个简短的中文标题（不超过20个字符），只返回标题本身，不要解释。\n\n" +
    "用户：";
  const segments = question.split(/(?<=[。！？!?\n])|(?<=\. )/u);
  const title = await generateText([{ role: "user", content: prefix + question }], {
    count: segments.length,
    render: count => prefix + segments.slice(0, count).join(""),
  });

  return cleanGeneratedTitle(title) || "新对话";
};

export const getUserTitleSeed = (message: NormalizedChatMessage | undefined) =>
  describeMessageForTitle(message);

/** Persisted messages may carry internal `data` parts; they are routing
 * metadata, never user wording, so they must not reach the naming prompt. */
const toTitleSeedParts = (
  parts: MessageResponse["parts"],
): NormalizedChatMessagePart[] =>
  parts.flatMap((part): NormalizedChatMessagePart[] => {
    if (part.type === "text") return [{ type: "text", text: part.text }];
    if (part.type === "image") {
      return [{
        type: "image", image: part.image,
        filename: part.filename, fileId: part.fileId, mediaType: part.mediaType,
      }];
    }
    if (part.type === "file") {
      return [{
        type: "file", data: part.data, filename: part.filename,
        fileId: part.fileId, mimeType: part.mimeType,
      }];
    }
    return [];
  });

/** The seed is the persisted first user turn itself, never the tail of whatever
 * transcript admitted the Run: an approval notice, a recovery turn or any other
 * synthetic message must not be able to name a conversation. Reading it from the
 * record that `needsTitle` validates keeps identity and text in one place. */
const readPersistedUserTitleSeed = (threadId: string, userId: number, userMessageId: string) => {
  const message = threadService.getMessageById(userMessageId, userId);
  if (!message || message.threadId !== threadId || message.role !== "user") {
    return "";
  }

  return getUserTitleSeed({
    role: message.role, content: message.content,
    parts: toTitleSeedParts(message.parts),
  });
};

export const getFallbackThreadTitle = (
  seed: string | undefined,
) => {
  const normalizedSeed = seed?.trim();
  if (!normalizedSeed) {
    return "新对话";
  }

  if (/^\[[^\]]+\]$/.test(normalizedSeed)) {
    return cleanGeneratedTitle(normalizedSeed) || "新对话";
  }

  const firstSentence =
    normalizedSeed
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .find(Boolean)
      ?.split(/(?<=[。！？!?]|\. )/)
      .map((segment) => segment.trim())
      .find(Boolean) ?? normalizedSeed;

  return trimTitleFallback(firstSentence) || "新对话";
};

// Bound only this auxiliary title request, not the Agent Run or its budget.
const TITLE_REQUEST_TIMEOUT_MS = 15_000;

// Application metadata, independent of the main Run. A duplicate admission
// for the same first message joins the existing request, never the executor.
const pendingTitles = new Map<string, Promise<void>>();

export function generateFirstTurnTitle(input: {
  threadId: string;
  userId: number;
  userMessageId: string;
}): Promise<void> {
  const { threadId, userId, userMessageId } = input;
  const key = JSON.stringify([userId, threadId]);
  const existing = pendingTitles.get(key);
  if (existing) return existing;

  const needsTitle = () => {
    const thread = threadService.getThreadSummaryById(threadId, userId);
    if (!thread || !shouldGenerateTitle(thread.title)) return false;
    return threadService.getMessages(threadId, userId).find(message => message.role === "user")?.id === userMessageId;
  };

  const request = (async () => {
    try {
      const question = readPersistedUserTitleSeed(threadId, userId, userMessageId);
      if (!question.trim() || !needsTitle()) return;
      let title: string;
      try {
        title = await generateThreadTitleFromQuestion({
          question,
          generateText: (messages, units) => utilityModel.generateText(userId, messages, { task: "title", units, signal: AbortSignal.timeout(TITLE_REQUEST_TIMEOUT_MS) }),
        });
        if (shouldGenerateTitle(title)) title = getFallbackThreadTitle(question);
      } catch (error) {
        // Preserve the existing deterministic user-text title on model failure.
        console.warn("[thread-title] LLM title generation failed", { threadId, error });
        title = getFallbackThreadTitle(question);
      }
      // Never overwrite a title set while the model request was pending, or
      // write into a deleted thread / a conversation with a different first turn.
      if (!shouldGenerateTitle(title) && needsTitle()) {
        threadService.updateThread(threadId, userId, { title });
      }
    } catch (error) {
      console.warn("[thread-title] title update failed", { threadId, error });
    }
  })().finally(() => pendingTitles.delete(key));
  pendingTitles.set(key, request);
  return request;
}
