import { expect, it } from "vitest";
import type { ScheduleSource } from "./authority";
import { monitorAcknowledgement, registerReadPage } from "./read-delivery";

const payloads = [
  (text: string) => ({ messages: [{ role: "tool", content: text }] }),
  (text: string) => ({ input: [{ type: "function_call_output", output: text }] }),
  (text: string) => ({ messages: [{ role: "user", content: [{ type: "tool_result", content: text }] }] }),
  (text: string) => ({ messages: [{ role: "user", content: [{ type: "tool_result", content: [{ type: "text", text }] }] }] }),
];

it.each(payloads.map(payload => [payload] as const))("acknowledges contiguous output in the final provider payload %#", payload => {
  const source = {} as ScheduleSource;
  const page = { offset: 0, column: 0, endLine: 1, totalLines: 1 };
  registerReadPage(source, "run", "version", { ...page, nextColumn: 50 }, "first");
  registerReadPage(source, "run", "version", { ...page, column: 50 }, "last");
  const confirm = (text: string, version = "version") => monitorAcknowledgement(source, "run", payload(text))?.(0, version);
  expect(confirm("last")).toEqual({ line: 0, complete: false });
  expect(confirm("first", "stale")).toEqual({ line: 0, complete: false });
  expect(confirm("last")).toEqual({ line: 0, complete: false });
  expect(confirm("first")).toEqual({ line: 0, complete: false });
  expect(confirm("last")).toEqual({ line: 1, complete: true });
});

it("rejects a wrong run, summary, failed block or shortened output", () => {
  const source = {} as ScheduleSource;
  registerReadPage(source, "run", "version", { offset: 0, column: 0, endLine: 1, totalLines: 1 }, "complete");
  expect(monitorAcknowledgement(source, "other", payloads[0]("complete"))).toBeUndefined();
  expect(monitorAcknowledgement(source, "run", {
    messages: [
      { role: "tool", content: "comple" },
      { role: "user", content: "complete" },
      { role: "user", content: [{ type: "tool_result", is_error: true, content: [{ type: "text", text: "complete" }] }] },
    ],
  })).toBeUndefined();
});
