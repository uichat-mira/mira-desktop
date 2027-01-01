// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { client } from "@/shared/lib/request";
import { clearSessionFromStorage, writeSessionToStorage } from "@/shared/lib/sessionStorage";
import { ScheduleEditor } from "./ScheduleEditor";
import ScheduleManager from "./ScheduleManager";
import type { Definition, Plan } from "./api";

vi.mock("./useScheduleThread", () => ({ useScheduleThread: () => vi.fn() }));
vi.mock("@/app/providers/RoleModelConfigProvider", () => ({
  useRoleModelConfigs: () => ({ loaded: true, mainModel: { name: "测试模型" } }),
}));
vi.mock("@/features/chat/core/runtime", () => ({
  useChatRuntimeSelector: (select: (state: unknown) => unknown) =>
    select({ threads: [], threadListStatus: "ready" }),
}));

const definition: Definition = {
  title: "周报",
  instructions: "整理上周进展",
  purpose: "report",
  notification: "local",
  rule: {
    kind: "calendar",
    frequency: "WEEKLY",
    zone: "Asia/Shanghai",
    start: "2031-01-03T18:00:00+08:00",
    weekdays: ["FR"],
    every: 1,
    exclude: [],
  },
};
const upcoming = ["03", "10", "17"].map((day) => Date.parse("2031-01-" + day + "T18:00:00+08:00"));
const plan: Plan = { id: "weekly", version: 3, definition, nextAt: upcoming[0], state: "active" };
const original = client.defaults.adapter;
const reply = vi.fn<(url: string, body: unknown, params: unknown) => unknown>();
const ok = (data: unknown) => ({ success: true, data });

