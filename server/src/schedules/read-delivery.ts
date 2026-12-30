import { createHash } from "node:crypto";
import type { ScheduleSource } from "./authority";
import type { DeliveredPage } from "@/tools/read/text-page";

type Range = {
  line: number; column: number; nextLine: number; nextColumn: number;
  total: number; fingerprint: string;
};

type Ledger = {
  runId: string;
  pages: Map<string, Range>;
  // Only whole lines are persisted. A resumed run must re-read an unfinished line.
  partial?: { line: number; column: number };
};

const pending = new WeakMap<ScheduleSource, Ledger>();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

// Retain coordinates and a digest only. A tool finishing does not prove
// that its result survived prompt assembly or was sent to a model.
export function registerReadPage(source: ScheduleSource, runId: string, fingerprint: string, page: DeliveredPage, text: string) {
  if (page.totalLines === undefined || !text) return;
  let ledger = pending.get(source);
  if (!ledger || ledger.runId !== runId) {
    ledger = { runId, pages: new Map() };
    pending.set(source, ledger);
  }
  ledger.pages.set(digest(text), {
    line: page.offset, column: page.column, nextLine: page.nextColumn ? page.offset : page.endLine,
    nextColumn: page.nextColumn ?? 0, total: page.totalLines, fingerprint,
  });
}

type Part = { type?: string; role?: string; content?: unknown; output?: unknown; text?: unknown; is_error?: boolean };

// Only actual tool output blocks qualify. Matching text in user input, a
// provider summary or a truncated payload cannot acknowledge a read.
function* toolTexts(payload: unknown) {
  const { messages, input } = (payload ?? {}) as { messages?: Part[]; input?: Part[] };
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message.role === "tool" && typeof message.content === "string") yield message.content;
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const block of message.content as Part[]) {
      if (block.type !== "tool_result" || block.is_error) continue;
      // Pi emits a string for Anthropic text-only tools and typed blocks
      // when images accompany the text.
      if (typeof block.content === "string") yield block.content;
      if (!Array.isArray(block.content)) continue;
      for (const item of block.content as Part[]) {
        if (item.type === "text" && typeof item.text === "string") yield item.text;
      }
    }
  }
  for (const item of Array.isArray(input) ? input : []) {
    if ((item.type === "function_call_output" || item.type === "custom_tool_call_output") &&
        typeof item.output === "string") yield item.output;
  }
}

export function monitorAcknowledgement(source: ScheduleSource, runId: string, payload: unknown) {
  const ledger = pending.get(source);
  if (!ledger || ledger.runId !== runId) return;
  const pages: Range[] = [];
  for (const text of toolTexts(payload)) {
    const receipt = ledger.pages.get(digest(text));
    if (receipt) pages.push(receipt);
  }
  if (!pages.length) return;
  pages.sort((a, b) => a.line - b.line || a.column - b.column);
  return (offset: number, fingerprint: string) => {
    let line = offset;
    let column = ledger.partial?.line === line ? ledger.partial.column : 0;
    let complete = false;
    for (const range of pages) {
      if (range.fingerprint !== fingerprint || range.line > line ||
          (range.line === line && range.column > column)) continue;
      if (range.nextLine < line || (range.nextLine === line && range.nextColumn <= column)) continue;
      line = range.nextLine;
      column = range.nextColumn;
      complete = !column && line === range.total;
    }
    ledger.partial = column ? { line, column } : undefined;
    return { line, complete };
  };
}
