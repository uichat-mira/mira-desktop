// @vitest-environment jsdom
import { VirtuosoMockContext } from "react-virtuoso";
import { act, fireEvent, render, renderHook, screen, waitFor, cleanup } from "@testing-library/react";
import { beforeAll, afterEach, expect, test, vi } from "vitest";
import i18n from "@/shared/i18n";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import { WorkbenchSurfaceHost } from "@/app/workbench/WorkbenchSurfaceHost";
import { registerWorkbenchBuiltins } from "@/app/workbench/builtins";
import { registerTrajectory, TRAJECTORY_ID } from "./TrajectorySurface";
import { useTrajectoryObservation } from "./useTrajectory";
import type { TrajectoryRun, TrajectoryRow, TrajectoryPage, TrajectorySignal } from "@ui-chat-mira/core/trajectory";

const api = vi.hoisted(() => ({ listRuns: vi.fn(), readPage: vi.fn(), readDetail: vi.fn(), observe: vi.fn() }));
vi.mock("./api", () => api);
vi.mock("@/features/chat/core/runtime", () => ({ useChatRuntimeSelector: (selector: (state: unknown) => unknown) => selector({ threads: [], runStatuses: {} }) }));
beforeAll(async () => { await i18n.changeLanguage("en-US"); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });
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
  render(<VirtuosoMockContext.Provider value={{viewportHeight:400,itemHeight:37}}><WorkbenchRuntimeProvider runtime={runtime}><WorkbenchSurfaceHost primary={<div>Chat</div>}/></WorkbenchRuntimeProvider></VirtuosoMockContext.Provider>);
  const open = () => runtime.openSurface(TRAJECTORY_ID, { instanceId: runtime.getSurfaceDefinition(TRAJECTORY_ID)?.entry?.instanceId });
  return { runtime, open };
}
test.each([
  ["zh-CN", "等待用户回复", "等待审批"],
  ["en-US", "Waiting for your reply", "Awaiting approval"],
])("renders translated run and tool statuses in %s", async (lng, runLabel, toolLabel) => {
  const previous = i18n.language;
  await i18n.changeLanguage(lng);
  try {
    const { open } = fixture();
    const waiting = { ...run("A"), status: "waiting_user" };
    api.listRuns.mockResolvedValue({ threadId: "A", runs: [waiting] });
    api.readPage.mockResolvedValue({ ...page(waiting), rows: [{ ...row("A"), status: "approval_wait" }] });
    act(() => { open(); });
    await screen.findByText("read-A");
    expect(screen.getByText(lng === "zh-CN" ? "主会话" : "Main")).toBeInTheDocument();
    expect(document.body).toHaveTextContent(runLabel);
    expect(screen.getByText(toolLabel)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/waiting_user|approval_wait/);
  } finally {
    cleanup();
    await i18n.changeLanguage(previous);
  }
});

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
  expect(screen.queryByRole("button", { name: "Next", exact: true })).toBeNull();
  const child = await screen.findByRole("button", { name: /Child #8/ });
  fireEvent.click(child);
  fireEvent.click(screen.getByRole("button", { name: "Open Child trajectory" }));
  await screen.findByText("read-A");
  expect(api.readPage.mock.calls.at(-1)?.[1]).toBe(8);
});

