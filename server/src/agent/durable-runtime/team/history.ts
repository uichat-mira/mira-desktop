import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";
import { presentedReports } from "./store";

// Include the visible delivery in the next ordinary desktop preflight. Preserve
// the assistant role, never turn a reply into a user command or a system prompt.
export function withTeamHistory(
  user: number,
  thread: string,
  history: NormalizedChatMessage[],
) {
  if (!history.some((m) => m.role === "assistant" && m.id)) return history;
  const anchors = new Map<string, string[]>();
  for (const row of presentedReports(user, thread)) {
    const group = anchors.get(row.after) ?? [];
    group.push(row.body);
    anchors.set(row.after, group);
  }
  if (!anchors.size) return history;
  return history.map((m) => {
    const bodies = m.role === "assistant" && m.id && anchors.get(m.id);
    if (!bodies) return m;
    const text = bodies.join("\n\n");
    return {
      ...m,
      content: m.content + "\n\n" + text,
      ...(m.parts?.length
        ? { parts: [...m.parts, { type: "text" as const, text }] }
        : {}),
    };
  });
}
