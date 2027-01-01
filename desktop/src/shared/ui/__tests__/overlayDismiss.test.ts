// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { registerEscapeDismiss } from "../overlayDismiss";

const pressEscape = (cancelable = false) => {
  const event = new KeyboardEvent("keydown", { key: "Escape", cancelable });
  window.dispatchEvent(event);
  return event;
};

describe("overlayDismiss", () => {
  it("dismisses only the most recently registered overlay", () => {
    const drawer = vi.fn();
    const dialog = vi.fn();
    const offDrawer = registerEscapeDismiss(drawer);
    const offDialog = registerEscapeDismiss(dialog);

    pressEscape();
    expect(dialog).toHaveBeenCalledTimes(1);
    expect(drawer).not.toHaveBeenCalled();

    offDialog();
    pressEscape();
    expect(drawer).toHaveBeenCalledTimes(1);
    offDrawer();
  });

  it("ignores an Escape a nested overlay already handled", () => {
    const handler = vi.fn();
    const off = registerEscapeDismiss(handler);

    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);

    expect(handler).not.toHaveBeenCalled();
    off();
  });

  it("fires nothing once every overlay has unregistered", () => {
    const handler = vi.fn();
    const off = registerEscapeDismiss(handler);

    off();
    pressEscape();
    expect(handler).not.toHaveBeenCalled();
  });

  it("ignores keys other than Escape", () => {
    const handler = vi.fn();
    const off = registerEscapeDismiss(handler);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(handler).not.toHaveBeenCalled();
    off();
  });
});
