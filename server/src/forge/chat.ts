import { parseHandoff, teamMaterial } from "@/agent/team-context";
import { threadService } from "@/services/thread.service";
import type { TeamHandoff } from "@ui-chat-mira/core";
import { randomUUID } from "node:crypto";
import {
  belongsToForgeChat,
  forgeScope,
  latestForgeTurn,
} from "@ui-chat-mira/core";
import { fitsToolPage } from "@/tools/core/model-page";
import type { ForgeRouteService } from "./routes/service";
import type {
  MainThreadAdapterId,
  MainThreadRecord,
} from "./main-thread/domain";

type Source = Pick<ForgeRouteService, "mainThread" | "meta">;
type Owner = { userId: number; threadId: string; check: () => void };
export type Dispatch = Partial<TeamHandoff> & {
  adapter: MainThreadAdapterId;
  message: string;
  threadId?: string;
};
type Inspect = { threadId?: string; offset?: number };

function summary(t: MainThreadRecord) {
  return {
    threadId: t.id,
    mode: t.chatMode,
    adapter: t.adapter,
    status: t.status,
    updatedAt: t.updatedAt,
  };
}

function resultPage(thread: MainThreadRecord, text: string, offset: number) {
  const info = summary(thread);
  if (offset > text.length)
    throw Error("Offset exceeds the current Forge reply.");
  let end = text.length;
  while (true) {
    const value = JSON.stringify({
      ...info,
      reply: text.slice(offset, end),
      ...(end < text.length ? { nextOffset: end } : {}),
    });
    if (fitsToolPage(value)) return value;
    end = offset + Math.floor((end - offset) / 2);
    if (end > offset && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    if (end <= offset)
      throw Error(
        "Insufficient space for the Forge receipt. Inspect this thread later.",
      );
  }
}

export async function ownedThread(service: Source, owner: Owner, id: string) {
  if (!belongsToForgeChat(forgeScope(owner.userId, owner.threadId), id))
    throw Error("Forge thread is outside this chat.");
  const snapshot = await service.mainThread.getThread(id);
  owner.check();
  if (
    snapshot.thread.id !== id ||
    snapshot.events.some(
      (e) => e.threadId !== id || e.projectId !== snapshot.thread.projectId,
    )
  )
    throw Error("Forge identity mismatch.");
  return snapshot;
}

export async function inspectForge(
  service: Source,
  owner: Owner,
  args: Inspect,
) {
  const offset = args.offset ?? 0;
  owner.check();
  if (args.threadId !== undefined) {
    const { thread, events } = await ownedThread(service, owner, args.threadId);
    if (thread.status !== "idle")
      return JSON.stringify({ ...summary(thread), error: thread.lastError });
    return resultPage(thread, latestForgeTurn(events).reply, offset);
  }
  const scope = forgeScope(owner.userId, owner.threadId);
  const threads = await service.mainThread.listThreads();
  owner.check();
  const items = threads
    .filter((t) => t.chatMode && belongsToForgeChat(scope, t.id))
    .map(summary);
  const adapters = service.meta().mainThreadAdapters;
  let end = Math.min(items.length, offset + 25);
  while (end >= offset) {
    const page = JSON.stringify({
      adapters,
      items: items.slice(offset, end),
      ...(end < items.length ? { nextOffset: end } : {}),
    });
    if ((end > offset || offset === items.length) && fitsToolPage(page))
      return page;
    end--;
  }
  throw Error("Forge catalog offset or available context is insufficient.");
}

export async function sendChatTurn(
  service: Source,
  owner: Owner,
  args: Dispatch,
) {
  owner.check();
  const { adapter } = args;
  const handoff = parseHandoff(args);
  const mode = handoff?.mode ?? "blind";
  if (args.threadId && handoff)
    throw Error(
      "Follow-ups use the original CLI context. Omit mode and sourceIds or open a new thread.",
    );
  const brief = args.message.trim();
  if (!brief || brief.length > 16384)
    throw Error("A CLI brief must contain 1 to 16384 characters.");
  const material = teamMaterial(owner, handoff);
  const message = material
    ? brief + "\n\n<source-material>\n" + material + "\n</source-material>"
    : brief;
  if (message.length > 65536)
    throw Error(
      "CLI handoff exceeds 65,536 characters. Select fewer messages.",
    );
  const id =
    args.threadId ?? forgeScope(owner.userId, owner.threadId) + randomUUID();
  const thread =
    args.threadId !== undefined
      ? (await ownedThread(service, owner, id)).thread
      : await service.mainThread.openThread({ id, adapter }, mode);
  if (
    thread.id !== id ||
    thread.projectId !== null ||
    !thread.chatMode ||
    thread.adapter !== adapter
  )
    throw Error("CLI session or adapter does not match this thread.");
  if (thread.status === "running")
    throw Error("Forge thread is busy. Inspect it without dispatching again.");
  owner.check();
  // There is one owner of execution, provider continuity, events and failure:
  // Forge MainThreadManager. Do not retry a send after an uncertain outcome.
  const snapshot = await service.mainThread.sendMessage(
    id,
    { message },
    {
      workspace:
        thread.chatMode === "conversation"
          ? threadService.getThreadWorkspaceRoot(owner.threadId, owner.userId)
          : null,
    },
  );
  owner.check();
  const actual = snapshot.thread;
  if (
    actual.id !== id ||
    actual.projectId !== null ||
    actual.adapter !== adapter ||
    actual.status !== "idle" ||
    snapshot.events.some((e) => e.threadId !== id || e.projectId !== null)
  )
    throw Error("Forge turn changed. Inspect the thread before continuing.");
  const { task, reply } = latestForgeTurn(snapshot.events);
  if (task !== message || !reply.trim())
    throw Error(
      "No matching CLI reply was recorded. Inspect the thread before continuing.",
    );
  return snapshot;
}

export async function dispatchForge(
  service: Source,
  owner: Owner,
  args: Dispatch,
) {
  const { thread, events } = await sendChatTurn(service, owner, args);
  return resultPage(thread, latestForgeTurn(events).reply, 0);
}
