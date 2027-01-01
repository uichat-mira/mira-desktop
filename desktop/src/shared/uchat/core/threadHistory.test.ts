import { expect, test, vi } from "vitest";
import { ChatRuntime } from "./runtime";
import type { ChatMessage, ChatRepository, ChatRunContext, ChatThread } from "./types";

const summary = (id: string) => ({ id, title: id, createdAt: "", updatedAt: "" });
const messages = (threadId: string, size: number) => Array.from({ length: size }, (_, i): ChatMessage => ({
  id: "m" + i, threadId, createdAt: "", parentId: i ? "m" + (i - 1) : null,
  role: i % 2 ? "assistant" : "user", parts: [{ type: "text", text: String(i) }], status: "complete",
}));

function fixture(size = 151) {
  const ids = new Set(["a", "b"]);
  const remove = async (id: string) => { ids.delete(id); };
  const listThreads = vi.fn(async () => Array.from(ids, summary));
  const getThread = vi.fn<ChatRepository["getThread"]>(async (id, page) => {
    const all = messages(id, size);
    if (!page) return { ...summary(id), messages: all };
    const end = page.beforeMessageId ? all.findIndex(item => item.id === page.beforeMessageId) : size;
    const start = Math.max(0, end - page.limit);
    return { ...summary(id), messages: all.slice(start, end), history: { olderCount: start } };
  });
  const repository: ChatRepository = {
    getThread, listThreads, archiveThread: remove, deleteThread: remove,
    createThread: async () => { throw new Error("Unexpected creation"); },
    createMessage: async (id, data) => ({ ...messages(id, 1)[0], id: data.id! }),
  };
  const inputs: ChatRunContext[] = [];
  const runtime = new ChatRuntime({
    repository,
    runDriver: { async run(input, emit) { inputs.push(input); await emit({ type: "message:finish" }); } },
    policies: { threadSelection: { autoSelectAfterLoad: "none" } },
  });
  return { runtime, getThread, listThreads, ids, inputs };
}

function deferred() {
  let resolve!: (thread: ChatThread) => void;
  const promise = new Promise<ChatThread>(done => { resolve = done; });
  return { promise, resolve };
}

for (const remove of ["archiveThread", "deleteThread"] as const) {
  for (const read of ["selectThread", "refreshThread"] as const) {
    test(remove + " invalidates an older " + read + " even if the same ID returns", async () => {
      const { runtime, getThread, ids } = fixture();
      await runtime.loadThreads();
      const pending = deferred();
      getThread.mockReturnValueOnce(pending.promise);
      const late = runtime[read]("a");
      await runtime[remove]("a");
      expect(runtime.getThread("a")).toBeNull();
      expect(runtime.getState().activeThreadId).toBeNull();
      ids.add("a");
      await runtime.loadThreads();
      await runtime.selectThread("a");
      pending.resolve({ ...summary("a"), title: "obsolete", messages: [] });
      await late;
      expect(runtime.getThread("a")?.title).toBe("a");
      expect(runtime.getThread("a")?.messages).toHaveLength(60);
    });
  }

  test(remove + " releases the draft, file, status, and hydrated marker", async () => {
    const { runtime, ids } = fixture();
    await runtime.loadThreads();
    runtime.setComposerText("welcome");
    await runtime.selectThread("a");
    runtime.setComposerText("draft");
    runtime.setComposerAttachments([new File(["test"], "test.txt")]);
    runtime.store.getState().setRunStatus("a", { type: "cancelled" });
    expect(runtime.getState().composer.attachments).toHaveLength(1);
    await runtime[remove]("a");
    const state = runtime.getState();
    expect(state.composer).toEqual({ text: "welcome", attachments: [] });
    expect(state.composerDrafts.a).toBeUndefined();
    expect(state.runStatuses.a).toBeUndefined();
    expect(state.hydratedThreadIds).not.toContain("a");
    ids.add("a");
    await runtime.loadThreads();
    expect((await runtime.selectThread("a"))?.messages).toHaveLength(60);
  });
}

test("concurrent selection shares a read and a failed read can be retried", async () => {
  const { runtime, getThread } = fixture();
  await runtime.loadThreads();
  getThread.mockRejectedValueOnce(new Error("offline"));
  const result = await Promise.allSettled([runtime.selectThread("a"), runtime.selectThread("a")]);
  expect(result.map(item => item.status)).toEqual(["rejected", "rejected"]);
  expect(getThread).toHaveBeenCalledTimes(1);
  expect(runtime.getState().threadStatus).toBe("error");
  await runtime.selectThread("a");
  expect(getThread).toHaveBeenCalledTimes(2);
  expect(runtime.getState().threadStatus).toBe("ready");
});

test("page back without duplication, preserve expanded prefix on refresh, and retry in place", async () => {
  const { runtime, getThread } = fixture();
  await runtime.loadThreads();
  await runtime.selectThread("a");
  expect(getThread).toHaveBeenCalledWith("a", { limit: 60 });
  getThread.mockRejectedValueOnce(new Error("offline"));
  expect(await runtime.loadOlderMessages("a")).toBe(false);
  expect(runtime.getThread("a")?.history?.status).toBe("error");
  await Promise.all([runtime.loadOlderMessages("a"), runtime.loadOlderMessages("a")]);
  expect(getThread).toHaveBeenCalledTimes(3);
  expect(getThread).toHaveBeenLastCalledWith("a", { limit: 60, beforeMessageId: "m91" });
  await runtime.refreshThread("a");
  expect(runtime.getThread("a")?.history?.olderCount).toBe(31);
  await runtime.loadOlderMessages("a");
  expect(runtime.getThread("a")?.messages.map(m => m.id)).toEqual(messages("a", 151).map(m => m.id));
  expect(await runtime.loadOlderMessages("a")).toBe(false);
});

