import { readSseFrames } from "@/shared/lib/sse";
import { client, del } from "@/shared/lib/request";
import { getSession } from "@/shared/lib/sessionStorage";
import { getApiBaseUrl } from "@/shared/platform/desktopRuntime";

export interface ClearBackendLogsResult {
  directory: string;
  clearedFiles: Array<{
    name: string;
    previousSize: number;
  }>;
}

export interface RuntimeLogSnapshotEvent {
  type: "snapshot";
  entries: string[];
}

export interface RuntimeLogAppendEvent {
  type: "append";
  entry: string;
}

export type RuntimeLogStreamEvent =
  | RuntimeLogSnapshotEvent
  | RuntimeLogAppendEvent;

export async function exportBackendLogs() {
  const response = await client.get("/logs/export", {
    responseType: "blob",
  });

  const disposition = response.headers["content-disposition"] as string | undefined;
  const fileNameMatch = disposition?.match(/filename="(.+?)"/i);

  return {
    blob: response.data as Blob,
    fileName: fileNameMatch?.[1] ?? "ui-chat-rag-logs.zip",
  };
}

export async function clearBackendLogs() {
  return del<ClearBackendLogsResult>("/logs");
}

export async function streamRuntimeLogs(
  input: {
    signal?: AbortSignal;
    limit?: number;
  },
  onEvent: (event: RuntimeLogStreamEvent) => void | Promise<void>,
) {
  const session = getSession();
  const url = new URL(`${getApiBaseUrl()}/logs/stream`, window.location.origin);
  if (input.limit) {
    url.searchParams.set("limit", String(input.limit));
  }

  const response = await fetch(url.toString(), {
    method: "GET",
    headers: {
      Accept: "text/event-stream",
      ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
    },
    signal: input.signal,
  });

  if (!response.ok) {
    throw new Error(`Runtime log stream failed with HTTP ${response.status}`);
  }

  if (!response.body) {
    throw new Error("Runtime log stream is unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    const { frames, rest } = readSseFrames(buffer);
    buffer = rest;

    for (const frame of frames) {
      if (!frame.trim()) {
        continue;
      }

      await onEvent(JSON.parse(frame) as RuntimeLogStreamEvent);
    }
  }

  buffer += decoder.decode();
  const { frames } = readSseFrames(`${buffer}\n\n`);
  for (const frame of frames) {
    if (!frame.trim()) {
      continue;
    }

    await onEvent(JSON.parse(frame) as RuntimeLogStreamEvent);
  }
}
