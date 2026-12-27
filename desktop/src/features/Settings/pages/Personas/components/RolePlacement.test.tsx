// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import { get, patch } from "@/shared/lib/request";
import type { RoleSummary } from "@/shared/api/roles";
import "../i18n";
import RolePlacement from "./RolePlacement";

const runtime = vi.hoisted(() => {
  const upsertThread = vi.fn();
  const thread = {
    id: "thread", metadata: { roleId: "one", temporary: false, custom: "keep" },
    messages: [{ role: "assistant", metadata: { agent: { status: "waiting_approval" } } }],
  };
  return {
    thread, upsertThread, getThread: () => thread,
    store: { getState: () => ({ upsertThread }) },
  };
});
vi.mock("@/shared/lib/request", () => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock("@/shared/ui", () => ({ message: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/features/chat/core/runtime", () => ({
  useChatThreadDraftState: () => ({}),
  useChatRuntime: () => runtime,
  useChatRuntimeSelector: (select: (state: unknown) => unknown) =>
    select({ activeThreadId: runtime.thread.id, threads: [runtime.thread] }),
}));
vi.mock("@/shared/uchat/core", () => ({ getThreadRunStatus: () => ({ type: "idle" }) }));

const role: RoleSummary = {
  id: "two", revisionId: "published", generation: 10, name: "Example", summary: "", avatarId: null, tags: [],
  prompt: { description: "", persona: "", style: "", exampleDialogues: "", constraints: "", worldview: "", scenario: "" },
  status: "active", llmProfile: {}, createdAt: "", updatedAt: "",
};

beforeAll(() => i18n.changeLanguage("en-US").then(() => {}));
afterAll(() => i18n.changeLanguage("zh-CN").then(() => {}));
afterEach(cleanup);
beforeEach(() => {
  runtime.thread.metadata.temporary = false;
  runtime.upsertThread.mockClear();
  vi.mocked(get).mockReset().mockImplementation(async path => ({
    roleId: "one", revisionId: "old", generation: path === "/roles/default-persona" ? 3 : 7,
  }));
  vi.mocked(patch).mockReset().mockResolvedValue({ roleId: role.id, revisionId: role.revisionId, generation: 8 });
});

test("pins the published version independently in defaults and the current chat during approval", async () => {
  render(<RolePlacement role={role} />);
  expect(screen.getByText(/Current work keeps/)).toBeInTheDocument();
  const setDefault = screen.getByRole("button", { name: "Set as default" });
  await waitFor(() => expect(setDefault).toBeEnabled());
  fireEvent.click(setDefault);
  await screen.findByRole("button", { name: "Default for new chats" });
  expect(runtime.upsertThread).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use in current chat" }));
  await screen.findByRole("button", { name: "In current chat" });
  expect(vi.mocked(patch).mock.calls).toEqual([
    ["/roles/default-persona", { roleId: "two", revisionId: "published", expectedGeneration: 3 }],
    ["/threads/thread/persona", { roleId: "two", revisionId: "published", expectedGeneration: 7 }],
  ]);
  expect(runtime.upsertThread).toHaveBeenCalledWith({
    ...runtime.thread, metadata: { ...runtime.thread.metadata, roleId: "two" },
  });
});

test("never reads or changes persona selection for temporary conversations", async () => {
  runtime.thread.metadata.temporary = true;
  render(<RolePlacement role={role} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Set as default" })).toBeEnabled());
  expect(screen.getByRole("button", { name: "Use in current chat" })).toBeDisabled();
  expect(vi.mocked(get).mock.calls).toEqual([["/roles/default-persona"]]);
  expect(patch).not.toHaveBeenCalled();
});
