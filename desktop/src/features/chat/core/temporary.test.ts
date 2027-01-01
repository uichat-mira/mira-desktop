import { it, expect, vi } from "vitest";
import { ChatRuntime, type ChatRuntimeOptions } from "@/shared/uchat/core/runtime";
import { exitTemporaryChat, observeTemporaryChats, startTemporaryChat } from "./temporary";

const row = (id: string, temporary = false) => ({
  id,
  title: id,
  messages: [],
  metadata: { temporary },
  createdAt: "2026-12-26",
  updatedAt: "2026-12-26",
});
function setup() {
  const archiveThread = vi.fn(async () => {});
  const runtime = new ChatRuntime({
    repository: {
      listThreads: async () => [row("regular")],
      getThread: async (id: string) => row(id),
      createThread: async (input: { metadata: { temporary?: boolean } }) =>
        row("private", input.metadata.temporary),
      archiveThread,
    },
    runDriver: {},
    attachmentDriver: {},
    policies: {
      threadCreation: { findReusableThread: () => "regular" },
      threadSelection: { autoSelectAfterLoad: "none" },
    },
  } as unknown as ChatRuntimeOptions);
  const off = observeTemporaryChats(runtime);
  return { runtime, archiveThread, off };
}
it("keeps the running original's composer, attachment and progress while a hidden session is active", async () => {
  const { runtime, archiveThread, off } = setup();
  await runtime.loadThreads();
  await runtime.selectThread("regular");
  runtime.setComposerText("NORMAL-763");
  const file = { id: "doc", name: "original.pdf" } as never;
  runtime.store.getState().setComposerAttachments([file]);
  runtime.store.getState().setRunStatus("regular", { type: "running" });
  await startTemporaryChat(runtime);
  expect(runtime.getState().activeThreadId).toBe("private");
  expect(runtime.getState().composer).toMatchObject({ text: "", attachments: [] });
  await runtime.loadThreads();
  expect(runtime.getState().activeThreadId).toBe("private");
  runtime.setComposerText("TEMP-763");
  runtime.store.getState().setRunStatus("private", { type: "running" });
  await exitTemporaryChat(runtime);
  expect(runtime.getState().activeThreadId).toBe("regular");
  expect(runtime.getState().composer).toMatchObject({
    text: "NORMAL-763",
    attachments: [file],
  });
  expect(runtime.getRunStatus("regular").type).toBe("running");
  expect(archiveThread).not.toHaveBeenCalled();
  runtime.store.getState().setRunStatus("private", { type: "cancelled" });
  await vi.waitFor(() => expect(runtime.getThread("private")).toBeFalsy());
  expect(archiveThread).toHaveBeenCalledWith("private");
  expect(runtime.getState().composer.text).toBe("NORMAL-763");
  expect(runtime.getRunStatus("regular").type).toBe("running");
  off();
});
it("returns to the welcome draft without borrowing another account's previous thread", async () => {
  const { runtime, off } = setup(),
    other = setup();
  await runtime.loadThreads();
  await runtime.selectThread("regular");
  await startTemporaryChat(runtime);
  other.runtime.setComposerText("new-account");
  await startTemporaryChat(other.runtime);
  await exitTemporaryChat(other.runtime);
  expect(other.runtime.getState().activeThreadId).toBeNull();
  expect(other.runtime.getState().composer.text).toBe("new-account");
  expect(runtime.getState().activeThreadId).toBe("private");
  off();
  other.off();
});
