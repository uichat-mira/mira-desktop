import type { TrajectoryBinding, TrajectoryDetail, TrajectoryPage, TrajectoryRunPage, TrajectorySignal } from "@ui-chat-mira/core/trajectory";
import { get } from "@/shared/lib/request";
import { getSession } from "@/shared/lib/sessionStorage";
import { getApiBaseUrl } from "@/shared/platform/desktopRuntime";
import { readSseFrames } from "@/shared/api/logs";

const threadPath = (id: string) => "/threads/" + encodeURIComponent(id) + "/trajectory/runs";
const runPath = (binding: TrajectoryBinding) => threadPath(binding.threadId) + "/" + encodeURIComponent(binding.runId);

function assertBinding(actual: TrajectoryBinding, expected: TrajectoryBinding) {
  if (actual.threadId !== expected.threadId || actual.runId !== expected.runId ||
      actual.assistantMessageId !== expected.assistantMessageId) throw new Error("Trajectory identity mismatch");
}

export async function listRuns(threadId: string, next: string | undefined, signal: AbortSignal) {
  const page = await get<TrajectoryRunPage>(threadPath(threadId), { params: { next }, signal });
  if (page.threadId !== threadId || page.runs.some(run => run.threadId !== threadId)) throw new Error("Trajectory identity mismatch");
  return page;
}

export async function readPage(binding: TrajectoryBinding, conversationId: number, after: number | undefined, signal: AbortSignal) {
  const page = await get<TrajectoryPage>(runPath(binding), { params: { conversationId, after, limit: 40 }, signal });
  assertBinding(page, binding);
  if (page.conversationId !== conversationId || (page.nextAfter !== undefined && page.nextAfter <= (after ?? 0))) throw new Error("Invalid trajectory page");
  return page;
}

export async function readDetail(binding: TrajectoryBinding, conversationId: number, rowId: string, signal: AbortSignal) {
  const detail = await get<TrajectoryDetail>(runPath(binding) + "/rows/" + encodeURIComponent(rowId), { params: { conversationId }, signal });
  assertBinding(detail, binding);
  if (detail.row.id !== rowId || (detail.row.kind === "child" ? detail.row.parentConversationId : detail.row.conversationId) !== conversationId) throw new Error("Trajectory row mismatch");
  return detail;
}

/** One bounded observation connection. Reconnection belongs to the visible reader. */
export async function observe(binding: TrajectoryBinding, signal: AbortSignal, onSignal: (signal: TrajectorySignal) => void) {
  const session = getSession();
  const response = await fetch(new URL(getApiBaseUrl() + runPath(binding) + "/events", window.location.origin), {
    headers: { Accept: "text/event-stream", ...(session?.token ? { Authorization: "Bearer " + session.token } : {}) },
    signal,
  });
  if (!response.ok || !response.body) throw new Error("Trajectory observation unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", streamId: string | undefined, closed = false;
  try {
    while (!signal.aborted && !closed) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { frames, rest } = readSseFrames(buffer);
      buffer = rest;
      if (buffer.length > 32768) throw new Error("Invalid trajectory event");
      for (const frame of frames) {
        if (signal.aborted || closed) break;
        if (frame.length > 32768) throw new Error("Invalid trajectory event");
        const event = JSON.parse(frame) as TrajectorySignal;
        assertBinding(event, binding);
        if (!event.streamId || (streamId === undefined ? event.kind !== "ready" : event.streamId !== streamId || event.kind === "ready") ||
            !["ready", "changed", "closed"].includes(event.kind)) throw new Error("Invalid trajectory stream");
        streamId = event.streamId;
        onSignal(event);
        closed = event.kind === "closed";
      }
    }
    if (!signal.aborted && !closed) throw new Error("Trajectory observation disconnected");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
