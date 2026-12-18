import type {
  ChatMessage,
  ChatSendLifecyclePolicy,
  ChatThread,
} from "@/shared/uchat/core";
import {
  attachChatMedia,
  getThreadById,
  updateChatMessageMetadata,
} from "@/shared/api/thread";
import {
  createGptSovitsSynthesis,
  createTtsSynthesis,
  getGptSovitsReferenceAudioId,
  type TtsProviderId,
} from "@/shared/api/tts";
import { getMicroAppCapabilities } from "@/shared/api/microAppCapabilities";

const notifyChatMediaUpdated = (threadId: string, messageId: string) => {
  globalThis.window?.dispatchEvent(new CustomEvent("uichat:chat-media-updated", {
    detail: { threadId, messageId },
  }));
};

const assistantText = (message: ChatMessage) =>
  message.parts
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();

const runTts = async (thread: ChatThread, message: ChatMessage, providerId: TtsProviderId) => {
  const text = assistantText(message);
  if (!text) return;
  const response = providerId === "gpt_sovits"
    ? await createGptSovitsSynthesis({
        text,
        refAudioId: await resolveGptReferenceAudioId(),
      })
    : await createTtsSynthesis({ providerId, text });
  const job = response.job;
  if (job.status !== "succeeded" || !job.outputPath || !job.mimeType) {
    throw new Error("TTS did not produce a completed audio artifact.");
  }
  await attachChatMedia(thread.id, {
    messageId: message.id,
    taskId: job.id,
    mediaType: "audio",
    absolutePath: job.outputPath,
    mimeType: job.mimeType,
  });
};

const resolveGptReferenceAudioId = async () =>
  (await getGptSovitsReferenceAudioId()).refAudioId;

export const synthesizeChatMessageTts = async (thread: ChatThread, message: ChatMessage) => {
  await persistTtsStatus({
    threadId: thread.id,
    messageId: message.id,
    status: "running",
  });
  notifyChatMediaUpdated(thread.id, message.id);
  try {
    const capabilities = await getMicroAppCapabilities();
    const tts = capabilities.find(item => item.capabilityCode === "tts" && item.enabled);
    if (!tts) throw new Error("TTS capability is not configured.");
    await runTts(thread, message, tts.providerId);
  } catch (error) {
    const failure = error instanceof Error ? error : new Error("TTS synthesis failed.");
    await persistTtsStatus({
      threadId: thread.id,
      messageId: message.id,
      status: "failed",
      errorMessage: failure.message,
    });
    throw failure;
  }
};

const persistTtsStatus = async ({
  threadId,
  messageId,
  status,
  errorMessage,
}: {
  threadId: string;
  messageId: string;
  status: "running" | "failed";
  errorMessage?: string;
}) => {
  let latestMessage: Awaited<ReturnType<typeof getThreadById>>["messages"][number] | undefined;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const latestThread = await getThreadById(threadId);
    latestMessage = latestThread.messages.find((item) => item.id === messageId);
    if (latestMessage) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!latestMessage) {
    throw new Error("Assistant message was not persisted before media metadata update.");
  }
  const latestMedia = latestMessage?.metadata?.media;
  const media = latestMedia && typeof latestMedia === "object" && !Array.isArray(latestMedia)
    ? { ...(latestMedia as Record<string, unknown>) }
    : {};
  await updateChatMessageMetadata(threadId, messageId, {
    ...(latestMessage?.metadata ?? {}),
    media: {
      ...media,
      tts: {
        status,
        ...(errorMessage ? { errorMessage } : {}),
      },
    },
  });
};

export const createChatMediaLifecyclePolicy = (
  base: ChatSendLifecyclePolicy = {},
): ChatSendLifecyclePolicy => ({
  ...base,
  async afterSendSuccess(input) {
    await base.afterSendSuccess?.(input);
    if (input.thread.metadata?.ttsEnabled !== true) return;
    void synthesizeChatMessageTts(input.thread, input.assistantMessage)
      .catch(error => console.error("[chat-media] TTS failed", error))
      .finally(() => notifyChatMediaUpdated(input.thread.id, input.assistantMessage.id));
  },
});
