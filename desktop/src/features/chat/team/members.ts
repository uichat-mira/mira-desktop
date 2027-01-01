import { belongsToForgeChat, latestForgeTurn } from "@ui-chat-mira/core";
export { forgeScope } from "@ui-chat-mira/core";
import type { ChatMessage } from "@/shared/uchat/core";
import {
  readActivity,
  type ChildAnchor,
  type ActivityAnchor,
} from "@/shared/uchat/ui/durableActivityPresentation";
import { messageBinding } from "@/features/trajectory/identity";
import { readDetail } from "@/features/trajectory/api";
import type {
  ForgeMainThread,
  ForgeMainThreadSnapshot,
} from "@/shared/api/forge";

export type MemberNote = Extract<ActivityAnchor, { kind: "tool" }>;

export type NativeMember = {
  kind: "native";
  id: string;
  message: ChatMessage;
  child: ChildAnchor;
  ordinal: number;
  notes: MemberNote[];
};
export type CliMember = { kind: "cli"; id: string; thread: ForgeMainThread };
export type Member = NativeMember | CliMember;
export const nativeKey = (message: ChatMessage, child: ChildAnchor) =>
  JSON.stringify([message.id, messageBinding(message)?.runId, child.id]);

// Reuse the public durable projection. A delegate tool request alone does not prove a child exists.
export function nativeMembers(threadId: string, messages: ChatMessage[]) {
  const members = new Map<string, NativeMember>();
  for (const message of messages) {
    if (message.threadId !== threadId || !messageBinding(message)) continue;
    const ordinals = new Map<number, number>();
    const activities = message.parts.map(readActivity);
    const byChild = new Map<number, Map<number, MemberNote>>();
    for (const item of activities) {
      if (item?.kind !== "tool" || item.status !== "completed" || !item.entryId ||
          (item.toolId !== "ask_parent" && item.toolId !== "notify_parent")) continue;
      const notes = byChild.get(item.conversationId) ?? new Map<number, MemberNote>();
      notes.set(item.taskId, item);
      byChild.set(item.conversationId, notes);
    }
    for (const child of activities) {
      if (
        child?.kind !== "child" ||
        !child.parentConversationId ||
        child.id !== "child:" + child.conversationId ||
        child.parentTaskId !== child.taskId
      )
        continue;
      const id = nativeKey(message, child);
      const ordinal = ordinals.get(child.conversationId) ?? ordinals.size + 1;
      ordinals.set(child.conversationId, ordinal);
      const notes = [...(byChild.get(child.conversationId)?.values() ?? [])].filter(
        note => note.parentTaskId === child.taskId && note.parentConversationId === child.parentConversationId,
      );
      members.set(id, { kind: "native", id, message, child, ordinal, notes });
    }
  }
  return [...members.values()].reverse();
}

export async function readNote(member: NativeMember, note: MemberNote, signal: AbortSignal) {
  const detail = await readDetail(messageBinding(member.message)!, member.child.conversationId, note.id, signal);
  const { row, result } = detail;
  if (row.kind !== "tool" || row.toolId !== note.toolId || row.taskId !== note.taskId ||
      row.callId !== note.callId || row.parentTaskId !== member.child.taskId || row.resultEntryId !== note.entryId ||
      row.status !== "completed" || result.state !== "available" || !result.preview) {
    throw new Error("Invalid member update");
  }
  return result.preview;
}

export async function delegation(member: NativeMember, signal: AbortSignal) {
  const { message, child } = member;
  const binding = messageBinding(message)!;
  // Child rows only identify the conversation. Its parent tool owns arguments and receipt.
  const detail = await readDetail(
    binding,
    child.parentConversationId!,
    "tool:" + child.taskId,
    signal,
  );
  if (
    detail.row.kind !== "tool" ||
    detail.row.taskId !== child.taskId ||
    detail.row.toolId !== "delegate_task"
  )
    throw new Error("Invalid delegation");
  return detail;
}

export function cliMembers(
  scope: string,
  threads: ForgeMainThread[],
): CliMember[] {
  return threads
    .filter((t) => belongsToForgeChat(scope, t.id))
    .map((thread) => ({ kind: "cli", id: thread.id, thread }));
}
export function lastTurn(member: CliMember, snapshot: ForgeMainThreadSnapshot) {
  const { thread, events } = snapshot;
  if (
    thread.id !== member.id ||
    thread.projectId !== member.thread.projectId ||
    thread.adapter !== member.thread.adapter ||
    events.some(
      (e) => e.threadId !== thread.id || e.projectId !== thread.projectId,
    )
  )
    throw new Error("Invalid Forge session");
  return { ...latestForgeTurn(events), thread, events };
}
export function conversationText(messages: ChatMessage[]) {
  return messages
    .flatMap((m) => {
      if (m.role !== "user" && m.role !== "assistant") return [];
      const content = m.parts
        .flatMap((p) => (p.type === "text" ? [p.text] : []))
        .join("\n");
      return content.trim()
        ? [(m.role === "user" ? "User" : "Mira") + ": " + content]
        : [];
    })
    .join("\n\n");
}
