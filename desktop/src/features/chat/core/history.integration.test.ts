import { expect, test, vi } from "vitest";
import { ChatRuntime } from "@/shared/uchat/core";
import { get } from "@/shared/lib/request";
import { DesktopChatRepository } from "./protocol";

vi.mock("@/shared/lib/request", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/lib/request")>(),
  get: vi.fn(),
}));

test("desktop maps an exclusive history cursor back to its real parent and keeps full reads unpaged", async () => {
  const all = Array.from({ length: 63 }, (_, i) => ({
    id: "m" + i, threadId: "a", createdAt: "", metadata: {}, role: i % 2 ? "assistant" : "user",
    parts: [{ type: "text", text: String(i) }],
  }));
  const summary = { id: "a", title: "Example", messageCount: all.length, createdAt: "", updatedAt: "" };
  const mock = vi.mocked(get);
  mock.mockResolvedValueOnce({ ...summary, messages: all.slice(3), historyPage: { previousMessageId: "m2" } });
  mock.mockResolvedValueOnce({ ...summary, messages: all.slice(0, 3), historyPage: { previousMessageId: null } });
  mock.mockResolvedValueOnce({ ...summary, messages: all });
  const repository = new DesktopChatRepository(() => undefined);
  const runtime = new ChatRuntime({ repository, runDriver: { run: vi.fn() } });
  const thread = await runtime.selectThread("a");
  expect(mock).toHaveBeenCalledWith("/threads/a", { timeout: 0, params: { limit: 60 } });
  expect(thread?.history?.olderCount).toBe(3);
  expect(thread?.messages[0].parentId).toBe("m2");
  expect(await runtime.loadOlderMessages("a")).toBe(true);
  expect(mock).toHaveBeenLastCalledWith("/threads/a", { timeout: 0, params: { limit: 60, beforeMessageId: "m3" } });
  const full = await repository.getThread("a");
  expect(mock).toHaveBeenLastCalledWith("/threads/a", { timeout: 0 });
  expect(runtime.getActiveThread()?.messages).toEqual(full.messages);
  expect(full.history).toBeUndefined();
  runtime.dispose();
});
