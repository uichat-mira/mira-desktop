import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createTts: vi.fn(),
  attachMedia: vi.fn(),
  getThread: vi.fn(),
  updateMetadata: vi.fn(),
}));

vi.mock("@/shared/api/tts", () => ({
  createTtsSynthesis: mocks.createTts,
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
    mocks.attachMedia.mockResolvedValue({ id: "media-1" });
  });

  it("attaches the audio produced by the selected TTS provider", async () => {
    mocks.createTts.mockResolvedValue({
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

    expect(mocks.createTts).toHaveBeenCalledWith({
      text: "reply",
    });
    expect(mocks.attachMedia).toHaveBeenCalledWith("thread-1", {
      messageId: "message-1",
      taskId: "tts-job-1",
      mediaType: "audio",
      absolutePath: "D:\\audio\\tts-job-1.wav",
      mimeType: "audio/wav",
    });
  });

  it("does not synthesize when the selected provider is unavailable", async () => {
    mocks.attachMedia.mockClear();
    mocks.createTts.mockRejectedValueOnce(new Error("Speech not configured"));
    await expect(
      synthesizeChatMessageTts(
        { id: "thread-1", metadata: {} } as never,
        message,
      ),
    ).rejects.toThrow("Speech not configured");
    expect(mocks.attachMedia).not.toHaveBeenCalled();
  });
});

it("does not auto-generate media for a saved role with imageEnabled", async () => {
  mocks.createTts.mockClear();
  const policy = createChatMediaLifecyclePolicy();
  await policy.afterSendSuccess?.({
    thread: { metadata: { roleId: "role", imageEnabled: true } },
  } as Parameters<NonNullable<typeof policy.afterSendSuccess>>[0]);
  expect(mocks.createTts).not.toHaveBeenCalled();
});
