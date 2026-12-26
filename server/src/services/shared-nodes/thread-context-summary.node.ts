import { beforeModelSend } from "@/language-models/request-guard.js";
import { obsoleteEvidence, projectionVersion } from "@/memory/memory-evidence.js";
import type { MemoryService } from "@/memory/memory.service.js";
import { createAppError } from "@/utils/errors.js";
import { nowIso } from "@/utils/time.js";
import type { MessageResponse } from "@/services/thread.service.js";
import { ConversationTrimmer } from "@/services/conversation-trimmer.js";
import { utilityModel } from "@/language-models/utility-model.js";

interface SummaryTarget {
  threadId: string;
  knowledgeBaseId: string | null;
  current(): boolean;
}

export interface ThreadContextSummaryResult {
  canPublish(): boolean;
  contextSummary: string;
  contextSummaryUpdatedAt: string;
}

const MAX_SUMMARY_MESSAGES = 24;
const MAX_PART_TEXT_LENGTH = 1200;

const describeMessage = (message: MessageResponse) => {
  const textParts = message.parts
    .filter(
      (part): part is Extract<MessageResponse["parts"][number], { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text.trim())
    .filter(Boolean);

  if (textParts.length > 0) {
    return textParts.join("\n");
  }

  return message.parts
    .map((part) => {
      if (part.type === "image") {
        return part.filename?.trim() ? `[图片: ${part.filename.trim()}]` : "[图片]";
      }

      if (part.type === "file") {
        return `[文件: ${part.filename.trim()}]`;
      }

      return "";
    })
    .filter(Boolean)
    .join("\n");
};

const unsafeSummary = () =>
  createAppError({
    statusCode: 409,
    code: "SUMMARY_SOURCE_UNAVAILABLE",
    message: "无法核对当前对话的摘要来源，已停止重建。原聊天保留。",
  });

function privateProjection(memoryService: MemoryService, userId: number) {
  try {
    if (!memoryService.accessState(userId).enabled) throw unsafeSummary();
    const view = memoryService.projectionState(userId);
    if (view.enabled) return view;
  } catch {
    // Storage diagnostics may include private content. Never forward them to a channel.
  }
  throw unsafeSummary();
}

export const createThreadContextSummaryPrompt = (contextSummary: string) =>
  `以下是当前对话线程的上下文摘要。你必须把它当作本轮对话的隐式背景，但不要直接复述，也不要提到“根据摘要”或“根据系统提示”。\n\n线程摘要：\n${contextSummary}`;

export const threadContextSummaryNode = {
  createRequestContextMessage(contextSummary: string) {
    const normalized = contextSummary.trim();
    if (!normalized) {
      return null;
    }

    return {
      role: "system" as const,
      content: createThreadContextSummaryPrompt(normalized),
    };
  },

  async generate(
    userId: number,
    messages: MessageResponse[],
    target: SummaryTarget,
  ): Promise<ThreadContextSummaryResult | null> {
    // Bindings also import the thread service. Resolve them only during actual compression.
    const { privateMemoryAudience } = await import("@/integrations/pi-channel/bindings.js");
    const audience = () =>
      target.knowledgeBaseId
        ? "knowledge-base"
        : privateMemoryAudience(userId, target.threadId);
    const mode = audience();
    if (
      mode === "unknown" ||
      messages.some((message) => message.threadId !== target.threadId)
    ) {
      throw unsafeSummary();
    }
    const sameThread = () => target.current() && audience() === mode;
    const privateStore =
      mode === "desktop" || mode === "owner"
        ? (await import("@/memory/runtime.js")).memoryService
        : null;
    if (!sameThread()) return null;
    const view = privateStore && privateProjection(privateStore, userId);
    const stamp = view && projectionVersion(view);
    const current = () =>
      sameThread() &&
      (!privateStore || projectionVersion(privateProjection(privateStore, userId)) === stamp);
    const history = messages
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ id: m.id, role: m.role, content: describeMessage(m) }));
    const blocked = view && obsoleteEvidence(target.threadId, view.excluded, history);
    const transcript = ConversationTrimmer.take(history, MAX_SUMMARY_MESSAGES, "tail")
      .filter((m) => m.content && !blocked?.omit(m))
      .map(
        (m) =>
          `${m.role === "user" ? "用户" : "助手"}: ${ConversationTrimmer.trimText(m.content, MAX_PART_TEXT_LENGTH, { ellipsis: false })}`,
      )
      .join("\n\n");
    if (!transcript) {
      return { contextSummary: "", contextSummaryUpdatedAt: nowIso(), canPublish: current };
    }

    const contextSummary = (
      await utilityModel
        .generateText(
          userId,
          [
            {
              role: "system",
              content:
                "你是一个对话上下文摘要节点。你的任务是把线程内已经发生的对话压缩成后续轮次可复用的隐式上下文。\n" +
                "输出要求：\n" +
                "1. 只保留后续对话真正需要的事实、约束、偏好、未完成事项和当前阶段结论。\n" +
                "2. 不要逐轮复述，不要加寒暄，不要写'用户说'、'助手说'这种流水账。\n" +
                "3. 不要虚构未发生的信息。\n" +
                "4. 用简洁中文输出，控制在 6 行以内。\n" +
                "5. 允许使用短标题或短条目，但不要输出 Markdown 代码块。",
            },
            {
              role: "user",
              content: `请为下面这段对话生成可复用的线程上下文摘要：\n\n${transcript}`,
            },
          ],
          {
            maxTokens: 4096,
            [beforeModelSend]: () => {
              if (!current()) throw unsafeSummary();
            },
          },
        )
        .catch((error) => {
          // A provider SDK can translate a rejected fetch into a generic stream failure.
          if (!current()) throw unsafeSummary();
          throw error;
        })
    ).trim();

    return {
      contextSummary,
      canPublish: () => current() && !blocked?.contains(contextSummary),
      contextSummaryUpdatedAt: nowIso(),
    };
  },
};
