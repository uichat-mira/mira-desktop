// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { listRuns, readPage, readDetail, observe } from "./api";
import type { TrajectoryBinding, TrajectorySignal } from "@ui-chat-mira/core/trajectory";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/shared/lib/request", () => ({ get: mocks.get }));
vi.mock("@/shared/lib/sessionStorage", () => ({ getSession: () => ({ token: "fixture-token" }) }));
vi.mock("@/shared/platform/desktopRuntime", () => ({ getApiBaseUrl: () => "/api" }));
const binding: TrajectoryBinding = { threadId: "thread/A", runId: "run A", assistantMessageId: "message" };
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

test("scoped GET requests preserve signal and reject mismatched responses", async () => {
  const signal = new AbortController().signal;
  mocks.get.mockResolvedValueOnce({ threadId: binding.threadId, runs: [binding] });
  await listRuns(binding.threadId, "cursor", signal);
  expect(mocks.get).toHaveBeenCalledWith("/threads/thread%2FA/trajectory/runs", { params: { next: "cursor" }, signal });
  mocks.get.mockResolvedValueOnce({ ...binding, conversationId: 1, nextAfter: 4 });
  await expect(readPage(binding, 1, 4, signal)).rejects.toThrow("Invalid trajectory page");
  mocks.get.mockResolvedValueOnce({ ...binding, assistantMessageId: "another", conversationId: 1 });
  await expect(readPage(binding, 1, undefined, signal)).rejects.toThrow("identity mismatch");
  mocks.get.mockResolvedValueOnce({ ...binding, row: { id: "tool:3", conversationId: 9 } });
  await expect(readDetail(binding, 1, "tool:3", signal)).rejects.toThrow("row mismatch");
});

function stream(events: TrajectorySignal[]) {
  const data = events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("");
  const chunks = [data.slice(0, 15), data.slice(15, 90), data.slice(90)];
  const fetcher = vi.fn(async (_url: URL, _init?: RequestInit) => new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  }), { status: 200 }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
const event = (kind: TrajectorySignal["kind"], streamId = "stream"): TrajectorySignal => ({ ...binding, kind, streamId });

test("SSE handles fragmented frames with authenticated scoped URL and normal closure", async () => {
  const events = [event("ready"), event("changed"), event("closed")];
  const fetcher = stream(events);
  const signal = new AbortController().signal;
  const received: TrajectorySignal[] = [];
  await observe(binding, signal, value => received.push(value));
  expect(received).toEqual(events);
  expect(String(fetcher.mock.calls[0][0])).toContain("/api/threads/thread%2FA/trajectory/runs/run%20A/events");
  expect(fetcher.mock.calls[0][1]).toMatchObject({ signal, headers: { Authorization: "Bearer fixture-token" } });
});

test("SSE refuses another stream or run, and detects unexpected EOF", async () => {
  const signal = new AbortController().signal;
  stream([event("ready"), event("changed", "another")]);
  await expect(observe(binding, signal, () => {})).rejects.toThrow("Invalid trajectory stream");
  stream([event("ready"), { ...event("changed"), runId: "other" }]);
  await expect(observe(binding, signal, () => {})).rejects.toThrow("identity mismatch");
  stream([event("ready")]);
  await expect(observe(binding, signal, () => {})).rejects.toThrow("disconnected");
});
