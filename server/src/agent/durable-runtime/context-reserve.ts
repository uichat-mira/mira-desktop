import { DEFAULT_COMPACTION_POLICY } from "@earendil-works/pi-durable";

// Use Pi's reserve when it fits. On small models leave room for a retained
// tail without reserving less than the configured output.
export function durableContextReserve(contextWindow: number, outputTokens: number) {
  return Math.max(outputTokens, Math.min(DEFAULT_COMPACTION_POLICY.reserveTokens, Math.floor(contextWindow / 2)));
}
