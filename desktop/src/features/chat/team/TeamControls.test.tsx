// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { TeamReport } from "@ui-chat-mira/core";
import "@/shared/i18n";
import { client } from "@/shared/lib/request";
import { BackgroundRoster, reconcileReports } from "./BackgroundTeams";
import { TeamControls } from "./TeamControls";

const original = client.defaults.adapter;
afterEach(() => {
  cleanup();
  client.defaults.adapter = original;
});
function report(): TeamReport {
  return {
    id: "batch",
    threadId: "chat",
    origin: "assistant",
    createdAt: 1000,
    phase: "needs_input",
    revision: 3,
    members: [
      {
        id: "member",
        state: "needs_input",
        goal: "确认场地",
        text: "多少人参加？",
        mode: "conversation",
      },
      {
        id: "expert",
        executor: "opencode",
        state: "returned",
        goal: "核算费用",
        text: "总费用 120 元",
        mode: "blind",
      },
    ],
  };
}

test("a failed answer stays editable and retry targets the original question and revision", async () => {
  const current = report();
  const update = vi.fn();
  const calls: unknown[] = [];
  client.defaults.adapter = async (config) => {
    calls.push([config.url, JSON.parse(config.data)]);
    if (calls.length === 1) throw Error("connection interrupted");
    return {
      config,
      status: 200,
      statusText: "OK",
      headers: {},
      data: {
        success: true,
        data: { report: { ...current, revision: 4, phase: "running" } },
      },
    };
  };
  render(<TeamControls report={current} update={update} />);
  fireEvent.click(screen.getByRole("button", { name: "补充并继续" }));
  const input = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: " 31 人 " } });
  const send = screen.getByRole("button", { name: "发送并继续" });
  fireEvent.click(send);
  await screen.findByRole("alert");
  expect(input.value).toBe(" 31 人 ");
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(send);
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual([
    "/threads/chat/team-reports/batch/control",
    { action: "reply", memberId: "member", text: "31 人", revision: 3 },
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the team panel distinguishes executors and explains an uncertain external receipt", () => {
  const current = report();
  current.members[1].issue = "unconfirmed";
  current.members[1].state = "failed";
  delete current.members[1].text;
  current.phase = "stopped";
  const { container } = render(
    <BackgroundRoster reports={[current]} compact={false} />,
  );
  const expert = container.querySelector(
    '[data-team-executor="opencode"] summary',
  )!;
  expect(expert.textContent).toContain("OpenCode");
  expect(
    container.querySelector('[data-team-executor="native"] summary')!
      .textContent,
  ).toContain("Mira 原生");
  fireEvent.click(expert);
  expect(screen.getByText(/不会自动重发/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "恢复团队" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "停止团队" })).toBeNull();
});

test("member receipts render the original Markdown, including tables", () => {
  const current = report();
  current.members[1].text =
    "**费用**\n\n|项目|金额|\n|---|---:|\n|场租|120 元|";
  const { container } = render(
    <BackgroundRoster reports={[current]} compact={false} />,
  );
  const expert = container.querySelector('[data-team-executor="opencode"]')!;
  fireEvent.click(expert.querySelector("summary")!);
  expect(expert.querySelector('[data-streamdown="strong"]')?.textContent).toBe(
    "费用",
  );
  expect(expert.querySelector("table")?.textContent).toContain("120 元");
});

test("stale observations cannot undo a team stop or a committed presentation", () => {
  const before = report();
  const stopped = { ...before, revision: 4, phase: "stopped" as const };
  expect(reconcileReports([stopped], [before])).toEqual([stopped]);
  const presented = { ...before, body: "result", deliveredAfter: "answer" };
  expect(reconcileReports([presented], [before])).toEqual([presented]);
  expect(reconcileReports([presented], [stopped])).toEqual([stopped]);
});

test("an unmounted control cannot publish an old response into another chat", async () => {
  const current = { ...report(), phase: "running" as const };
  const update = vi.fn();
  let pending: AbortSignal | undefined;
  client.defaults.adapter = async (config) => {
    pending = config.signal as AbortSignal;
    return new Promise((_resolve, reject) =>
      pending?.addEventListener("abort", () => reject(Error("aborted"))),
    );
  };
  const { unmount } = render(<TeamControls report={current} update={update} />);
  fireEvent.click(screen.getByRole("button", { name: "停止团队" }));
  await waitFor(() => expect(pending).toBeDefined());
  unmount();
  expect(pending?.aborted).toBe(true);
  expect(update).not.toHaveBeenCalled();
});
