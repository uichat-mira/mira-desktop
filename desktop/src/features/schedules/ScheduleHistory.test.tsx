// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { client } from "@/shared/lib/request";
import { clearSessionFromStorage, writeSessionToStorage } from "@/shared/lib/sessionStorage";
import type { Plan } from "./api";
import ScheduleResults from "./ScheduleResults";

const open = vi.hoisted(() => vi.fn());
vi.mock("./useScheduleThread", () => ({ useScheduleThread: () => open }));
const original = client.defaults.adapter;
const get = vi.fn<(url: string, params: unknown) => unknown>();
const plan: Plan = {
  id: "weekly",
  version: 1,
  state: "active",
  nextAt: 1900000000000,
  definition: {
    title: "周报",
    purpose: "report",
    notification: "local",
    instructions: "整理材料",
    rule: {
      kind: "calendar",
      start: "2031-01-03T18:00:00+08:00",
      zone: "Asia/Shanghai",
      frequency: "WEEKLY",
      weekdays: ["FR"],
    },
  },
};
const item = {
  id: "two",
  planId: plan.id,
  title: "第二期",
  status: "completed",
  runId: "r2",
  threadId: "t2",
  assistantMessageId: "m2",
  artifactStatus: "available",
  threadAvailable: true,
  messageAvailable: true,
  scheduledAt: 1900000000000,
  fromAt: 1899990000000,
  recordedAt: 1900002000000,
  delivery: { event: "result", status: "unavailable" },
};
const approval = {
  ...item,
  id: "waiting",
  title: "待批原文",
  status: "waiting_approval",
  approvalId: "original",
  toolCallId: "read",
};
const row = (items: unknown[], nextCursor?: string) => ({ results: items, nextCursor });
beforeEach(() => {
  writeSessionToStorage({ token: "owner", user: { id: 2, username: "owner", role: "user" } });
  client.defaults.adapter = async (config) => ({
    data: { success: true, data: await get(config.url!, config.params) },
    headers: {},
    status: 200,
    statusText: "OK",
    config,
  });
});
afterEach(() => {
  cleanup();
  client.defaults.adapter = original;
  clearSessionFromStorage();
  get.mockReset();
  open.mockReset();
});
function show() {
  const close = vi.fn();
  render(<ScheduleResults plan={plan} onClose={close} onBack={vi.fn()} />);
  return close;
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
it("expands a merged run on demand, keeps unknown cost distinct and follows only the selected period", async () => {
  const older = {
    ...item,
    id: "one",
    title: "第一期",
    runId: "r1",
    threadId: "t1",
    assistantMessageId: "m1",
  };
  get
    .mockResolvedValueOnce(row([item], "opaque"))
    .mockResolvedValueOnce({
      ...item,
      startedAt: item.recordedAt,
      cutoffAt: item.scheduledAt,
      nextAt: null,
      source: { purpose: "report", relativePath: "weekly.md" },
      reportedUsageTokens: null,
      cost: null,
    })
    .mockResolvedValueOnce(row([older]));
  const close = show();
  await screen.findByText("第二期");
  expect(screen.getByText("已完成")).toBeInTheDocument();
  expect(screen.getByText(/本机通知 · 不可用/)).toBeInTheDocument();
  click("执行详情");
  await screen.findByText(/weekly.md/);
  expect(screen.getAllByText("未知")).toHaveLength(2);
  expect(screen.getByText("合并补跑")).toBeInTheDocument();
  expect(get).toHaveBeenLastCalledWith("/schedules/weekly/occurrences/two", undefined);
  click("加载更早记录");
  await screen.findByText("第一期");
  expect(get).toHaveBeenLastCalledWith("/schedules/weekly/occurrences", {
    limit: 30,
    filter: "all",
    cursor: "opaque",
  });
  fireEvent.click(screen.getAllByRole("button", { name: "打开原文并追问" })[0]);
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(open).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ threadId: "t2", runId: "r2", assistantMessageId: "m2" }),
    expect.any(AbortSignal),
  );
});
it("ignores late pages, excludes unavailable originals and never targets a replacement approval", async () => {
  let release!: (value: unknown) => void;
  get
    .mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    )
    .mockResolvedValueOnce(row([approval]))
    .mockResolvedValueOnce({ ...approval, approvalId: "another" })
    .mockResolvedValueOnce(row([{ ...item, threadAvailable: false, artifactStatus: "missing" }]));
  const close = show();
  await waitFor(() => expect(get).toHaveBeenCalledOnce());
  click("待处理");
  await screen.findByText("待批原文");
  await act(async () => release(row([item])));
  expect(screen.queryByText("第二期")).toBeNull();
  expect(get).toHaveBeenLastCalledWith(
    "/schedules/weekly/occurrences",
    expect.objectContaining({ filter: "pending" }),
  );
  click("前往原审批");
  await screen.findByText(/原审批已变化/);
  expect(open).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  click("失败");
  await screen.findByText(/原对话或结果已删除/);
  expect(screen.queryByRole("button", { name: "打开原文并追问" })).toBeNull();
  expect(get).toHaveBeenLastCalledWith(
    "/schedules/weekly/occurrences",
    expect.objectContaining({ filter: "failed" }),
  );
});
it("rejects a different call even if the approval identifier matches", async () => {
  get.mockResolvedValueOnce(row([approval])).mockResolvedValueOnce({ ...approval, toolCallId: "write" });
  const close = show();
  fireEvent.click(await screen.findByRole("button", { name: "前往原审批" }));
  await screen.findByText(/原审批已变化/);
  expect(open).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("rechecks the exact pending approval before opening UChat and never approves from history", async () => {
  get.mockResolvedValueOnce(row([approval])).mockResolvedValueOnce(approval);
  const close = show();
  fireEvent.click(await screen.findByRole("button", { name: "前往原审批" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(open).toHaveBeenCalledWith(
    { threadId: "t2", runId: "r2", assistantMessageId: "m2", approvalId: "original", toolCallId: "read" },
    expect.any(AbortSignal),
  );
});
