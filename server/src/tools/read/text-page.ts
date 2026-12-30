import { createHash } from "node:crypto";
import { fitsToolPage } from "../core/model-page.js";
import {
  HARNESS_LLM_MAX_STRING_CHARS, getHarnessLlmContentText, projectHarnessResultForLlm,
} from "@/harness/llm-content";
import { mcpBadRequest } from "../core/errors.js";
import { parseOffset } from "./paging.js";

// A cursor is a position, never a grant.
export const readVersion = (value: string) => createHash("sha256").update(value).digest("base64url");
export type ReadPosition = { offset: number; column: number; version?: string };

export function readPosition(args: Record<string, unknown>): ReadPosition {
  if (args.cursor === undefined) return { offset: parseOffset(args.offset), column: 0 };
  if (args.offset !== undefined) throw mcpBadRequest("Use cursor instead of offset.");
  const match = typeof args.cursor === "string" && /^(\d{1,16})\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(args.cursor);
  if (!match || !Number.isSafeInteger(+match[1]) || !Number.isSafeInteger(+match[2]))
    throw mcpBadRequest("Invalid read cursor. Use nextCursor from the previous page.");
  return { offset: +match[1], column: +match[2], version: match[3] };
}

type TextWindow = {
  offset: number; returnedCount: number; startLine: number; endLine: number;
  totalLines?: number; hasMore: boolean; truncated: boolean; nextOffset?: number;
  source: { kind: "text"; text: string };
};

export type DeliveredPage = {
  offset: number; column: number; endLine: number; totalLines?: number;
  nextColumn?: number; nextCursor?: string; nextOffset?: number;
};

// Keep a whole serialized envelope, including range and cursor. Line count alone
// does not bound JSON escapes or a long line. Prefer complete lines, splitting
// only a line that cannot fit by itself. Columns count UTF-16 code units.
export function fitReadPage<T extends TextWindow>(window: T, from: ReadPosition, version: string): T & DeliveredPage {
  if (from.version !== undefined && from.version !== version)
    throw mcpBadRequest("Read source version changed. Start again without cursor.");
  const { offset, column } = from;
  const text = window.source.text;
  if (column && (column >= text.length || text.slice(0, column + 1).includes("\n") ||
      /[\udc00-\udfff]/.test(text[column]))) throw mcpBadRequest("Invalid read cursor position.");
  function render(end: number, count: number, split = false): T & DeliveredPage {
    const more = end < text.length || window.hasMore;
    const next = split ? offset : offset + count;
    const page = {
      ...window, column, returnedCount: count,
      endLine: count ? offset + count : window.endLine,
      hasMore: more, truncated: more,
      ...(more ? { nextCursor: [next, split ? end : 0, version].join(".") } : {}),
      ...(split ? { nextColumn: end } : {}),
      source: { ...window.source, text: text.slice(column, end) },
    };
    if (more && !split) page.nextOffset = next;
    else delete page.nextOffset;
    return page;
  }
  const fits = (page: T) => {
    const projected = projectHarnessResultForLlm(page);
    return projected && !projected.truncated && fitsToolPage(getHarnessLlmContentText(projected));
  };

  const full = render(text.length, window.returnedCount);
  if (fits(full)) return full;
  const prefix = text.slice(column, column + HARNESS_LLM_MAX_STRING_CHARS + 1);
  const boundaries = [...prefix.matchAll(/\n/g)].map(m => column + m.index);
  function largest(low: number, high: number, at: (n: number) => T & DeliveredPage) {
    let best: (T & DeliveredPage) | undefined;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const page = at(mid);
      if (fits(page)) {
        best = page;
        low = mid + 1;
      } else high = mid - 1;
    }
    return best;
  }
  const lines = largest(1, boundaries.length, n => render(boundaries[n - 1], n));
  if (lines) return lines;
  const firstEnd = Math.min(boundaries[0] ?? text.length, column + HARNESS_LLM_MAX_STRING_CHARS + 1);
  const partial = largest(column + 1, firstEnd - 1, end =>
    render(/[\udc00-\udfff]/.test(text[end]) ? end - 1 : end, 1, true));
  if (!partial?.source.text) throw mcpBadRequest("No room for a complete read page. Reduce context or increase the tool budget.");
  return partial;
}
