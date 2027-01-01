import { expect, test } from "vitest";
import { childHandoff } from "./child-handoff";

const report = { heading: "Verify", conversation: 77, answerId: 8, answer: "a".repeat(12_000) + "FINAL",
  evidence: ["Entry 11: " + "b".repeat(10_000) + "TAIL"] };

test("transfers complete evidence and answer beyond both previous character ceilings", () => {
  const result = childHandoff({ ...report, room: 20000 });
  expect(result.incomplete).toBe(false);
  expect(result.text).toContain(report.answer);
  expect(result.text).toContain(report.evidence[0]);
});

test.each([{ room: 90 }, { answer: "字".repeat(18_000) }, { answer: "a\n".repeat(2_000) }])(
  "a narrow parent or transport guard keeps the reference, never a cut answer", override => {
    const result = childHandoff({ ...report, ...override });
    expect(result.incomplete).toBe(true);
    expect(result.text).toContain("Child 77, answer Entry 8");
    expect(result.text).not.toMatch(/aaa|字|a\na|Entry 11/);
  });