test("an early normal close during admission reconnects and observes subsequent tool records", async () => {
  vi.useFakeTimers();
  const { open } = fixture();
  const active = { ...run("A"), status: "running" };
  api.listRuns.mockResolvedValue({ threadId: "A", runs: [active] });
  api.observe.mockImplementationOnce(async (binding: TrajectoryRun, _signal: AbortSignal, onSignal: (event: TrajectorySignal) => void) => {
    onSignal({ ...binding, streamId: "admission", kind: "ready" });
    onSignal({ ...binding, streamId: "admission", kind: "closed" });
  });
  let admitted = false;
  api.readPage.mockImplementation(async () => {
    if (!admitted) throw new Error("TRAJECTORY_UNAVAILABLE");
    return { ...page(active), source: "live" };
  });
  await act(async () => { open(); });
  expect(api.observe).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("read-A")).toBeNull();
  admitted = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(api.observe).toHaveBeenCalledTimes(2);
  expect(screen.getByText("read-A")).toBeTruthy();
  expect(screen.getByText(/Live ·/)).toBeTruthy();
  const signal = api.observe.mock.calls[1][1] as AbortSignal;
  const publish = api.observe.mock.calls[1][2] as (event: TrajectorySignal) => void;
  api.readPage.mockResolvedValue({ ...page(active), source: "live", rows: [{ ...row("A"), nativeTool: "later-tool" }] });
  await act(async () => {
    publish({ ...active, streamId: "stream", kind: "changed", seq: 5 });
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(screen.getByText("later-tool")).toBeTruthy();
  expect(signal.aborted).toBe(false);
});

test("historical normal closure does not reconnect; hiding an admission observer cancels its retry", async () => {
  vi.useFakeTimers();
  const { runtime, open } = fixture();
  const closes = async (binding: TrajectoryRun, _signal: AbortSignal, onSignal: (event: TrajectorySignal) => void) => {
    onSignal({ ...binding, streamId: "closed", kind: "ready" });
    onSignal({ ...binding, streamId: "closed", kind: "closed" });
  };
  api.observe.mockImplementation(closes);
  await act(async () => { open(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(api.observe).toHaveBeenCalledTimes(1);
  expect(screen.getByText("read-A")).toBeTruthy();
  act(() => runtime.setAuxiliaryVisible(false));
  api.listRuns.mockResolvedValue({ threadId: "A", runs: [{ ...run("A"), status: "running" }] });
  await act(async () => runtime.setAuxiliaryVisible(true));
  expect(api.observe).toHaveBeenCalledTimes(2);
  act(() => runtime.setAuxiliaryVisible(false));
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(api.observe).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("read-A")).toBeNull();
});

test("repeated premature closures have bounded retries, and terminal status stops a pending retry", async () => {
  vi.useFakeTimers();
  const active = { ...run("A"), status: "running" };
  api.observe.mockImplementation(async (binding: TrajectoryRun, _signal: AbortSignal, onSignal: (event: TrajectorySignal) => void) => {
    onSignal({ ...binding, streamId: "closed", kind: "ready" });
    onSignal({ ...binding, streamId: "closed", kind: "closed" });
  });
  const { result, rerender } = renderHook(
    ({ status, attempt }) => useTrajectoryObservation({ ...active, status }, attempt),
    { initialProps: { status: "running", attempt: 0 } },
  );
  await act(async () => {});
  expect(api.observe).toHaveBeenCalledTimes(1);
  for (const [delay, count] of [[1000, 2], [2000, 3], [4000, 4]]) {
    await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    expect(api.observe).toHaveBeenCalledTimes(count);
  }
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(api.observe).toHaveBeenCalledTimes(4);
  expect(result.current.disconnected).toBe(true);
  await act(async () => rerender({ status: "running", attempt: 1 }));
  expect(api.observe).toHaveBeenCalledTimes(5);
  const activeSignal = api.observe.mock.calls[4][1] as AbortSignal;
  await act(async () => rerender({ status: "completed", attempt: 1 }));
  expect(activeSignal.aborted).toBe(true);
  expect(api.observe).toHaveBeenCalledTimes(6);
  expect(result.current.disconnected).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(api.observe).toHaveBeenCalledTimes(6);
});

test("commit bursts coalesce without delaying the final snapshot or retaining hidden timers", async () => {
  vi.useFakeTimers();
  const active = { ...run("A"), status: "running" };
  let publish: (event: TrajectorySignal) => void = () => {};
  let finish: () => void = () => {};
  api.observe.mockImplementation(async (binding: TrajectoryRun, signal: AbortSignal, onSignal: (event: TrajectorySignal) => void) => {
    publish = onSignal;
    onSignal({ ...binding, streamId: "burst", kind: "ready" });
    await new Promise<void>(resolve => { finish=resolve; signal.addEventListener("abort",()=>resolve(),{once:true}); });
  });
  const { result, unmount } = renderHook(() => useTrajectoryObservation(active, 0));
  await act(async () => {});
  const initial=result.current.revision;
  await act(async () => {
    for(let seq=1;seq<=20;seq++)publish({...active,streamId:"burst",kind:"changed",seq});
    await vi.advanceTimersByTimeAsync(499);
  });
  expect(result.current.revision).toBe(initial);
  await act(async () => {await vi.advanceTimersByTimeAsync(1);});
  expect(result.current.revision).toBe(initial+1);
  await act(async () => {
    publish({...active,streamId:"burst",kind:"changed",seq:21});
    publish({...active,streamId:"burst",kind:"closed"});
    finish();
  });
  expect(result.current.revision).toBe(initial+2);
  unmount();
  await act(async()=>{await vi.advanceTimersByTimeAsync(8000);});
  expect(api.observe).toHaveBeenCalledTimes(1);
});
