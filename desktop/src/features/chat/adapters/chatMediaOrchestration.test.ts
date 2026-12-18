import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCapabilities: vi.fn(),
  getReferenceAudioId: vi.fn(),
  createGptSovits: vi.fn(),
  attachMedia: vi.fn(),
  getThread: vi.fn(),
  updateMetadata: vi.fn(),
}));

vi.mock("@/shared/api/microAppCapabilities", () => ({
  getMicroAppCapabilities: mocks.getCapabilities,
}));
vi.mock("@/shared/api/tts", () => ({
  createGptSovitsSynthesis: mocks.createGptSovits,
  createTtsSynthesis: vi.fn(),
  getGptSovitsReferenceAudioId: mocks.getReferenceAudioId,
}));
vi.mock("@/shared/api/thread", () => ({
  attachChatMedia: mocks.attachMedia,
  getThreadById: mocks.getThread,
  updateChatMessageMetadata: mocks.updateMetadata,
}));

import {
  createChatMediaLifecyclePolicy,
  synthesizeChatMessageTts,
} from "./chatMediaOrchestration";

describe("synthesizeChatMessageTts", () => {
  const message = {
    id: "message-1",
    threadId: "thread-1",
    role: "assistant",
    parts: [{ type: "text", text: "reply" }],
  } as never;

  beforeEach(() => {
    mocks.getThread.mockResolvedValue({ messages: [message] });
    mocks.updateMetadata.mockResolvedValue(undefined);
    mocks.attachMedia.mockResolvedValue(undefined);
    mocks.updateMetadata.mockResolvedValue(undefined);
  });

  it("uses the GPT-SoVITS route and server reference audio id", async () => {
    mocks.getCapabilities.mockResolvedValue([
      { capabilityCode: "tts", providerId: "gpt_sovits", enabled: true },
    ]);
    mocks.getReferenceAudioId.mockResolvedValue({ refAudioId: "server-ref-1" });
    mocks.createGptSovits.mockResolvedValue({
      job: {
        id: "tts-job-1",
        status: "succeeded",
        outputPath: "D:\\audio\\tts-job-1.wav",
        mimeType: "audio/wav",
      },
    });

    await synthesizeChatMessageTts(
      { id: "thread-1", metadata: {} } as never,
      message,
    );

    expect(mocks.getReferenceAudioId).toHaveBeenCalledTimes(1);
    expect(mocks.createGptSovits).toHaveBeenCalledWith({
      text: "reply",
      refAudioId: "server-ref-1",
    });
    expect(mocks.attachMedia).toHaveBeenCalledWith("thread-1", {
      messageId: "message-1",
      taskId: "tts-job-1",
      mediaType: "audio",
      absolutePath: "D:\\audio\\tts-job-1.wav",
      mimeType: "audio/wav",
    });
  });

  it("does not send a GPT request when the server binding cannot be resolved", async () => {
    mocks.createGptSovits.mockClear();
    mocks.attachMedia.mockClear();
    mocks.getCapabilities.mockResolvedValue([
      { capabilityCode: "tts", providerId: "gpt_sovits", enabled: true },
    ]);
    mocks.getReferenceAudioId.mockRejectedValue(
      new Error("GPT-SoVITS 参考音频未完成服务端绑定"),
    );

    await expect(
      synthesizeChatMessageTts(
        { id: "thread-1", metadata: {} } as never,
        message,
      ),
    ).rejects.toThrow("GPT-SoVITS 参考音频未完成服务端绑定");
    expect(mocks.createGptSovits).not.toHaveBeenCalled();
  });
});

it("does not auto-generate media for a saved role with imageEnabled", async () => {
  mocks.getCapabilities.mockClear();
  const policy = createChatMediaLifecyclePolicy();
  await policy.afterSendSuccess?.({
    thread: { metadata: { roleId: "role", imageEnabled: true } },
  } as Parameters<NonNullable<typeof policy.afterSendSuccess>>[0]);
  expect(mocks.getCapabilities).not.toHaveBeenCalled();
});
