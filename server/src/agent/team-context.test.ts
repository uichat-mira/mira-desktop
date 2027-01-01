import { expect, test } from "vitest";
import { parseHandoff, selectMaterial } from "./team-context";
import type { MessageResponse } from "@/services/thread.service";

const line = (id: string, role: MessageResponse["role"], text: string) => ({
  id,
  role,
  parts: [{ type: "text" as const, text }],
});
const history = [
  line("a", "user", "原稿"),
  line("b", "assistant", "已知意见"),
  line("c", "user", "附录"),
];

test("full conversation includes public dialogue in order, never system text or non-text parts", () => {
  const extra = {
    ...line("d", "assistant", "正文"),
    parts: [
      { type: "image" as const, image: "secret" },
      { type: "text" as const, text: "正文" },
    ],
  };
  expect(
    selectMaterial({ mode: "conversation" }, [
      line("s", "system", "system secret"),
      ...history,
      extra,
    ]),
  ).toBe("User: 原稿\n\nMira: 已知意见\n\nUser: 附录\n\nMira: 正文");
});
test("selected sources stay in chat order and cannot reference a missing message", () => {
  expect(
    selectMaterial({ mode: "selected", sourceIds: ["c", "b", "c"] }, history),
  ).toBe("Mira: 已知意见\n\nUser: 附录");
  expect(() =>
    selectMaterial({ mode: "selected", sourceIds: ["a", "other"] }, history),
  ).toThrow();
});
test("blind accepts only explicitly chosen user text, excluding even earlier assistant opinions", () => {
  expect(selectMaterial({ mode: "blind" }, history)).toBe("");
  expect(
    selectMaterial({ mode: "blind", sourceIds: ["latest"] }, history),
  ).toBe("User: 附录");
  expect(() =>
    selectMaterial({ mode: "blind", sourceIds: ["b"] }, history),
  ).toThrow();
});
test("invalid combinations never broaden selection", () => {
  for (const args of [
    { mode: "conversation", sourceIds: ["a"] },
    { mode: "selected" },
    { sourceIds: ["a"] },
    { mode: "other" },
    { mode: "blind", sourceIds: [""] },
  ]) {
    expect(() => parseHandoff(args)).toThrow();
  }
});