beforeEach(() => {
  writeSessionToStorage({ token: "test", user: { id: 1, username: "test", role: "user" } });
  client.defaults.adapter = async (config) => ({
    data: await reply(config.url!, config.data ? JSON.parse(config.data) : undefined, config.params),
    status: 200,
    statusText: "OK",
    headers: {},
    config,
  });
});
afterEach(() => {
  cleanup();
  client.defaults.adapter = original;
  clearSessionFromStorage();
  reply.mockReset();
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("previews the same weekly definition from a proposed draft and the manager without saving on cancel", async () => {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const review = ok({ definition, upcoming });
  reply
    .mockResolvedValueOnce(review)
    .mockResolvedValueOnce(ok([plan]))
    .mockResolvedValueOnce(review);
  const dialog = render(<ScheduleEditor draft={definition} onClose={onClose} onSaved={onSaved} />);
  click("预览计划");
  await screen.findByText("确认创建");
  expect(screen.getByText(/测试模型/)).toBeInTheDocument();
  const dates = () => Array.from(document.querySelectorAll("time"), (t) => t.dateTime);
  expect(dates()).toEqual(upcoming.map((t) => new Date(t).toISOString()));
  click("返回修改");
  click("取消");
  expect(onClose).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  dialog.unmount();
  render(<ScheduleManager onClose={onClose} />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  click("预览计划");
  await screen.findByText("确认修改");
  expect(dates()).toEqual(upcoming.map((t) => new Date(t).toISOString()));
  expect(reply.mock.calls).toEqual([
    ["/schedules/preview", definition, undefined],
    ["/schedules", undefined, { view: "overview" }],
    ["/schedules/preview", definition, { planId: plan.id }],
  ]);
});

it("submits only the reviewed definition, locks repeat clicks and honors the proposal id", async () => {
  const onSaved = vi.fn();
  const canonical = { ...definition, title: "服务端确认的周报" };
  let finish!: (value: unknown) => void;
  reply.mockResolvedValueOnce(ok({ definition: canonical, upcoming })).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render(<ScheduleEditor draft={definition} requestId="proposal" onSaved={onSaved} onClose={vi.fn()} />);
  click("预览计划");
  const confirm = await screen.findByRole("button", { name: "确认创建" });
  expect(screen.getByText(canonical.title)).toBeInTheDocument();
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
  expect(reply).toHaveBeenLastCalledWith(
    "/schedules",
    { definition: canonical, requestId: "proposal" },
    undefined,
  );
  await act(async () => finish(ok(plan)));
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(plan);
});

it("rejects a stale edit and reloads the changed plan instead of writing over it", async () => {
  reply
    .mockResolvedValueOnce(ok([plan]))
    .mockResolvedValueOnce(ok({ definition, upcoming }))
    .mockResolvedValueOnce({ success: false, code: "SCHEDULE_CONFLICT", message: "stale" })
    .mockResolvedValueOnce(ok([{ ...plan, version: 4, state: "paused" }]));
  render(<ScheduleManager onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  click("预览计划");
  fireEvent.click(await screen.findByRole("button", { name: "确认修改" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("重新加载");
  expect(reply).toHaveBeenLastCalledWith("/schedules/weekly", { version: 3, definition }, undefined);
  click("重新加载");
  expect((await screen.findAllByText("已暂停")).length).toBeGreaterThan(0);
  expect(reply).toHaveBeenCalledTimes(4);
});

it("allows cancellation while preview is pending and ignores the late response", async () => {
  let finish!: (value: unknown) => void;
  reply
    .mockResolvedValueOnce(ok([plan]))
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(ok([plan]));
  render(<ScheduleManager onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  click("预览计划");
  await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
  click("取消");
  await screen.findByRole("button", { name: "编辑" });
  await act(async () => finish(ok({ definition, upcoming })));
  expect(screen.queryByText("确认修改")).toBeNull();
  expect(reply.mock.calls.map(([url]) => url)).toEqual(["/schedules", "/schedules/preview", "/schedules"]);
});

it("keeps the manual run id through a lost receipt and submits a single retry", async () => {
  reply
    .mockResolvedValueOnce(ok([plan]))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(ok({}))
    .mockResolvedValueOnce(ok([plan]));
  render(<ScheduleManager onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "立即运行" }));
  click("立即运行");
  await screen.findByText(/未能确认操作结果/);
  const confirm = screen.getByRole("button", { name: "立即运行" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await screen.findByText(/已受理/);
  expect(reply.mock.calls[1]).toEqual([
    "/schedules/weekly/run-now",
    { version: 3, requestId: expect.any(String) },
    undefined,
  ]);
  expect(reply.mock.calls[2]).toEqual(reply.mock.calls[1]);
  expect(reply).toHaveBeenCalledTimes(4);
});

const target = { threadId: "thread", runId: "run", taskId: 7, callId: "a".repeat(64) };
it("binds a chat preview to a single confirmation and locates its plan from the receipt", async () => {
  const pending = ok({ state: "pending", draft: definition, requiresFile: false });
  const reviewId = "preview-v1";
  const second = { ...plan, id: "other", definition: { ...definition, title: "其他计划" } };
  reply
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(ok({ definition, upcoming, reviewId }))
    .mockResolvedValueOnce(ok(plan))
    .mockResolvedValueOnce(ok([second, plan]))
    .mockResolvedValueOnce(ok({ state: "created", plan }));
  const view = render(<ScheduleManager proposal={target} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "预览计划" }));
  expect(await screen.findByText("确认计划")).toBeInTheDocument();
  expect(reply.mock.calls.map((c) => c[0])).toEqual(["/schedules/proposals/open", "/schedules/proposals/preview"]);
  click("确认创建");
  fireEvent.click(await screen.findByRole("button", { name: "管理此计划" }));
  const match = await screen.findByRole("button", { name: "周报" });
  await waitFor(() => expect(match.closest("li")).toHaveFocus());
  expect(reply.mock.calls[2]).toEqual([
    "/schedules/proposals/confirm",
    { target, reviewId, definition },
    undefined,
  ]);
  view.unmount();
  render(<ScheduleManager proposal={target} onClose={vi.fn()} />);
  await screen.findByText("管理此计划");
  expect(reply.mock.calls.filter(([url]) => url.endsWith("confirm"))).toHaveLength(1);
});

it("keeps a proposed file access pending until selection and cancels without creating a plan", async () => {
  const onClose = vi.fn();
  reply
    .mockResolvedValueOnce(ok({ state: "pending", draft: definition, requiresFile: true }))
    .mockResolvedValueOnce(ok({ state: "cancelled" }));
  render(<ScheduleManager proposal={target} onClose={onClose} />);
  fireEvent.click(await screen.findByRole("button", { name: "预览计划" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("请选择");
  click("取消");
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(reply.mock.calls.map(([url]) => url)).toEqual([
    "/schedules/proposals/open",
    "/schedules/proposals/cancel",
  ]);
});

it("selects a plan and locks the list during full-page editing without opening a dialog", async () => {
  const other = {
    ...plan,
    id: "other",
    definition: { ...definition, title: "晨间提醒", instructions: "查看今日行程" },
  };
  reply
    .mockResolvedValueOnce(ok([plan, other]))
    .mockResolvedValueOnce(ok({ definition: other.definition, upcoming }));
  render(<ScheduleManager onClose={vi.fn()} />);
  const first = await screen.findByRole("button", { name: "周报" });
  expect(first).toHaveAttribute("aria-pressed", "true");
  const second = screen.getByRole("button", { name: "晨间提醒" });
  fireEvent.click(second);
  expect(second).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("heading", { name: "晨间提醒" })).toBeInTheDocument();
  expect(screen.getByText("查看今日行程")).toBeInTheDocument();
  expect(screen.queryByText("整理上周进展")).not.toBeInTheDocument();
  click("编辑");
  expect(screen.getByRole("heading", { name: "编辑计划" })).toBeInTheDocument();
  expect(second).toBeDisabled();
  expect(second).not.toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  click("预览计划");
  await screen.findByRole("button", { name: "确认修改" });
  expect(reply).toHaveBeenLastCalledWith("/schedules/preview", other.definition, { planId: other.id });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("keeps calendar preference per account and opens the exact historical occurrence, never a forecast", async () => {
  const id = "second-report";
  const at = new Date();
  at.setHours(12, 0, 0, 0);
  const result = { planId: plan.id, id, at: at.getTime(), status: "completed", title: "原版周报", manual: false };
  const forecast = { planId: plan.id, at: at.getTime() + 3600000 };
  const url = "/schedules/weekly/occurrences/" + id;
  reply.mockImplementation((path) => {
    if (path === "/schedules") return ok([plan]);
    if (path === "/schedules/agenda") return ok({ items: [result, forecast], truncated: false });
    if (path === url)
      return ok({ ...result, scheduledAt: result.at, recordedAt: result.at + 10, threadId: null, runId: null });
    throw new Error("Unexpected path " + path);
  });
  const first = render(<ScheduleManager accountKey="one" onClose={vi.fn()} />);
  await screen.findByRole("button", { name: "周报" });
  click("日历");
  fireEvent.click(await screen.findByText("原版周报"));
  await screen.findByText("本次记录");
  fireEvent.click(screen.getByRole("button", { name: /已完成$/, exact: false }));
  await waitFor(() => expect(reply.mock.calls.some(([p]) => p === url)).toBe(true));
  click("返回计划列表");
  await screen.findByText("本次记录");
  fireEvent.click(screen.getByRole("button", { name: /预计.*周报/ }));
  await screen.findByText("预计运行");
  expect(reply.mock.calls.filter(([p]) => p.includes("/occurrences/"))).toHaveLength(1);
  first.unmount();
  const next = render(<ScheduleManager accountKey="one" onClose={vi.fn()} />);
  await screen.findByText("原版周报");
  next.unmount();
  render(<ScheduleManager accountKey="two" onClose={vi.fn()} />);
  await screen.findByRole("button", { name: "周报" });
  expect(screen.queryByText("原版周报")).toBeNull();
  localStorage.removeItem("mira.schedules.view.one");
});

it("starts an empty calendar with the selected purpose and does not write on cancel", async () => {
  reply.mockResolvedValue(ok([]));
  render(<ScheduleManager accountKey="empty" onClose={vi.fn()} />);
  await screen.findByText("还没有计划");
  click("日历");
  fireEvent.click(screen.getByRole("button", { name: /变化监测/ }));
  expect(screen.getByRole("button", { name: "变化监测" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("combobox", { name: "重复频率" })).toHaveTextContent("每天");
  click("取消");
  await waitFor(() => expect(reply).toHaveBeenCalledTimes(2));
  expect(reply.mock.calls.every(([url]) => url === "/schedules")).toBe(true);
  click("列表");
});

it("ignores a late week and aborts the previous range when navigating", async () => {
  let resolveOld!: (value: unknown) => void;
  reply
    .mockResolvedValueOnce(ok([plan]))
    .mockReturnValueOnce(
      new Promise((r) => {
        resolveOld = r;
      }),
    )
    .mockResolvedValueOnce(ok({ items: [], truncated: false }));
  render(<ScheduleManager accountKey="late" onClose={vi.fn()} />);
  await screen.findByRole("button", { name: "周报" });
  click("日历");
  await waitFor(() => expect(reply.mock.calls).toHaveLength(2));
  click("下一周");
  await screen.findByText("本周没有安排");
  const previous = reply.mock.calls[1][2] as { from: number; to: number };
  const current = reply.mock.calls[2][2] as { from: number; to: number };
  expect(previous.to).toEqual(current.from);
  await act(async () => resolveOld(ok({ items: [{ planId: plan.id, at: current.from }], truncated: true })));
  expect(screen.getByText("本周没有安排")).toBeVisible();
  expect(screen.queryByText(/仅显示部分/)).toBeNull();
  click("列表");
});

it("filters plans using the outstanding approval and submits the shared versioned pause from the calendar", async () => {
  const waiting = { id: "approval", planId: "weekly", status: "waiting_approval", recordedAt: 1 };
  const other = { ...plan, id: "another", definition: { ...definition, title: "其他计划" } };
  const at = Date.now();
  reply.mockImplementation((path) => {
    if (path === "/schedules") return ok([{ ...plan, pending: waiting }, other]);
    if (path === "/schedules/agenda") return ok({ items: [{ at, planId: plan.id }], truncated: false });
    if (path === "/schedules/weekly/pause") return ok({});
    throw new Error(path);
  });
  render(<ScheduleManager accountKey="filters" onClose={vi.fn()} />);
  await screen.findByRole("button", { name: "其他计划" });
  fireEvent.click(screen.getByRole("button", { name: /待处理/ }));
  expect(screen.queryByRole("button", { name: "其他计划" })).toBeNull();
  click("日历");
  fireEvent.click(await screen.findByRole("button", { name: /预计.*周报/ }));
  fireEvent.click(await screen.findByRole("switch", { name: "暂停 周报" }));
  await waitFor(() =>
    expect(reply.mock.calls.filter(([url]) => url.endsWith("/pause"))).toEqual([
      ["/schedules/weekly/pause", { version: 3 }, undefined],
    ]),
  );
  click("列表");
});
