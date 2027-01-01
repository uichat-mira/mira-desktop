// @vitest-environment jsdom
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import RoleExamples from "./RoleExamples";

vi.mock("../i18n/useRoleTranslation", () => ({
  useRoleTranslation: () => (key: string) => key,
}));

function setup(initial: string) {
  const changed = vi.fn();
  function Controlled() {
    const [text, setText] = useState(initial);
    return (
      <RoleExamples value={text} onChange={next => { changed(next); setText(next); }}>
        <pre data-testid="original">{text}</pre>
      </RoleExamples>
    );
  }
  render(<Controlled />);
  click("bubbles");
  return changed;
}

function click(key: string, index = 0) {
  fireEvent.click(screen.getAllByRole("button", { name: "examplesEditor." + key })[index]);
}

it.each([
  "", "  ", "User: Hello\r\nMira: 🐋 \n", "注释\r", "甲：早\n乙：晚\n\n",
  "  <START>\r\n{{user}}: a\r\n{{char}}： b\n多行\n", "💫".repeat(6000),
])("switching and adding then removing a message preserve sample %#", initial => {
  const changed = setup(initial);
  click("raw");
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByTestId("original").textContent).toBe(initial);
  click("bubbles");
  click("addUser");
  click("remove", screen.getAllByRole("textbox").length - 1);
  expect(changed).toHaveBeenLastCalledWith(initial);
});

it("edits multiline bubbles and moves them without rewriting other text", () => {
  const changed = setup("前言\r\n{{user}}: 早\n{{char}}： 晚  ");
  fireEvent.change(screen.getByLabelText("examplesEditor.user"), { target: { value: "早\n来了" } });
  click("down");
  expect(changed).toHaveBeenLastCalledWith("前言\r\n{{char}}： 晚  \n{{user}}: 早\n来了");
  click("up", 1);
  click("remove");
  click("addAssistant");
  click("raw");
  expect(screen.getByTestId("original").textContent).toBe("前言\r\n{{char}}： 晚  \r\n{{char}}: ");
});
