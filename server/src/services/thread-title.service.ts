import { threadService } from "@/services/thread.service.js";
import { providerProxyService } from "@/services/provider-proxy.service/index.js";
import { getNormalizedMessageText, type NormalizedChatMessage } from "@/services/provider-proxy.message-protocol.js";

const THINK_TAG_REGEX = /<think\b[^>]*>[\s\S]*?<\/think\s*>/gi;

const cleanGeneratedTitle = (title: string) =>
  title
    .replace(THINK_TAG_REGEX, "")
    .trim()
    .replace(/^["'""''"]+|["'""''"]+$/g, "")
    .slice(0, 50);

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
  ) => Promise<string>;
}) => {
  const prompt =
    "请根据以下首条用户消息生成一个简短的中文标题（不超过20个字符），只返回标题本身，不要解释。\n\n" +
    `用户：${question}`;

  const title = await generateText([{ role: "user", content: prompt }]);

  return cleanGeneratedTitle(title) || "新对话";
};

export const getLatestUserTitleSeed = (message: NormalizedChatMessage | undefined) =>
  describeMessageForTitle(message);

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

export function generateThreadTitleForTurn(input: {
  threadId: string;
  userId: number;
  userMessageId: string;
  question: string;
}): Promise<void> {
  const { threadId, userId, userMessageId, question } = input;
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
      if (!question.trim() || !needsTitle()) return;
      let title: string;
      try {
        title = await generateThreadTitleFromQuestion({
          question,
          generateText: messages => providerProxyService.generateTextForRole(
            "llm", messages, undefined, AbortSignal.timeout(TITLE_REQUEST_TIMEOUT_MS),
          ),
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