test("a late page cannot take over another thread or revive a removed one", async () => {
  const { runtime, getThread } = fixture();
  await runtime.loadThreads();
  await runtime.selectThread("a");
  const pending = deferred();
  getThread.mockReturnValueOnce(pending.promise);
  const response = runtime.loadOlderMessages("a");
  await runtime.selectThread("b");
  await runtime.archiveThread("a");
  pending.resolve({ ...summary("a"), messages: messages("a", 91).slice(31) });
  expect(await response).toBe(false);
  expect(runtime.getActiveThread()?.id).toBe("b");
  expect(runtime.getThread("a")).toBeNull();
});

test("idle history is bounded without losing drafts, foreground or active runs", async () => {
  const { runtime, ids } = fixture();
  for (let n = 0; n < 20; n++) ids.add(String(n));
  await runtime.loadThreads();
  await runtime.selectThread("a");
  runtime.setComposerText("pinned draft");
  runtime.setComposerAttachments([new File(["t"], "kept.txt")]);
  await runtime.selectThread("b");
  runtime.store.getState().setRunStatus("b", { type: "running" });
  await runtime.selectThread("0");
  runtime.store.getState().patchMessage("0", "m150", { metadata: { agent: { status: "waiting_approval" } } });
  for (let n = 1; n < 20; n++) await runtime.selectThread(String(n));
  expect(runtime.getState().hydratedThreadIds).toHaveLength(11);
  expect(runtime.getThread("a")?.messages).toHaveLength(0);
  for (const id of ["b", "0", "19"]) expect(runtime.getThread(id)?.messages).toHaveLength(60);
  await runtime.selectThread("a");
  expect(runtime.getState().composer.text).toBe("pinned draft");
  expect(runtime.getState().composer.attachments[0].file.name).toBe("kept.txt");
  expect(runtime.getThread("a")?.messages).toHaveLength(60);
});

for (const action of ["send", "edit", "regenerate"] as const) {
  test(action + " uses the complete prefix even at the first visible assistant", async () => {
    const { runtime, inputs, getThread, listThreads } = fixture();
    await runtime.loadThreads();
    await runtime.selectThread("a");
    if (action === "send") {
      runtime.setComposerText("new");
      await runtime.send();
    } else if (action === "edit") {
      await runtime.editUserMessage("m92", "changed");
    } else {
      await runtime.regenerate("m91");
    }
    expect(inputs).toHaveLength(1);
    expect(inputs[0].history).toHaveLength(action === "send" ? 151 : action === "edit" ? 92 : 90);
    expect(inputs[0].history[0].id).toBe("m0");
    if (action === "regenerate") expect(inputs[0].message.id).toBe("m90");
    expect(getThread.mock.calls.map(([, page]) => page?.limit)).toEqual([60, undefined, 60]);
    expect(listThreads).toHaveBeenCalledTimes(1);
    if (action === "send") expect(runtime.getActiveThread()?.messages).toHaveLength(60);
  });
}

test("a refreshed tail preserves the exact older window after a new turn", async () => {
  const { runtime, getThread } = fixture();
  await runtime.selectThread("a");
  await runtime.loadOlderMessages("a");
  const all = messages("a", 153);
  getThread.mockResolvedValueOnce({ ...summary("a"), messages: all.slice(93), history: { olderCount: 93 } });
  await runtime.refreshThread("a");
  expect(runtime.getThread("a")?.history).toEqual({ olderCount: 31 });
  expect(runtime.getThread("a")?.messages).toEqual(all.slice(31));
});

test("a page that no longer connects to the current window is never spliced in", async () => {
  const { runtime, getThread } = fixture();
  await runtime.selectThread("a");
  const original = runtime.getActiveThread()?.messages;
  getThread.mockResolvedValueOnce({ ...summary("a"), messages: messages("a", 60) });
  expect(await runtime.loadOlderMessages("a")).toBe(false);
  expect(runtime.getActiveThread()?.messages).toBe(original);
  expect(runtime.getActiveThread()?.history?.status).toBe("error");
});

test("refreshing thread summaries indexes existing ids once", () => {
  const { runtime } = fixture();
  const state = runtime.getState();
  let reads = 0;
  const incoming = Array.from({ length: 300 }, (_, i) => ({ ...summary(String(i)), messages: [] }));
  state.setThreads(incoming.map(thread => ({ ...thread, get id() { reads++; return thread.id; } })));
  reads = 0;
  state.setThreads(incoming);
  expect(reads).toBeLessThanOrEqual(2 * incoming.length);
});

test("a failed full-history read cannot submit a truncated prompt or clear the draft", async () => {
  const { runtime, inputs, getThread } = fixture();
  await runtime.selectThread("a");
  runtime.setComposerText("keep");
  getThread.mockRejectedValueOnce(new Error("offline"));
  await expect(runtime.send()).rejects.toThrow("offline");
  expect(inputs).toHaveLength(0);
  expect(runtime.getState().composer.text).toBe("keep");
});
