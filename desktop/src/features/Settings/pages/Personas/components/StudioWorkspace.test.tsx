// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import StudioWorkspace from "./StudioWorkspace";

vi.mock("../i18n/useRoleTranslation", () => ({ useRoleTranslation: () => (key: string) => key }));
afterEach(() => vi.unstubAllGlobals());

it("reflows the same editor and preview without losing input when panels collapse", () => {
  let resize: (width: number) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(notify: (entries: { contentRect: { width: number } }[]) => void) {
      resize = width => notify([{ contentRect: { width } }]);
    }
    observe() {}
    disconnect() {}
  });
  const workspace = (request: number) => (
    <StudioWorkspace selectedId="one" previewOpen={request > 0} previewRequest={request}
      library={back => <button onClick={back}>Current</button>}
      preview={<input aria-label="question" />}>
      <input aria-label="draft" />
    </StudioWorkspace>
  );
  const view = render(workspace(0));
  const input = screen.getByLabelText("draft");
  fireEvent.change(input, { target: { value: "in progress" } });
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("library.title");
  click("Current");
  expect(screen.getByLabelText("draft")).toBe(input);
  act(() => resize(1210));
  click("studio.togglePreview");
  expect(screen.getByLabelText("question").parentElement).toHaveClass("hidden");
  view.rerender(workspace(1));
  expect(screen.getByLabelText("question").parentElement).not.toHaveClass("hidden");
  act(() => resize(760));
  expect(screen.getByText("Current").parentElement).toHaveClass("hidden");
  click("studio.toggleLibrary");
  expect(screen.getByText("Current").parentElement).not.toHaveClass("hidden");
  act(() => resize(390));
  click("studio.edit");
  expect(screen.getByLabelText("draft")).toHaveValue("in progress");
});
