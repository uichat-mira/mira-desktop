import { estimateTextAndImageContentTokens } from "pi-ai-durable/utils/estimate";
import { estimateMessageTokens } from "./token-estimator";
import type { NormalizedChatMessage as Message } from "../provider-proxy.message-protocol";

// Keep Mira's CJK estimate and count whitespace and images as Pi sees them.
// Image size on the wire is unrelated to the size of its data URI.
export function messageCost(message: Message) {
  const parts = message.parts?.map(part => {
    if (part.type === "text") return part;
    if (part.type === "image") return { type: "image" as const, data: "", mimeType: part.mediaType ?? "" };
    throw Error("Documents must be projected before allocation.");
  });
  const native = estimateTextAndImageContentTokens(parts?.length ? parts : message.content);
  return Math.max(native, estimateMessageTokens(message));
}

export function messagesCost(messages: Message[]) {
  return messages.reduce((n, message) => n + messageCost(message), 0);
}

export function historyUnits(messages: Message[]) {
  const turns: Message[][] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "user" || !turns.length) turns.push([]);
    turns[turns.length - 1].push(message);
  }
  return turns.map(items => ({ items, cost: messagesCost(items) })).reverse();
}

export function recentTurns(turns: ReturnType<typeof historyUnits>, space: number) {
  const chosen: Message[][] = [];
  for (const { items, cost } of turns) {
    // Never present a response without its question or splice across a gap.
    if (cost > space) break;
    chosen.push(items);
    space -= cost;
  }
  return chosen.reverse().flat();
}

type Demand = { demand: number; weight: number; limit?: number };

/** Weighted max-min allocation. Saturated sections immediately leave the pool.
 * Resolve equal remainders in declaration order, independent of sort stability. */
export function shareTokens<K extends string>(space: number, sections: Record<K, Demand>): Record<K, number> {
  const result = {} as Record<K, number>;
  let open = (Object.keys(sections) as K[]).map((key, order) => {
    const { demand, weight, limit = demand } = sections[key];
    result[key] = 0;
    return { key, order, weight, need: Math.min(demand, limit) };
  });
  while (open.length && space > 0) {
    const weight = open.reduce((n, s) => n + s.weight, 0);
    const unit = space / weight;
    const remaining = open.filter(s => {
      if (s.need > unit * s.weight) return true;
      result[s.key] = s.need;
      space -= s.need;
      return false;
    });
    if (remaining.length === open.length) {
      const fractions = remaining.map(s => {
        const allocation = unit * s.weight;
        result[s.key] = Math.floor(allocation);
        space -= result[s.key];
        return { ...s, fraction: allocation - result[s.key] };
      }).sort((a, b) => b.fraction - a.fraction || a.order - b.order);
      for (const s of fractions) if (space-- > 0) result[s.key]++;
      break;
    }
    open = remaining;
  }
  return result;
}
