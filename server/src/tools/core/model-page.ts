import { AsyncLocalStorage } from "node:async_hooks";
import { estimateTextTokens } from "pi-ai-durable/utils/estimate";

// Pi applies these transport safeguards *after* the Harness projection.
// Bind both sides to the same outputLimits so a valid page survives intact.
export const nativePageLimits = { maxBytes: 50 * 1024, maxLines: 2_000 } as const;
export const toolPageBudget = new AsyncLocalStorage<{ tokens?: number }>();

export function fitsToolPage(text: string, room = toolPageBudget.getStore()?.tokens) {
  return Buffer.byteLength(text) <= nativePageLimits.maxBytes &&
    text.split("\n", nativePageLimits.maxLines + 1).length <= nativePageLimits.maxLines &&
    (room === undefined || estimateTextTokens(text) <= room);
}
