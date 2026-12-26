import type { MemoryProjectionState, MemoryRecord } from "./types";

export type SourceMessage = { id?: string; role: string; content: string };

// IDs select the whole source fragment (even paraphrases). Full distinctive
// phrases catch copied material in tools and summaries. Numbers are never keys.
const canonical = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
const distinct = (text: string) => text.length >= 4 && /\p{L}/u.test(text);

export function asksAboutPast(question: string) {
  return /之前|以前|曾经|原先|原来|当时|此前|过去|历史|旧(?:约定|规定|规则|限额)|\b(?:previous(?:ly)?|formerly|used to|originally)\b/iu.test(question);
}

export function obsoleteEvidence(
  threadId: string,
  records: MemoryRecord[],
  history: readonly SourceMessage[],
  processed?: ReadonlySet<string>,
) {
  const ids = new Set<string>();
  const phrases = new Set<string>();
  for (const record of records) {
    const key = canonical(record.content);
    if (distinct(key)) phrases.add(key);
    for (const source of record.sources) {
      if (source.type !== "conversation" || source.threadId !== threadId) continue;
      ids.add(source.userMessageId);
      ids.add(source.assistantMessageId);
    }
  }
  const bound = new Set<string>();
  let processedTurn = false;
  for (const message of history) {
    if (message.role === "user") processedTurn = !!message.id && !!processed?.has(message.id);
    if (processedTurn && message.id) ids.add(message.id);
    if (!message.id || !ids.has(message.id)) continue;
    const key = canonical(message.content);
    if (key) bound.add(key);
    if (distinct(key)) phrases.add(key);
  }
  const contains = (text: string) => {
    if (!phrases.size && !bound.size) return false;
    const key = canonical(text);
    if (bound.has(key)) return true;
    for (const value of phrases) if (key.includes(value)) return true;
    return false;
  };
  return {
    contains,
    affected: ids.size > 0,
    omit: (message: SourceMessage) =>
      Boolean(message.id && ids.has(message.id)) || contains(message.content),
  };
}

export function projectionVersion(view: MemoryProjectionState) {
  return JSON.stringify([
    view.access,
    view.enabled,
    ...[view.current, view.excluded, view.historical].map((rows) =>
      rows.map(({ id, version, updatedAt, content, sources }) => [
        id,
        version,
        updatedAt,
        content,
        sources,
      ]),
    ),
  ]);
}
