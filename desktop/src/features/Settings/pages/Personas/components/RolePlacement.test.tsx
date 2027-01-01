// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import { get, patch } from "@/shared/lib/request";
import type { PersonaChoice } from "@/shared/api/personaSelection";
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

const history = {
  personaId: role.id, generation: 10, currentRevisionId: role.revisionId, draft: null,
  versions: ["published", "earlier"].map(revisionId => ({ revisionId, status: "active" as const, source: null, createdAt: "" })),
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
  render(<RolePlacement role={role} history={history} />);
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
  render(<RolePlacement role={role} history={history} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Set as default" })).toBeEnabled());
  expect(screen.getByRole("button", { name: "Use in current chat" })).toBeDisabled();
  expect(vi.mocked(get).mock.calls).toEqual([["/roles/default-persona"]]);
  expect(patch).not.toHaveBeenCalled();
});

test("shows independently pinned revisions after restoring the published pointer", async () => {
  vi.mocked(get).mockImplementation(async path => ({
    roleId: role.id, name: role.name, avatarId: null, generation: 4,
    revisionId: path === "/roles/default-persona" ? "earlier" : "published",
  }));
  const { rerender } = render(<RolePlacement role={role} history={history} />);
  await screen.findByText("New chats · Example · v1");
  await screen.findByText("Current chat · Example · v2");
  rerender(<RolePlacement role={{ ...role, revisionId: "earlier" }}
    history={{ ...history, currentRevisionId: "earlier" }} />);
  expect(screen.getByRole("button", { name: "Default for new chats" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Use in current chat" })).toBeEnabled();
  expect(screen.getByText("Current chat · Example · v2")).toBeInTheDocument();
  expect(patch).not.toHaveBeenCalled();
  expect(runtime.upsertThread).not.toHaveBeenCalled();
});

test("keeps official selections visible and verifies the binding on every apply", async () => {
  const installed = { roleId: role.id, revisionId: role.revisionId, name: role.name, avatarId: null };
  const useBuiltin = vi.fn(async (apply: (target: PersonaChoice) => Promise<void>) => apply(installed));
  const { rerender } = render(<RolePlacement onUseBuiltin={useBuiltin} />);
  const setDefault = screen.getByRole("button", { name: "Set as default" });
  await waitFor(() => expect(setDefault).toBeEnabled());
  fireEvent.click(setDefault);
  await waitFor(() => expect(patch).toHaveBeenCalledOnce());
  rerender(<RolePlacement installed={installed} onUseBuiltin={useBuiltin} />);
  expect(await screen.findByRole("button", { name: "Default for new chats" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Use in current chat" }));
  expect(await screen.findByRole("button", { name: "In current chat" })).toBeDisabled();
  expect(useBuiltin).toHaveBeenCalledTimes(2);
  expect(patch).toHaveBeenCalledTimes(2);
});

test("lets a built-in recover after another window changes the new-chat default", async () => {
  const installed = { roleId: role.id, revisionId: role.revisionId, name: role.name, avatarId: null };
  vi.mocked(patch).mockRejectedValueOnce(new Error("stale default"));
  const notify = vi.fn();
  const useBuiltin = async (apply: (target: PersonaChoice) => Promise<void>) => apply(installed).catch(notify);
  render(<RolePlacement history={history} installed={installed} onUseBuiltin={useBuiltin} />);
  const setDefault = screen.getByRole("button", { name: "Set as default" });
  await waitFor(() => expect(setDefault).toBeEnabled());
  fireEvent.click(setDefault);
  const retry = await screen.findByRole("button", { name: "Reload chat selection" });
  expect(notify).toHaveBeenCalledOnce();
  vi.mocked(get).mockResolvedValueOnce({ ...installed, generation: 9 });
  fireEvent.click(retry);
  await screen.findByText("New chats · Example · v2");
  expect(screen.getByRole("button", { name: "Default for new chats" })).toBeDisabled();
  expect(patch).toHaveBeenCalledOnce();
});
