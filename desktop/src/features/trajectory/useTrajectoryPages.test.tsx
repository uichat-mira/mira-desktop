// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { TrajectoryBinding, TrajectoryPage, TrajectoryRow } from "@ui-chat-mira/core/trajectory";
import { useTrajectoryPages } from "./useTrajectoryPages";

const api = vi.hoisted(() => ({ readPage: vi.fn() }));
vi.mock("./api", () => api);
afterEach(() => vi.resetAllMocks());

const binding: TrajectoryBinding = { threadId: "thread", runId: "run", assistantMessageId: "message" };
const row = (order: number, endedAt: number | undefined = 10): TrajectoryRow => ({
  id: "tool:" + order, order, conversationId: 1, taskId: order, kind: "tool",
  status: endedAt === undefined ? "running" : "completed", endedAt,
});
const page = (rows: TrajectoryRow[], nextAfter?: number): TrajectoryPage => ({
  ...binding, conversationId: 1, source: "live", rows, nextAfter,
  reportedUsageTokens: null, usageCoverage: "reported_only",
});
const cursors = () => api.readPage.mock.calls.map(call => call[2]);

test("skips filtered native pages, appends exactly once on repeated end signals, and aborts on unmount", async () => {
  let release!: (value: TrajectoryPage) => void;
  api.readPage.mockImplementation(async (_binding, _conversation, after) => {
    if (after === undefined) return page([], 40);
    if (after === 40) return page([row(41), row(70)], 80);
    return new Promise<TrajectoryPage>(resolve => { release = resolve; });
  });
  const {result, unmount} = renderHook(() => useTrajectoryPages(binding, 1, undefined, true, 1, true));
  await waitFor(() => expect(result.current.rows.map(r => r.order)).toEqual([41,70]));
  expect(cursors()).toEqual([undefined,40]);
  act(() => { result.current.next(); result.current.next(); result.current.next(); });
  expect(cursors()).toEqual([undefined,40,80]);
  await act(async () => release(page([row(81)])));
  expect(result.current.rows.map(r => r.order)).toEqual([41,70,81]);
  expect(cursors()).toEqual([undefined,40,80]);
  const signal = api.readPage.mock.calls.at(-1)![3] as AbortSignal;
  unmount();
  expect(signal.aborted).toBe(true);
});

test("live refresh updates old unsettled windows and tail, without re-reading settled middle windows", async () => {
  let settled = false;
  api.readPage.mockImplementation(async (_binding, _conversation, after) => {
    if (after === undefined) return page([{ ...row(2), endedAt: settled ? 99 : undefined, status: settled ? "completed" : "running" }], 40);
    if (after === 40) return page([row(42)], 80);
    return page([row(90), ...(settled ? [row(92)] : [])]);
  });
  const {result, rerender} = renderHook(({revision,active}) => useTrajectoryPages(binding, 1, undefined, true, revision,active),
    {initialProps:{revision:1,active:true}});
  await waitFor(() => expect(result.current.rows).toHaveLength(1));
  await act(async () => result.current.next());
  await act(async () => result.current.next());
  expect(cursors()).toEqual([undefined,40,80]);
  settled = true;
  await act(async () => rerender({revision:2,active:true}));
  expect(cursors()).toEqual([undefined,40,80,undefined,80]);
  expect(result.current.rows.map(r => r.order)).toEqual([2,42,90,92]);
  expect(result.current.rows[0].status).toBe("completed");
  await act(async () => rerender({revision:3,active:false}));
  expect(cursors()).toEqual([undefined,40,80,undefined,80,undefined,40,80]);
});

test("exact direct window is immediate; earlier native windows prepend without overlap and retain index anchor", async () => {
  api.readPage.mockImplementation(async (_binding, _conversation, after) => {
    if (after === 99) return page([row(100),row(112)]);
    if (after === undefined) return page([row(2),row(20)],40);
    if (after === 40) return page([],80);
    return page([row(81),row(100),row(112)],120);
  });
  const {result,rerender} = renderHook(({revision}) => useTrajectoryPages(binding, 1, 99, true, revision, false),
    {initialProps:{revision:1}});
  await waitFor(() => expect(result.current.rows.map(r => r.order)).toEqual([100,112]));
  expect(cursors()).toEqual([99]);
  const initialIndex = result.current.firstItemIndex;
  await act(async () => { result.current.earlier(); result.current.earlier(); });
  expect(cursors()).toEqual([99,undefined,40,80]);
  expect(result.current.rows.map(r => r.order)).toEqual([2,20,81,100,112]);
  expect(result.current.firstItemIndex).toBe(initialIndex-3);
  expect(result.current.hasEarlier).toBe(false);
  await act(async () => rerender({revision:2}));
  expect(result.current.rows.map(r => r.order)).toEqual([2,20,81,100,112]);
  expect(result.current.firstItemIndex).toBe(initialIndex-3);
});
