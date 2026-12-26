// @vitest-environment jsdom
import { StrictMode, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatApplicationStateBoundary } from "@/app/ChatApplicationStateBoundary";
import { client } from "@/shared/lib/request";
import { clearSessionFromStorage, writeSessionToStorage } from "@/shared/lib/sessionStorage";
import ScheduleWorkspace from "./ScheduleWorkspace";
import { openScheduleProposal } from "./proposal-events";
import type { ScheduleOpen } from "@/shared/platform/desktopRuntime";

const auth = vi.hoisted(() => ({ session: { token: "owner", user: { id: 1, username: "test", role: "user" as const } } }));
const runtime = vi.hoisted(() => ({ refreshThread: vi.fn(), selectThread: vi.fn() }));
vi.mock("@/app/providers/AuthProvider", () => ({ useAuth: () => auth }));
vi.mock("@/features/chat/core/runtime", () => ({
  AppChatRuntimeProvider: ({ children }: { children: ReactNode }) => children,
  useChatRuntime: () => runtime,
  useChatRuntimeSelector: (select: (state: unknown) => unknown) => select({ threads: [], activeThreadId: null }),
}));
vi.mock("@/features/chat/core/ChatWorkbenchScopeBinding", () => ({ ChatWorkbenchScopeBinding: () => null }));

const target = { planId: "plan", occurrenceId: "item" };
const reminder = {
  id: "item", planId: "plan", title: "明日会议", reminder: "带上会议资料",
  recordedAt: 1, status: "reminder", delivery: { event: "reminder", status: "unavailable" },
};
let click: ((value: ScheduleOpen) => void) | undefined;
const originalAdapter = client.defaults.adapter;
const read = vi.fn<(url: string | undefined, auth: unknown) => unknown>();

beforeEach(() => {
  vi.stubGlobal("desktopRuntime", { hostKind: "electron", platform: "darwin", backendUrl: "", isPackaged: false });
  vi.stubGlobal("desktopSchedule", {
    onOpen(listener: typeof click) {
      click = listener;
      return () => { click = undefined; };
    },
  });
  const thread = { id: "thread", messages: [{ id: "assistant", threadId: "thread", role: "assistant",
    metadata: { agent: { runtime: "durable",runId:"run",status:"completed" } }, parts: [] }] };
  runtime.refreshThread.mockResolvedValue(thread);
  runtime.selectThread.mockResolvedValue(thread);
  writeSessionToStorage(auth.session);
  client.defaults.adapter = async config => ({
    data: { success: true, data: await read(config.url, config.headers.Authorization) },
    status: 200, statusText: "OK", headers: {}, config,
  });
});
afterEach(() => {
  cleanup();
  clearSessionFromStorage();
  client.defaults.adapter = originalAdapter;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function Path() {
  return <span>{useLocation().pathname}</span>;
}

function layout() {
  return (
    <MemoryRouter initialEntries={["/settings"]}>
      <Routes>
        <Route element={<ChatApplicationStateBoundary />}>
          <Route path="/schedules" element={<ScheduleWorkspace />} />
          <Route path="*" element={<Path />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

it("retrieves local results on demand, separates notification state and opens the original conversation", async () => {
  read.mockResolvedValueOnce([]).mockResolvedValueOnce({ results: [reminder, {
    ...reminder, id: "monitor", title: "变化监测", reminder: undefined, delivery: undefined, status: "source_unread",
  }, {
    ...reminder, id: "report", title: "周报", reminder: undefined, threadId: "thread", runId: "run",
    status: "completed", delivery: { event: "result", status: "submitted" },
  }] });
  render(layout());
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "定时任务" }));
  expect(await screen.findByRole("heading", { name: "定时任务" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "定时任务" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "最近结果" }));
  expect(await screen.findByText("带上会议资料")).toBeInTheDocument();
  expect(read).toHaveBeenCalledWith("/schedules/results", "Bearer owner");
  expect(screen.getByText("本机通知 · 不可用")).toBeInTheDocument();
  expect(screen.getByText("本机通知 · 暂无回执")).toBeInTheDocument();
  expect(screen.getByText("未读取来源，本期变化保留到下次")).toBeInTheDocument();
  expect(screen.getByText("已完成")).toBeInTheDocument();
  expect(screen.getByText("本机通知 · 已提交系统")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "打开原对话" }));
  expect(await screen.findByText("/chat")).toBeInTheDocument();
  expect(runtime.refreshThread).toHaveBeenCalledWith("thread");
  expect(runtime.selectThread).toHaveBeenCalledWith("thread");
});

