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

export const generateThreadTitleFromMessages = async ({
  question,
  answer,
  generateText,
}: {
  question: string;
  answer: string;
  generateText: (
    messages: Array<{
      role: "user";
      content: string;
    }>,
  ) => Promise<string>;
}) => {
  const prompt =
    "请根据以下对话内容生成一个简短的中文标题（不超过20个字符），只返回标题本身，不要解释。\n\n" +
    `用户：${question}\n助手：${answer.slice(0, 500)}`;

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

// Application-level title generation is independent of the chat executor.
// Only the configured primary LLM is used; no agentTask/task model fallback.
export async function generateThreadTitleForTurn(input: {
  threadId: string;
  userId: number;
  question: string;
  answer: string;
}): Promise<void> {
  const { threadId, userId, question, answer } = input;
  const needsTitle = () => {
    const thread = threadService.getThreadSummaryById(threadId, userId);
    return Boolean(thread && shouldGenerateTitle(thread.title));
  };
  try {
    if (!question.trim() || !answer.trim() || !needsTitle()) return;
    let title: string;
    try {
      title = await generateThreadTitleFromMessages({
        question,
        answer,
        generateText: (messages) => providerProxyService.generateTextForRole(
          "llm", messages, undefined, AbortSignal.timeout(TITLE_REQUEST_TIMEOUT_MS),
        ),
      });
      if (shouldGenerateTitle(title)) title = getFallbackThreadTitle(question);
    } catch (error) {
      // Preserve the existing deterministic user-text title on model failure.
      console.warn("[thread-title] LLM title generation failed", { threadId, error });
      title = getFallbackThreadTitle(question);
    }
    // The model request yields; never overwrite a title set in the meantime.
    if (!shouldGenerateTitle(title) && needsTitle()) {
      threadService.updateThread(threadId, userId, { title });
    }
  } catch (error) {
    // Title generation must not invalidate an already committed answer.
    console.warn("[thread-title] title update failed", { threadId, error });
  }
}
