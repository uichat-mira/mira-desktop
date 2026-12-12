// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { beforeAll, afterEach, expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import { WorkbenchSurfaceHost } from "@/app/workbench/WorkbenchSurfaceHost";
import { registerWorkbenchBuiltins } from "@/app/workbench/builtins";
import { registerTrajectory, TRAJECTORY_ID } from "./TrajectorySurface";
import type { TrajectoryRun, TrajectoryRow, TrajectoryPage, TrajectorySignal } from "@ui-chat-mira/core/trajectory";

const api = vi.hoisted(() => ({ listRuns: vi.fn(), readPage: vi.fn(), readDetail: vi.fn(), observe: vi.fn() }));
vi.mock("./api", () => api);
vi.mock("@/features/chat/core/runtime", () => ({ useChatRuntimeSelector: (selector: (state: unknown) => unknown) => selector({ threads: [], runStatuses: {} }) }));
beforeAll(async () => { await i18n.changeLanguage("en-US"); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const row = (thread: string): TrajectoryRow => ({ id: "tool:2", order: 2, conversationId: 1, kind: "tool", nativeTool: "read-" + thread, status: "completed", taskWallMs: 120 });
const run = (threadId: string): TrajectoryRun => ({ threadId, runId: "run-" + threadId, assistantMessageId: "msg-" + threadId, status: "completed", createdAt: "2026-12-12T00:00:00Z", updatedAt: "2026-12-12T00:00:01Z" });
const page = (binding: TrajectoryRun, conversationId = 1): TrajectoryPage => ({
  ...binding, conversationId, source: "history", rows: [row(binding.threadId)], reportedUsageTokens: 21, usageCoverage: "reported_only",
});
function fixture() {
  const runtime = new WorkbenchRuntime();
  runtime.activateSession("chat:thread:A");
  registerWorkbenchBuiltins(runtime);
  registerTrajectory(runtime, true);
  api.listRuns.mockImplementation(async (threadId: string) => ({ threadId, runs: [run(threadId)] }));
  api.readPage.mockImplementation(async (binding: TrajectoryRun, conversationId: number) => page(binding, conversationId));
  api.observe.mockImplementation(async (binding: TrajectoryRun, signal: AbortSignal, onSignal: (event: TrajectorySignal) => void) => {
    onSignal({ ...binding, streamId: "stream", kind: "ready" });
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  });
  api.readDetail.mockImplementation(async (binding: TrajectoryRun) => ({
    ...binding, row: row(binding.threadId),
    arguments: { state: "available", preview: '{"password":"SYNTHETIC_' + binding.threadId + '"}' },
    result: { state: "available", preview: "<script>inert_" + binding.threadId + "</script>", truncated: true },
  }));
  render(<WorkbenchRuntimeProvider runtime={runtime}><WorkbenchSurfaceHost primary={<div>Chat</div>}/></WorkbenchRuntimeProvider>);
  const open = () => runtime.openSurface(TRAJECTORY_ID, { instanceId: runtime.getSurfaceDefinition(TRAJECTORY_ID)?.entry?.instanceId });
  return { runtime, open };
}
test("one thread-owned tab, lazy raw details, hide aborts, switch and restore independently", async () => {
  const { runtime, open } = fixture();
  act(() => { open(); open(); });
  expect(runtime.store.getState().auxiliaryGroup.instanceIds.filter(id => id.startsWith("trajectory"))).toHaveLength(1);
  await screen.findByText("read-A");
  expect(api.readDetail).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Tool read-A/ }));
  fireEvent.click(screen.getAllByRole("button", { name: "Recorded content" })[0]);
  expect(await screen.findByText('{"password":"SYNTHETIC_A"}')).toBeTruthy();
  expect(await screen.findByText("<script>inert_A</script>")).toBeTruthy();
  expect(document.querySelector("script")?.textContent ?? "").not.toContain("inert_A");
  const signal = api.observe.mock.calls[0][1] as AbortSignal;
  act(() => runtime.setAuxiliaryVisible(false));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText('{"password":"SYNTHETIC_A"}')).toBeNull();
  act(() => { runtime.activateSession("chat:thread:B"); open(); });
  await screen.findByText("read-B");
  expect(screen.queryByText("read-A")).toBeNull();
  act(() => { runtime.activateSession("chat:thread:A"); runtime.setAuxiliaryVisible(true); });
  await screen.findByText("read-A");
  expect(screen.queryByText("read-B")).toBeNull();
  const last = api.observe.mock.calls.at(-1)![1] as AbortSignal;
  act(() => runtime.closeSurface(runtime.active()!.id));
  expect(last.aborted).toBe(true);
});
test("stale A page cannot paint B even if an aborted transport resolves late", async () => {
  const { runtime, open } = fixture();
  let release!: (value: TrajectoryPage) => void;
  api.readPage.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  act(() => { open(); });
  await waitFor(() => expect(api.readPage).toHaveBeenCalled());
  const signal = api.readPage.mock.calls[0][3] as AbortSignal;
  act(() => { runtime.activateSession("chat:thread:B"); open(); });
  await screen.findByText("read-B");
  await act(async () => { release(page(run("A"))); });
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText("read-A")).toBeNull();
});
test("native cursor can advance through an empty filtered page and navigate Child", async () => {
  const { open } = fixture();
  api.readPage.mockImplementation(async (binding: TrajectoryRun, conversationId: number, after?: number) => {
    if (conversationId === 8) return { ...page(binding, 8), rows: [{ ...row(binding.threadId), conversationId: 8, parentTaskId: 6, parentConversationId: 1 }] };
    if (!after) return { ...page(binding), rows: [], nextAfter: 5 };
    return { ...page(binding), rows: [{ id: "child:8", order: 8, conversationId: 8, parentConversationId: 1, parentTaskId: 6, kind: "child", status: "completed" }] };
  });
  act(() => { open(); });
  await screen.findByText("No visible events on this page.");
  fireEvent.click(screen.getByRole("button", { name: "Next", exact: true }));
  const child = await screen.findByRole("button", { name: /Child #8/ });
  fireEvent.click(child);
  fireEvent.click(screen.getByRole("button", { name: "Open Child trajectory" }));
  await screen.findByText("read-A");
  expect(api.readPage.mock.calls.at(-1)?.[1]).toBe(8);
});