it("opens recent results from the tray without requesting the plan list", async () => {
  read.mockResolvedValueOnce({ results: [reminder] });
  render(layout());
  act(() => click!({ view: "recent" }));
  expect(await screen.findByText("带上会议资料")).toBeInTheDocument();
  expect(read).toHaveBeenCalledExactlyOnceWith("/schedules/results", "Bearer owner");
  expect(runtime.selectThread).not.toHaveBeenCalled();
});

it.each([
  { destination: { view: "recent" } as const, url: "/schedules/results", data: { results: [reminder] } },
  { destination: target, url: "/schedules/plan/occurrences/item", data: reminder },
])("honors a pending desktop request on cold window startup for $url", async ({ destination, url, data }) => {
  let pending: ScheduleOpen | undefined = destination;
  vi.stubGlobal("desktopSchedule", {
    onOpen(listener: (value: ScheduleOpen) => void) {
      if (pending) {
        const value = pending;
        pending = undefined;
        listener(value);
      }
      return () => {};
    },
  });
  read.mockImplementation(path => path === url ? data : []);
  render(<StrictMode>{layout()}</StrictMode>);
  await waitFor(() => expect(read).toHaveBeenCalledWith(url, "Bearer owner"));
  expect(await screen.findByText("带上会议资料")).toBeInTheDocument();
  expect(read.mock.calls.every(([path]) => path === url)).toBe(true);
});

it("resolves a click only for the signed-in account and discards late A → B → A replies", async () => {
  let release!: (result: unknown) => void;
  read.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const view = render(layout());
  act(() => click!(target));
  await waitFor(() => expect(read).toHaveBeenCalledWith("/schedules/plan/occurrences/item", "Bearer owner"));
  const original = auth.session;
  auth.session = { token: "other", user: { ...original.user, id: 2 } };
  writeSessionToStorage(auth.session);
  view.rerender(layout());
  expect(screen.queryByText("带上会议资料")).toBeNull();
  read.mockRejectedValueOnce(Error("Not found"));
  act(() => click!(target));
  await screen.findByText(/当前账号无法查看/);
  expect(read).toHaveBeenLastCalledWith("/schedules/plan/occurrences/item", "Bearer other");
  auth.session = original;
  writeSessionToStorage(original);
  view.rerender(layout());
  await act(async () => release(reminder));
  expect(screen.queryByText("带上会议资料")).toBeNull();
  expect(runtime.selectThread).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ ...reminder, delivery: { status: "opened" } });
  act(() => click!(target));
  expect(await screen.findByText("本机通知 · 已打开")).toBeInTheDocument();
  expect(screen.getByText("带上会议资料")).toBeInTheDocument();
  view.unmount();
  expect(click).toBeUndefined();
});

it("discards an in-flight overview across account changes and reopens with fresh data", async () => {
  const original = auth.session;
  const view = render(layout());
  let release!: (value: unknown) => void;
  read.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "定时任务" }));
  await waitFor(() => expect(read).toHaveBeenCalledWith("/schedules", "Bearer owner"));
  for (const session of [{ ...original, token: "other", user: { ...original.user, id: 2 } }, original]) {
    auth.session = session;
    writeSessionToStorage(session);
    view.rerender(layout());
    expect(screen.queryByText("过期数据")).toBeNull();
  }
  read.mockResolvedValueOnce([]);
  fireEvent.click(screen.getByRole("button", { name: "定时任务" }));
  await screen.findByText("还没有计划");
  await act(async () => release([{
    id: "old", version: 1, nextAt: null, state: "ended",
    definition: { title: "过期数据", purpose: "reminder",
      rule: { kind: "once", zone: "Asia/Shanghai", start: "2031-01-03T18:00:00+08:00" } },
  }]));
  expect(screen.getByText("还没有计划")).toBeInTheDocument();
  expect(screen.queryByText("过期数据")).toBeNull();
});

it("opens a conversation proposal directly as a page without reading the plan list", async () => {
  read.mockResolvedValueOnce({ state: "expired" });
  render(layout());
  act(() => openScheduleProposal({ threadId: "thread", runId: "run", taskId: 1, callId: "call" }));
  expect(await screen.findByText("这份草案已过期，请在对话中重新提出。")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "定时任务" })).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(read).toHaveBeenCalledExactlyOnceWith("/schedules/proposals/open", "Bearer owner");
});
