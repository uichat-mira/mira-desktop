import type { ChatMessage, ChatMessagePart, ChatThread } from "./types";

type DataPart = Extract<ChatMessagePart, { type: "data" }>;
const isData = (part: ChatMessagePart): part is DataPart => part.type === "data";
const dataKey = (part: DataPart) => `${part.name}:${JSON.stringify(part.value)}`;

const mergeMessagePartsPreservingRuntimeData = (
  persistedParts: ChatMessagePart[],
  currentParts: ChatMessagePart[],
) => {
  // Durable activity is an authoritative ordered snapshot, not a collection
  // of append-only legacy trace fragments. Never reappend stale activity
  // statuses to the persisted message during reconciliation.
  const isDurable = (part: ChatMessagePart) =>
    part.type === "data" && part.name === "durable-activity";
  if (persistedParts.some(isDurable)) return persistedParts;

  const runtimeData = currentParts.filter((part): part is DataPart => isData(part) && !isDurable(part));
  if (!runtimeData.length) return persistedParts;
  const keys = new Set(persistedParts.filter(isData).map(dataKey));
  const additional = runtimeData.filter(part => !keys.has(dataKey(part)));
  return additional.length ? [...persistedParts, ...additional] : persistedParts;
};

// Match the common prefix directly. Only index a divergent suffix, preserving
// the original first-unused match order for repeated parents and message IDs.
function matchMessages(current: ChatMessage[], persisted: ChatMessage[]) {
  let prefix = 0;
  while (prefix < current.length && current[prefix].id === persisted[prefix]?.id) prefix++;
  if (prefix === current.length || prefix === persisted.length) {
    return { matches: current.slice(0, prefix), remaining: current.slice(prefix) };
  }

  const byId = new Map<string, number[]>();
  const byParent = new Map<string, number[]>();
  const parentKey = (message: ChatMessage) => JSON.stringify([message.role, message.parentId]);
  const push = (map: Map<string, number[]>, key: string, index: number) => {
    const entries = map.get(key);
    if (entries) entries.push(index);
    else map.set(key, [index]);
  };
  for (let i = current.length - 1; i >= prefix; i--) {
    const message = current[i];
    push(byId, message.id, i);
    if (message.status !== "error") push(byParent, parentKey(message), i);
  }

  const used = new Set<number>();
  const take = (indices?: number[]) => {
    while (indices?.length) {
      const i = indices.pop()!;
      if (used.has(i)) continue;
      used.add(i);
      return current[i];
    }
  };
  const matches = persisted.map((message, i) => i < prefix
    ? current[i]
    : take(byId.get(message.id)) ?? take(byParent.get(parentKey(message))));
  return { matches, remaining: current.filter((_, i) => i >= prefix && !used.has(i)) };
}

export const mergeThreadMessagesPreservingRuntimeState = (
  persistedThread: ChatThread,
  currentThread: ChatThread | null,
): ChatThread => {
  if (!currentThread || currentThread.messages.length === 0) {
    return persistedThread;
  }

  const { matches, remaining } = matchMessages(currentThread.messages, persistedThread.messages);
  const mergedMessages = persistedThread.messages.map((persistedMessage, index) => {
    const currentMessage = matches[index];
    const agent = persistedMessage.metadata?.agent as { runtime?: string } | undefined;
    if (!currentMessage || agent?.runtime === "durable") return persistedMessage;

    return {
      ...persistedMessage,
      parts: mergeMessagePartsPreservingRuntimeData(
        persistedMessage.parts,
        currentMessage.parts,
      ),
      toolTrace:
        persistedMessage.toolTrace && persistedMessage.toolTrace.length > 0
          ? persistedMessage.toolTrace
          : currentMessage.toolTrace,
      metadata:
        currentMessage.metadata || persistedMessage.metadata
          ? {
              ...(currentMessage.metadata ?? {}),
              ...(persistedMessage.metadata ?? {}),
            }
          : undefined,
      errorMessage:
        persistedMessage.errorMessage ?? currentMessage.errorMessage ?? undefined,
      status:
        persistedMessage.status === "complete" ? "complete" : currentMessage.status,
    };
  });

  const last = persistedThread.messages.at(-1);
  const errors: ChatMessage[] = [];
  for (const message of remaining) {
    if (message.status === "error") {
      errors.push(message);
    } else if (!last && message.role === "user" && message.status === "complete") {
      mergedMessages.push(message);
    } else if (last?.role === "user" && message.role === "assistant" &&
      message.parentId === last.id && message.parts.length > 0) {
      mergedMessages.push(message);
    }
  }
  return { ...persistedThread, messages: mergedMessages.concat(errors) };
};
