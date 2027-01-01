// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import StudioWorkspace from "./StudioWorkspace";

vi.mock("../i18n/useRoleTranslation", () => ({ useRoleTranslation: () => (key: string) => key }));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const hidden = (node: HTMLElement) => expect(node.parentElement).toHaveClass("hidden");
const shown = (node: HTMLElement) => expect(node.parentElement).not.toHaveClass("hidden");

function setup() {
  let resize: (width: number) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(notify: (entries: { contentRect: { width: number } }[]) => void) {
      resize = width => notify([{ contentRect: { width } }]);
    }
    observe() {}
    disconnect() {}
  });
  const onPreview = vi.fn();
  const workspace = (request: number) => (
    <StudioWorkspace selectedId="one" previewOpen={request > 0} previewRequest={request} onPreview={onPreview}
      library={back => <button onClick={back}>Current</button>}
      preview={<input aria-label="question" />}>
      <input aria-label="draft" />
    </StudioWorkspace>
  );
  const view = render(workspace(0));
  const input = screen.getByLabelText("draft");
  const host = input.parentElement!.parentElement!.parentElement!;
  return {
    host, input, onPreview, library: screen.getByText("Current"), trial: screen.getByLabelText("question"),
    show: (request: number) => view.rerender(workspace(request)),
    width: (w: number) => act(() => {
      Object.defineProperty(host, "clientWidth", { value: w, configurable: true });
      resize(w);
    }),
  };
}

it("never reserves an empty trial column and remembers an explicit library collapse", () => {
  const { host, width, input, library, trial, onPreview } = setup();
  expect(host).toHaveClass("overflow-hidden", "min-h-0", "min-w-0");
  expect(host).not.toHaveClass("rounded-ui-panel");
  expect(host).not.toHaveClass("border");
  expect(host.parentElement).not.toHaveClass("pb-6");
  for (const w of [1039, 1040, 1210]) {
    width(w);
    shown(input);
    shown(library);
    hidden(trial);
  }
  expect(onPreview).not.toHaveBeenCalled();
  click("studio.toggleLibrary");
  hidden(library);
  cleanup();
  const restored = setup();
  restored.width(1260);
  hidden(restored.library);
  shown(restored.input);
});

it("reflows the same editor and trial without losing either input or reopening collapsed panes", () => {
  const { width, input, library, trial, show, onPreview } = setup();
  fireEvent.change(input, { target: { value: "in progress" } });
  click("library.title");
  click("Current");
  expect(screen.getByLabelText("draft")).toBe(input);
  click("actions.preview");
  expect(onPreview).toHaveBeenCalledTimes(1);
  show(1);
  shown(trial);
  fireEvent.change(trial, { target: { value: "not sent" } });
  width(1210);
  hidden(library);
  click("studio.toggleLibrary");
  shown(library);
  shown(trial);
  expect(screen.getByRole("button", { name: "studio.togglePreview" }).closest(".mira-window-no-drag")).not.toBeNull();
  click("studio.togglePreview");
  hidden(trial);
  show(2);
  shown(trial);
  width(1040);
  shown(library);
  width(1039);
  hidden(library);
  shown(input);
  width(1040);
  hidden(library);
  width(750);
  click("studio.toggleLibrary");
  shown(library);
  hidden(trial);
  width(749);
  shown(library);
  hidden(input);
  click("actions.preview");
  shown(trial);
  expect(screen.getByLabelText("question")).toHaveValue("not sent");
  width(390);
  click("studio.edit");
  expect(screen.getByLabelText("draft")).toHaveValue("in progress");
});

it("does not insert a sidebar as a narrow editor grows across the two-column threshold", () => {
  const { width, input, library } = setup();
  width(749);
  width(750);
  shown(input);
  hidden(library);
  click("studio.toggleLibrary");
  shown(library);
  shown(input);
});
