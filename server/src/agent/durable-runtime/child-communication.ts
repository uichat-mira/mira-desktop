import { defineTool, ToolResultEntry, type EntryId, type EntryRecord } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { sanitizeModelText } from "./model-text";

export const isChildCommunication = (name: string) =>
  name === "ask_parent" || name === "notify_parent";

// A communication is a committed entry in the owned conversation. No extra
// side effect, user message, external tool grant, or source of execution proof.
export const childCommunication = (["notify_parent", "ask_parent"] as const).map(name => {
  const asking = name === "ask_parent";
  return defineTool({
    name,
    description: asking
      ? "Only when essential information is missing, ask Mira one specific question. Call alone. This ends your assignment without claiming completion."
      : "Tell Mira one material discovery or change of premise, then continue. Do not send routine progress or repeat an update.",
    parameters: obj({ message: str({ minLength: 1, maxLength: 400 }) }),
    executionMode: "sequential",
    callers: ["model"],
    replay: "safe",
    async execute({ message }, api, context) {
      // Pi honours terminate only if every tool in the round requests it.
      // Never publish a blocking question alongside unrelated operations.
      if (asking) {
        const alone = await api.commit(async tx => {
          const task = await tx.task(api.taskId);
          const input = task?.input as { assistant?: EntryId } | undefined;
          const turn = input?.assistant && await tx.entry(input.assistant);
          return turn && turn.conversationId === api.conversationId &&
            turn.model?.flatMap(m => m.role === "assistant" ? m.content : [])
              .filter(block => block.type === "toolCall").length === 1;
        }, context);
        if (!alone) {
          return { isError: true, output: [{ type: "text", text: "Call ask_parent alone in its own round." }] };
        }
      }
      const text = sanitizeModelText(message.trim(), true).text;
      if (!text || /<\/?think\b/i.test(text)) {
        return { isError: true, output: [{ type: "text", text: "Send only a public question or finding." }] };
      }
      return {
        output: [{ type: "text", text }],
        details: { communication: name, nativeCallId: api.callId },
        ...(asking ? { control: { terminate: true as const } } : {}),
      };
    },
  });
});

export function childMessages(entries: readonly EntryRecord[]) {
  const updates = new Set<string>();
  let question: string | undefined;
  for (const entry of entries) {
    if (!ToolResultEntry.is(entry)) continue;
    for (const m of entry.model ?? []) {
      if (m.role !== "toolResult" || m.isError || !isChildCommunication(m.toolName)) continue;
      const marker = m.details as { communication?: string; nativeCallId?: string } | undefined;
      if (marker?.communication !== m.toolName || marker.nativeCallId !== m.toolCallId) continue;
      const first = m.content[0];
      if (first?.type !== "text") continue;
      if (m.toolName === "ask_parent") question = first.text;
      else updates.add(first.text);
    }
  }
  return { question, updates: [...updates] };
}
