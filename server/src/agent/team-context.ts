import { teamModes, type TeamHandoff } from "@ui-chat-mira/core";
import { threadService, type MessageResponse } from "@/services/thread.service";

export const handoffProperties = {
  mode: {
    type: "string",
    enum: [...teamModes],
    description:
      "conversation: all saved public dialogue text. selected: only named messages. blind: fresh independent reading of named user text only, no prior opinions. Omit for task only.",
  },
  sourceIds: {
    type: "array",
    items: { type: "string", minLength: 1 },
    description:
      "Exact message IDs from this conversation, or latest for the current user message. Required for selected. For blind include only original material. Never repeat previous answers in a blind task.",
  },
};

export function parseHandoff(input: unknown): TeamHandoff | undefined {
  const { mode, sourceIds } = input as Partial<TeamHandoff>;
  if (mode === undefined && sourceIds === undefined) return;
  if (!mode || !teamModes.includes(mode)) throw Error("Unknown handoff mode.");
  if (
    sourceIds !== undefined &&
    (!Array.isArray(sourceIds) ||
      sourceIds.some((x) => typeof x !== "string" || !x.trim()))
  )
    throw Error("Invalid sourceIds.");
  if (mode === "conversation" && sourceIds?.length)
    throw Error("Do not combine conversation with sourceIds.");
  if (mode === "selected" && !sourceIds?.length)
    throw Error("Select at least one message.");
  return { mode, ...(sourceIds?.length ? { sourceIds } : {}) };
}

type Source = Pick<MessageResponse, "role" | "parts" | "id">;
export function selectMaterial(
  { mode, sourceIds = [] }: TeamHandoff,
  messages: Source[],
) {
  const latest = [...messages].reverse().find((m) => m.role === "user");
  const ids = new Set(
    sourceIds.map((id) => (id === "latest" ? latest?.id : id)),
  );
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role !== "user" && (m.role !== "assistant" || mode === "blind"))
      continue;
    if (mode !== "conversation" && !ids.has(m.id)) continue;
    const body = m.parts
      .flatMap((p) => (p.type === "text" ? [p.text] : []))
      .join("\n");
    if (!body.trim()) continue;
    ids.delete(m.id);
    parts.push((m.role === "user" ? "User" : "Mira") + ": " + body);
  }
  if (ids.size || (!parts.length && mode !== "blind"))
    throw Error("Missing or ineligible context source in this chat.");
  return parts.join("\n\n");
}

export function teamMaterial(
  owner: { threadId: string; userId: number },
  handoff?: TeamHandoff,
) {
  if (!handoff || (handoff.mode === "blind" && !handoff.sourceIds?.length))
    return "";
  const thread = threadService.getThreadById(owner.threadId, owner.userId);
  if (!thread) throw Error("Chat unavailable.");
  return selectMaterial(handoff, thread.messages);
}
