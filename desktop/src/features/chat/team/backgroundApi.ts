import type { TeamControl, TeamReport } from "@ui-chat-mira/core";
import { get, post } from "@/shared/lib/request";
import { getSession } from "@/shared/lib/sessionStorage";
import { readSseFrames } from "@/shared/lib/sse";
import { getApiBaseUrl } from "@/shared/platform/desktopRuntime";

const path = (thread: string) =>
  "/threads/" + encodeURIComponent(thread) + "/team-reports";

export function present(
  report: TeamReport,
  after: string,
  signal: AbortSignal,
) {
  return post<{ after: string | null }>(
    path(report.threadId) + "/" + encodeURIComponent(report.id) + "/presented",
    { after, revision: report.revision ?? 0 },
    { signal },
  );
}

// The first event after connect also reconciles anything missed while offline.
// Read serially so a slow snapshot cannot replace a newer one.
export function observeReports(
  thread: string,
  update: (rows: TeamReport[]) => void,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let delay = 500,
    retry: ReturnType<typeof setTimeout> | undefined;
  async function connect() {
    const token = getSession()?.token;
    if (!token) return;
    try {
      const response = await fetch(
        new URL(
          getApiBaseUrl() + path(thread) + "/events",
          window.location.origin,
        ),
        {
          headers: {
            Accept: "text/event-stream",
            Authorization: "Bearer " + token,
          },
          signal,
        },
      );
      if (response.status === 401 || response.status === 403) return;
      if (!response.ok || !response.body)
        throw Error("Team observation unavailable");
      const reader = response.body.getReader(),
        decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          const { frames, rest } = readSseFrames(
            buffer + decoder.decode(value, { stream: true }),
          );
          buffer = rest;
          if (buffer.length > 32768) throw Error("Invalid team event");
          if (!frames.length) continue;
          const page = await get<{ threadId: string; reports: TeamReport[] }>(
            path(thread),
            { signal },
          );
          if (
            page.threadId !== thread ||
            page.reports.some((r) => r.threadId !== thread)
          )
            throw Error("Invalid team identity");
          if (!signal.aborted) update(page.reports);
          delay = 500;
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } catch {
      /* Reconnect and reconcile on the next initial event. */
    }
    if (!signal.aborted) {
      retry = setTimeout(connect, delay);
      delay = Math.min(30000, delay * 2);
    }
  }
  void connect();
  return () => {
    controller.abort();
    clearTimeout(retry);
  };
}

export async function controlTeam(
  current: TeamReport,
  command: TeamControl,
  signal: AbortSignal,
) {
  const { report } = await post<{ report: TeamReport }>(
    path(current.threadId) + "/" + encodeURIComponent(current.id) + "/control",
    command,
    { signal },
  );
  if (report.threadId !== current.threadId || report.id !== current.id)
    throw Error("Invalid team identity");
  return report;
}
