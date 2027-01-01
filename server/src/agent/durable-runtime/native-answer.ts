import type { EntryRecord } from "@earendil-works/pi-durable";

/** Native submission done means generation settled, not that its answer was
 * complete. Keep committed partial text without treating length as success. */
export function readNativeAnswer(entry: EntryRecord | undefined) {
  const messages = (entry?.model ?? []).filter(m => m.role === "assistant");
  return {
    text: messages.flatMap(m => m.content).filter(b => b.type === "text").map(b => b.text).join("\n"),
    outputLimited: messages.some(m => m.stopReason === "length"),
  };
}
